# Market Data Backend — Detailed Design

Implementation-ready design for everything under `backend/app/market/`: the unified interface, the price cache, the GBM simulator, the Massive (Polygon.io) client, the SSE stream, and how the rest of the backend wires them together.

This document turns the three current reference docs into code:

| Reference | What it gives this document |
|---|---|
| `PLAN.md` §6–§8 | The contract: SSE payload, `open_price` / day change, known-ticker validation, tracked tickers = watchlist ∪ positions, immediate price on add |
| `MARKET_INTERFACE.md` | The target interface and the work list against the current code |
| `MARKET_SIMULATOR.md` | GBM model, sector correlations, the 52-ticker universe |
| `MASSIVE_API.md` | Vendor endpoints, plan tiers, field names and units, error bodies |

It supersedes `planning/archive/MARKET_DATA_DESIGN.md`, which describes the first version of the code (no `open_price`, no validation, wrong Massive field names). Where the code below differs from the current files, the code below wins. §12 lists every change.

Every full-module listing starts with a `# backend/app/...` comment naming its file. Listings marked *excerpt* show only part of a file.

---

## Table of contents

1. [Architecture](#1-architecture)
2. [File layout and public API](#2-file-layout-and-public-api)
3. [Errors and ticker normalization](#3-errors-and-ticker-normalization)
4. [`PriceUpdate`](#4-priceupdate)
5. [`PriceCache`](#5-pricecache)
6. [The unified interface: `MarketDataSource`](#6-the-unified-interface-marketdatasource)
7. [Simulator](#7-simulator)
8. [Massive client](#8-massive-client)
9. [Factory, tracked-ticker sync, SSE stream](#9-factory-tracked-ticker-sync-sse-stream)
10. [Integration with the rest of the backend](#10-integration-with-the-rest-of-the-backend)
11. [Testing](#11-testing)
12. [Work list against the current code](#12-work-list-against-the-current-code)
13. [Configuration, edge cases and open verifications](#13-configuration-edge-cases-and-open-verifications)

---

## 1. Architecture

```
                 create_market_data_source(cache)   ← reads MASSIVE_API_KEY
                                │
           ┌────────────────────┴─────────────────────┐
           ▼                                          ▼
  SimulatorDataSource                        MassiveDataSource
  GBM, tick every 0.5 s                      mode detected at start:
  universe = 52 seed tickers                   "snapshot"  paid key, poll every 15 s
                                               "eod"       free key, refresh hourly
           │ writes                                   │ writes
           └────────────────────┬─────────────────────┘
                                ▼
                    PriceCache  ticker → PriceUpdate, version counter
                                │ reads
       ┌──────────────┬─────────┴────────┬──────────────────┬───────────────┐
       ▼              ▼                  ▼                  ▼               ▼
 SSE /api/stream  GET /api/portfolio  trade execution  GET /api/watchlist  LLM context
```

Four rules hold everywhere:

1. **Producers write, consumers read.** Only the active data source writes to the cache. Every consumer reads prices from the cache and never asks the source for one.
2. **Consumers only steer the tracked set**, through `add_ticker`, `remove_ticker`, or the helper `sync_tracked_tickers`.
3. **`add_ticker` is the one validation point.** When it returns, the ticker has a price in the cache. Otherwise it raises `UnknownTickerError` (not a real ticker) or `MarketDataError` (cannot check right now).
4. **The market package knows nothing about the database.** The caller works out the wanted set (watchlist ∪ positions) and passes it in.

### Sequence: adding PYPL to the watchlist

```
Route                    MarketDataSource                 PriceCache       DB
  │ normalize("pypl")→PYPL   │                                │             │
  │ already on watchlist? ─────────────────────────────────────────────────▶│ no
  │ add_ticker("PYPL") ─────▶│ simulator: in universe?        │             │
  │                          │ massive:   snapshot / EOD lookup              │
  │                          │──── update(PYPL, 70.00, open=70.00) ─▶│       │
  │◀──────────── returns ────│                                │             │
  │ insert watchlist row ──────────────────────────────────────────────────▶│
  │ cache.get("PYPL") ────────────────────────────────────────▶│             │
  │ 201 {ticker, price, open_price, day_change_percent, added_at}            │
```

If `add_ticker` raises, nothing is tracked and nothing is inserted. The route returns 400 `{"error": "Unknown ticker: PYPL"}`.

---

## 2. File layout and public API

```
backend/app/market/
├── __init__.py        public exports
├── errors.py          MarketDataError, UnknownTickerError                 NEW
├── tickers.py         normalize_ticker()                                  NEW
├── models.py          PriceUpdate (+ open_price, day_change*)
├── cache.py           PriceCache (+ sticky open_price, remove bumps version)
├── interface.py       MarketDataSource ABC (+ name, is_known_ticker)
├── seed_prices.py     TickerSpec, TICKER_UNIVERSE (52), sector correlations
├── simulator.py       GBMSimulator (pure math) + SimulatorDataSource
├── massive_client.py  MassiveDataSource (snapshot + EOD modes) + parse helpers
├── tracking.py        sync_tracked_tickers()                              NEW
├── factory.py         create_market_data_source()
└── stream.py          create_stream_router() — SSE
```

```python
# backend/app/market/__init__.py
"""Market data subsystem for FinAlly.

Everything outside this package imports from `app.market` only.
"""

from .cache import PriceCache
from .errors import MarketDataError, UnknownTickerError
from .factory import create_market_data_source
from .interface import MarketDataSource
from .models import PriceUpdate
from .stream import create_stream_router
from .tickers import normalize_ticker
from .tracking import sync_tracked_tickers

__all__ = [
    "PriceUpdate",
    "PriceCache",
    "MarketDataSource",
    "create_market_data_source",
    "MarketDataError",
    "UnknownTickerError",
    "normalize_ticker",
    "sync_tracked_tickers",
    "create_stream_router",
]
```

Dependencies stay as they are in `pyproject.toml`: `fastapi`, `numpy`, `massive` (locked at 2.2.0). Nothing new is needed.

---

## 3. Errors and ticker normalization

```python
# backend/app/market/errors.py
"""Market data errors. str(error) is a user-facing message."""


class MarketDataError(Exception):
    """Base class. Routes map any MarketDataError to HTTP 400 {"error": str(e)}."""


class UnknownTickerError(MarketDataError):
    """The symbol is not a ticker this data source knows."""

    def __init__(self, ticker: str) -> None:
        super().__init__(f"Unknown ticker: {ticker}")
        self.ticker = ticker
```

`MarketDataError` itself is raised when a ticker cannot be checked right now, for example `"Could not validate PYPL: market data unavailable"` while Massive is unreachable. The two cases are kept apart so the chat layer and logs can tell "this isn't a stock" from "try again later", but the HTTP mapping is the same.

```python
# backend/app/market/tickers.py
"""Ticker symbol normalization."""

import re

from .errors import UnknownTickerError

# AAPL, V, BRK.B, BF-B. Starts with a letter, at most 10 characters.
_TICKER_RE = re.compile(r"^[A-Z][A-Z0-9.\-]{0,9}$")


def normalize_ticker(raw: str) -> str:
    """Strip and upper-case a symbol.

    Raises UnknownTickerError for strings that cannot be a ticker ("", "123",
    "TOOLONGTICKER", "AA PL"), so garbage never reaches a data source or the DB.
    """
    ticker = (raw or "").strip().upper()
    if not _TICKER_RE.match(ticker):
        raise UnknownTickerError(ticker or str(raw))
    return ticker
```

| Input | Result |
|---|---|
| `" pypl "` | `"PYPL"` |
| `"brk.b"` | `"BRK.B"` |
| `""`, `"123"`, `"TOOLONGTICKER"`, `"AA PL"` | `UnknownTickerError` |

Every public `MarketDataSource` method normalizes its argument, so callers may pass user input straight through.

---

## 4. `PriceUpdate`

The only data type that leaves the market package. `to_dict()` is exactly the SSE payload value in PLAN.md §6.

```python
# backend/app/market/models.py
"""Data models for market data."""

from __future__ import annotations

import time
from dataclasses import dataclass, field


@dataclass(frozen=True, slots=True)
class PriceUpdate:
    """One ticker's price at one moment. Created by PriceCache.update()."""

    ticker: str
    price: float
    previous_price: float  # price at the previous update (flash direction)
    timestamp: float = field(default_factory=time.time)  # Unix seconds
    open_price: float | None = None  # daily-change baseline; defaults to price

    def __post_init__(self) -> None:
        if self.open_price is None:
            object.__setattr__(self, "open_price", self.price)

    # --- tick to tick: used for the flash animation ---

    @property
    def change(self) -> float:
        return round(self.price - self.previous_price, 4)

    @property
    def change_percent(self) -> float:
        if self.previous_price == 0:
            return 0.0
        return round((self.price - self.previous_price) / self.previous_price * 100, 4)

    @property
    def direction(self) -> str:
        if self.price > self.previous_price:
            return "up"
        if self.price < self.previous_price:
            return "down"
        return "flat"

    # --- against the baseline: "daily change %" ---

    @property
    def day_change(self) -> float:
        return round(self.price - self.open_price, 4)

    @property
    def day_change_percent(self) -> float:
        if not self.open_price:
            return 0.0
        return round((self.price - self.open_price) / self.open_price * 100, 4)

    def to_dict(self) -> dict:
        """The SSE payload for one ticker (PLAN.md §6). Exactly these 10 keys."""
        return {
            "ticker": self.ticker,
            "price": self.price,
            "previous_price": self.previous_price,
            "open_price": self.open_price,
            "timestamp": self.timestamp,
            "change": self.change,
            "change_percent": self.change_percent,
            "day_change": self.day_change,
            "day_change_percent": self.day_change_percent,
            "direction": self.direction,
        }
```

`open_price` comes last and has a default, so existing calls such as `PriceUpdate("AAPL", 191.0, 190.0, timestamp=t)` keep working.

Example:

```python
>>> u = PriceUpdate("AAPL", 191.23, 191.10, timestamp=1765280000.123, open_price=190.00)
>>> u.to_dict()
{'ticker': 'AAPL', 'price': 191.23, 'previous_price': 191.1, 'open_price': 190.0,
 'timestamp': 1765280000.123, 'change': 0.13, 'change_percent': 0.068,
 'day_change': 1.23, 'day_change_percent': 0.6474, 'direction': 'up'}
```

What `open_price` means per source:

| Source | `open_price` |
|---|---|
| Simulator | Seed price. Kept when a ticker is removed and added again |
| Massive, snapshot mode | `prev_day.close` (raw `prevDay.c`) — the previous trading day's close |
| Massive, EOD mode | Close of the trading day before the latest available one |

---

## 5. `PriceCache`

Thread-safe because the Massive client does its HTTP calls in worker threads (`asyncio.to_thread`), although all cache *writes* happen back on the event loop. The lock is cheap and removes the need to reason about it.

Two changes from today's file: the baseline is **sticky** (producers pass `open_price` only when they know it), and `remove()` bumps the version, so the SSE stream drops a removed ticker straight away instead of at the next price change (which in EOD mode is an hour away).

```python
# backend/app/market/cache.py
"""Thread-safe in-memory price cache."""

from __future__ import annotations

import time
from threading import Lock

from .models import PriceUpdate


class PriceCache:
    """Latest price per ticker. One writer (the data source), many readers."""

    def __init__(self) -> None:
        self._prices: dict[str, PriceUpdate] = {}
        self._lock = Lock()
        self._version = 0  # +1 on every update and every effective remove

    def update(
        self,
        ticker: str,
        price: float,
        timestamp: float | None = None,
        *,
        open_price: float | None = None,
    ) -> PriceUpdate:
        """Store a new price and return the resulting PriceUpdate.

        previous_price: the last stored price, or `price` on first sight (direction 'flat').
        open_price:     the argument if given; else the stored baseline; else `price`.
        Prices are rounded to cents here, the single edge where rounding happens.
        """
        price = round(float(price), 2)
        with self._lock:
            prev = self._prices.get(ticker)
            if open_price is not None:
                baseline = round(float(open_price), 2)
            elif prev is not None:
                baseline = prev.open_price
            else:
                baseline = price
            update = PriceUpdate(
                ticker=ticker,
                price=price,
                previous_price=prev.price if prev is not None else price,
                timestamp=timestamp if timestamp is not None else time.time(),
                open_price=baseline,
            )
            self._prices[ticker] = update
            self._version += 1
            return update

    def get(self, ticker: str) -> PriceUpdate | None:
        with self._lock:
            return self._prices.get(ticker)

    def get_price(self, ticker: str) -> float | None:
        update = self.get(ticker)
        return update.price if update is not None else None

    def get_all(self) -> dict[str, PriceUpdate]:
        """Shallow copy; safe to iterate while producers keep writing."""
        with self._lock:
            return dict(self._prices)

    def remove(self, ticker: str) -> None:
        with self._lock:
            if self._prices.pop(ticker, None) is not None:
                self._version += 1

    @property
    def version(self) -> int:
        return self._version

    def __len__(self) -> int:
        with self._lock:
            return len(self._prices)

    def __contains__(self, ticker: str) -> bool:
        with self._lock:
            return ticker in self._prices
```

Behavior in one example:

```python
cache = PriceCache()
cache.update("AAPL", 190.00, open_price=190.00)   # first sight: prev=190.00, open=190.00, flat
cache.update("AAPL", 190.456)                     # price=190.46, prev=190.00, open=190.00 (sticky), up
cache.update("AAPL", 189.90, open_price=188.00)   # explicit baseline wins: open=188.00
v = cache.version                                 # 3
cache.remove("AAPL")                              # version 4: SSE sends a batch without AAPL
cache.remove("AAPL")                              # no-op, version stays 4
```

---

## 6. The unified interface: `MarketDataSource`

```python
# backend/app/market/interface.py
"""Abstract interface for market data sources."""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Iterable


class MarketDataSource(ABC):
    """A producer of prices into a PriceCache.

    Lifecycle:
        source = create_market_data_source(cache)
        await source.start(initial_tickers)    # once
        await source.add_ticker("PYPL")        # any time; validates
        await source.remove_ticker("PYPL")     # any time
        await source.stop()                    # on shutdown; idempotent

    All methods run on the event loop. None of them blocks it: Massive HTTP
    calls run in worker threads.
    """

    @property
    @abstractmethod
    def name(self) -> str:
        """'simulator', 'massive-snapshot', 'massive-eod' or 'massive' (mode not known yet)."""

    @abstractmethod
    async def start(self, tickers: Iterable[str]) -> None:
        """Start producing prices for `tickers` and launch the background task.

        Unknown or malformed tickers are skipped with a warning and never raise,
        so stale DB rows cannot stop the app from booting. When start() returns,
        every ticker that could be priced is in the cache. Calling start() twice
        raises RuntimeError.
        """

    @abstractmethod
    async def stop(self) -> None:
        """Cancel the background task. Idempotent; no cache writes afterwards."""

    @abstractmethod
    async def add_ticker(self, ticker: str) -> None:
        """Track `ticker`; no-op if it is already tracked and priced.

        Post-condition on return: cache.get(ticker) is not None.
        Raises UnknownTickerError if the ticker is not known, or MarketDataError
        if it cannot be validated right now. Nothing is tracked when it raises.
        """

    @abstractmethod
    async def remove_ticker(self, ticker: str) -> None:
        """Stop tracking `ticker` and drop it from the cache. No-op if not tracked."""

    @abstractmethod
    def get_tickers(self) -> list[str]:
        """Currently tracked tickers (a copy)."""

    @abstractmethod
    async def is_known_ticker(self, ticker: str) -> bool:
        """True if add_ticker(ticker) would succeed. Tracks nothing, writes nothing.

        May raise MarketDataError when the answer cannot be determined right now.
        Routes should call add_ticker and catch the error instead: in Massive
        snapshot mode that saves a second API call.
        """
```

How each implementation meets the contract:

| Method | Simulator | Massive snapshot | Massive EOD |
|---|---|---|---|
| Known universe | 52 tickers in `TICKER_UNIVERSE` | anything a single-ticker snapshot can price | tickers in the latest grouped-daily bars (~10k) |
| `add_ticker` I/O | none | 1 call `get_snapshot_ticker` | none (dictionary lookup) |
| Price on add | current simulated price (resumed if re-added) | snapshot price fallback chain (§8.2) | last close |
| Background cadence | 0.5 s | 15 s (configurable) | 1 h once loaded; 15 s retry until then |
| `name` | `simulator` | `massive-snapshot` | `massive-eod` |

---

## 7. Simulator

The model and its parameters are explained in `MARKET_SIMULATOR.md`. In short: each ticker follows geometric Brownian motion with time measured in trading-years, so a 0.5 s tick moves prices by about a cent. Draws are correlated by sector through a Cholesky factor, and each tick has a 0.1 % chance per ticker of a 2–5 % "news" jump.

### 7.1 The universe — `seed_prices.py`

One table drives seed price, volatility, drift and sector. In simulator mode this table **is** the list of known tickers.

```python
# backend/app/market/seed_prices.py
"""The simulator's known universe: seed prices, GBM parameters and sectors.

Seed prices are round numbers near recent real levels. They only need to look
plausible; they are not market data.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class TickerSpec:
    seed_price: float
    sigma: float  # annualized volatility
    mu: float  # annualized drift
    sector: str  # key into SECTOR_CORR, or a sector with a single member


_T = TickerSpec

TICKER_UNIVERSE: dict[str, TickerSpec] = {
    # --- tech (default watchlist members first) ---
    "AAPL": _T(190.00, 0.22, 0.05, "tech"),
    "GOOGL": _T(175.00, 0.25, 0.05, "tech"),
    "MSFT": _T(420.00, 0.20, 0.05, "tech"),
    "AMZN": _T(185.00, 0.28, 0.05, "tech"),
    "NVDA": _T(800.00, 0.40, 0.08, "tech"),
    "META": _T(500.00, 0.30, 0.05, "tech"),
    "NFLX": _T(600.00, 0.35, 0.05, "tech"),
    "AMD": _T(160.00, 0.45, 0.06, "tech"),
    "INTC": _T(25.00, 0.40, 0.02, "tech"),
    "AVGO": _T(220.00, 0.35, 0.07, "tech"),
    "QCOM": _T(165.00, 0.32, 0.05, "tech"),
    "ORCL": _T(175.00, 0.28, 0.06, "tech"),
    "CRM": _T(270.00, 0.30, 0.05, "tech"),
    "ADBE": _T(450.00, 0.30, 0.04, "tech"),
    "CSCO": _T(60.00, 0.20, 0.04, "tech"),
    "IBM": _T(230.00, 0.22, 0.04, "tech"),
    "UBER": _T(75.00, 0.40, 0.06, "tech"),
    "SHOP": _T(100.00, 0.50, 0.06, "tech"),
    "ABNB": _T(135.00, 0.40, 0.04, "tech"),
    # --- finance ---
    "JPM": _T(195.00, 0.18, 0.04, "finance"),
    "V": _T(280.00, 0.17, 0.04, "finance"),
    "BAC": _T(42.00, 0.25, 0.04, "finance"),
    "GS": _T(560.00, 0.25, 0.05, "finance"),
    "MS": _T(120.00, 0.25, 0.05, "finance"),
    "WFC": _T(72.00, 0.25, 0.04, "finance"),
    "C": _T(70.00, 0.28, 0.04, "finance"),
    "MA": _T(520.00, 0.18, 0.05, "finance"),
    "PYPL": _T(70.00, 0.35, 0.03, "finance"),
    "AXP": _T(290.00, 0.24, 0.05, "finance"),
    # --- consumer ---
    "WMT": _T(90.00, 0.16, 0.05, "consumer"),
    "KO": _T(68.00, 0.14, 0.03, "consumer"),
    "PEP": _T(155.00, 0.15, 0.03, "consumer"),
    "PG": _T(165.00, 0.15, 0.03, "consumer"),
    "COST": _T(900.00, 0.20, 0.06, "consumer"),
    "MCD": _T(295.00, 0.17, 0.04, "consumer"),
    "NKE": _T(75.00, 0.30, 0.02, "consumer"),
    "SBUX": _T(95.00, 0.28, 0.03, "consumer"),
    "HD": _T(390.00, 0.22, 0.04, "consumer"),
    "DIS": _T(110.00, 0.27, 0.03, "consumer"),
    # --- healthcare ---
    "JNJ": _T(155.00, 0.15, 0.03, "healthcare"),
    "PFE": _T(26.00, 0.22, 0.01, "healthcare"),
    "UNH": _T(520.00, 0.25, 0.04, "healthcare"),
    "MRK": _T(100.00, 0.20, 0.03, "healthcare"),
    "LLY": _T(800.00, 0.30, 0.08, "healthcare"),
    "ABBV": _T(185.00, 0.22, 0.04, "healthcare"),
    # --- energy ---
    "XOM": _T(115.00, 0.25, 0.03, "energy"),
    "CVX": _T(155.00, 0.25, 0.03, "energy"),
    "COP": _T(105.00, 0.30, 0.03, "energy"),
    # --- industrial ---
    "BA": _T(175.00, 0.35, 0.02, "industrial"),
    "CAT": _T(360.00, 0.28, 0.05, "industrial"),
    "GE": _T(190.00, 0.30, 0.06, "industrial"),
    # --- auto: only member, so 0.3 with everything ("does its own thing") ---
    "TSLA": _T(250.00, 0.50, 0.03, "auto"),
}

DEFAULT_WATCHLIST: tuple[str, ...] = (
    "AAPL", "GOOGL", "MSFT", "AMZN", "TSLA", "NVDA", "META", "JPM", "V", "NFLX",
)

# Intra-sector correlation. A sector missing here (e.g. "auto") uses CROSS_SECTOR_CORR.
SECTOR_CORR: dict[str, float] = {
    "tech": 0.60,
    "finance": 0.50,
    "energy": 0.70,
    "healthcare": 0.45,
    "industrial": 0.45,
    "consumer": 0.40,
}
CROSS_SECTOR_CORR = 0.30  # the "market factor"

# Invariant that keeps the correlation matrix positive definite for ANY subset
# of tickers: 0 <= CROSS_SECTOR_CORR <= every intra-sector value < 1.
assert 0 <= CROSS_SECTOR_CORR <= min(SECTOR_CORR.values()) <= max(SECTOR_CORR.values()) < 1


def is_known_ticker(ticker: str) -> bool:
    return ticker in TICKER_UNIVERSE


# Back-compat views: market_data_demo.py and existing tests import these.
SEED_PRICES: dict[str, float] = {t: s.seed_price for t, s in TICKER_UNIVERSE.items()}
TICKER_PARAMS: dict[str, dict[str, float]] = {
    t: {"sigma": s.sigma, "mu": s.mu} for t, s in TICKER_UNIVERSE.items()
}
```

`DEFAULT_PARAMS`, `CORRELATION_GROUPS`, `INTRA_*_CORR` and `TSLA_CORR` are removed, together with the code path that invented a random price for an unknown ticker. `DEFAULT_WATCHLIST` lives here so the DB seed and the reset logic share one list.

Why the matrix is always valid: with off-block value `c` and in-block values `r_k`, `0 ≤ c ≤ r_k < 1`, the matrix is `c·J + Σ_k (r_k − c)·J_k + diag(1 − r_k)`: two positive semi-definite terms plus a positive definite diagonal. So `np.linalg.cholesky` succeeds for any subset of the universe.

### 7.2 `GBMSimulator` — pure math

Synchronous, no asyncio, no cache. All randomness comes from one injected `np.random.Generator`, so a seeded simulator is fully reproducible. (Today's code mixes `np.random` global state and the `random` module.)

```python
# backend/app/market/simulator.py  (part 1 of 2)
"""GBM market simulator and its MarketDataSource adapter."""

from __future__ import annotations

import asyncio
import logging
import math
from collections.abc import Iterable

import numpy as np

from .cache import PriceCache
from .errors import UnknownTickerError
from .interface import MarketDataSource
from .seed_prices import CROSS_SECTOR_CORR, SECTOR_CORR, TICKER_UNIVERSE, is_known_ticker
from .tickers import normalize_ticker

logger = logging.getLogger(__name__)


class GBMSimulator:
    """Correlated geometric Brownian motion over the known universe.

        S(t+dt) = S(t) * exp((mu - sigma^2/2) * dt + sigma * sqrt(dt) * Z)

    Z is a standard normal vector correlated by sector via a Cholesky factor.
    Prices keep full precision internally; callers round at the edge.
    """

    TRADING_SECONDS_PER_YEAR = 252 * 6.5 * 3600  # 5,896,800
    DEFAULT_DT = 0.5 / TRADING_SECONDS_PER_YEAR  # one 0.5 s tick ≈ 8.48e-8 years

    def __init__(
        self,
        tickers: Iterable[str] = (),
        dt: float = DEFAULT_DT,
        event_probability: float = 0.001,
        rng: np.random.Generator | None = None,
    ) -> None:
        self._dt = dt
        self._sqrt_dt = math.sqrt(dt)
        self._event_prob = event_probability
        self._rng = rng if rng is not None else np.random.default_rng()
        self._tickers: list[str] = []  # order == row order of the Cholesky factor
        self._prices: dict[str, float] = {}  # tracked tickers, full precision
        self._baselines: dict[str, float] = {}  # open_price; never reset once set
        self._parked: dict[str, float] = {}  # last price of removed tickers
        self._cholesky: np.ndarray | None = None
        self.add_tickers(tickers)

    # ---------------- public API ----------------

    def step(self) -> dict[str, float]:
        """Advance every tracked ticker one tick. Returns {ticker: price} (full precision)."""
        n = len(self._tickers)
        if n == 0:
            return {}
        z = self._rng.standard_normal(n)
        if self._cholesky is not None:
            z = self._cholesky @ z
        shocks = self._rng.random(n) < self._event_prob

        out: dict[str, float] = {}
        for i, t in enumerate(self._tickers):
            spec = TICKER_UNIVERSE[t]
            drift = (spec.mu - 0.5 * spec.sigma**2) * self._dt
            diffusion = spec.sigma * self._sqrt_dt * z[i]
            price = self._prices[t] * math.exp(drift + diffusion)
            if shocks[i]:
                magnitude = self._rng.uniform(0.02, 0.05)
                sign = 1.0 if self._rng.random() < 0.5 else -1.0
                price *= 1.0 + sign * magnitude
                logger.debug("Random event on %s: %.1f%% %s", t, magnitude * 100,
                             "up" if sign > 0 else "down")
            self._prices[t] = price
            out[t] = price
        return out

    def add_ticker(self, ticker: str) -> None:
        """Track a known ticker. Raises UnknownTickerError; no-op if already tracked."""
        self.add_tickers([ticker])

    def add_tickers(self, tickers: Iterable[str]) -> None:
        """Batch add with a single Cholesky rebuild. Raises on the first unknown ticker
        before changing anything."""
        new = [t for t in dict.fromkeys(tickers) if t not in self._prices]
        for t in new:
            if not is_known_ticker(t):
                raise UnknownTickerError(t)
        if not new:
            return
        for t in new:
            spec = TICKER_UNIVERSE[t]
            self._tickers.append(t)
            self._prices[t] = self._parked.pop(t, spec.seed_price)  # resume if re-added
            self._baselines.setdefault(t, spec.seed_price)
        self._rebuild_cholesky()

    def remove_ticker(self, ticker: str) -> None:
        """Stop tracking; the last price is parked so a re-add resumes from it."""
        if ticker not in self._prices:
            return
        self._tickers.remove(ticker)
        self._parked[ticker] = self._prices.pop(ticker)
        self._rebuild_cholesky()

    def get_price(self, ticker: str) -> float | None:
        return self._prices.get(ticker)

    def get_open_price(self, ticker: str) -> float | None:
        return self._baselines.get(ticker) if ticker in self._prices else None

    def get_tickers(self) -> list[str]:
        return list(self._tickers)

    # ---------------- internals ----------------

    @staticmethod
    def pairwise_correlation(t1: str, t2: str) -> float:
        s1, s2 = TICKER_UNIVERSE[t1].sector, TICKER_UNIVERSE[t2].sector
        if s1 == s2 and s1 in SECTOR_CORR:
            return SECTOR_CORR[s1]
        return CROSS_SECTOR_CORR

    def _rebuild_cholesky(self) -> None:
        """O(n^3) with n <= 52: microseconds. Called on every add/remove."""
        n = len(self._tickers)
        if n <= 1:
            self._cholesky = None
            return
        corr = np.eye(n)
        for i in range(n):
            for j in range(i + 1, n):
                rho = self.pairwise_correlation(self._tickers[i], self._tickers[j])
                corr[i, j] = corr[j, i] = rho
        self._cholesky = np.linalg.cholesky(corr)
```

Resume semantics in one example: NVDA is removed at $812.40 and added again a minute later. It comes back at $812.40 (no jump to the $800 seed), and its day change is still measured from $800. A parked ticker does not move while untracked; nobody can see that.

`step()` now returns full-precision prices, and the adapter (or the cache) rounds. Today's version returns rounded values, which is harmless but means the caller cannot tell; rounding in one place is cleaner.

### 7.3 `SimulatorDataSource` — the async adapter

```python
# backend/app/market/simulator.py  (part 2 of 2)


class SimulatorDataSource(MarketDataSource):
    """MarketDataSource backed by GBMSimulator. Ticks every `update_interval` seconds."""

    name = "simulator"

    def __init__(
        self,
        price_cache: PriceCache,
        update_interval: float = 0.5,
        event_probability: float = 0.001,
        rng: np.random.Generator | None = None,
    ) -> None:
        self._cache = price_cache
        self._interval = update_interval
        self._sim = GBMSimulator(event_probability=event_probability, rng=rng)
        self._task: asyncio.Task | None = None

    async def start(self, tickers: Iterable[str]) -> None:
        if self._task is not None:
            raise RuntimeError("SimulatorDataSource already started")
        valid: list[str] = []
        for raw in tickers:
            try:
                t = normalize_ticker(raw)
            except UnknownTickerError:
                logger.warning("Simulator: skipping malformed ticker %r", raw)
                continue
            if not is_known_ticker(t):
                logger.warning("Simulator: skipping unknown ticker %s", t)
                continue
            valid.append(t)
        self._sim.add_tickers(valid)
        for t in self._sim.get_tickers():  # prices available before the first tick
            self._write(t)
        self._task = asyncio.create_task(self._run_loop(), name="simulator-loop")
        logger.info("Simulator started with %d tickers", len(self._sim.get_tickers()))

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task is not None and not task.done():
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass

    async def add_ticker(self, ticker: str) -> None:
        t = normalize_ticker(ticker)
        if t in self._sim.get_tickers() and t in self._cache:
            return
        self._sim.add_ticker(t)  # raises UnknownTickerError, tracks nothing
        self._write(t)  # post-condition: price in cache
        logger.info("Simulator: added %s", t)

    async def remove_ticker(self, ticker: str) -> None:
        try:
            t = normalize_ticker(ticker)
        except UnknownTickerError:
            return
        self._sim.remove_ticker(t)
        self._cache.remove(t)

    def get_tickers(self) -> list[str]:
        return self._sim.get_tickers()

    async def is_known_ticker(self, ticker: str) -> bool:
        try:
            return is_known_ticker(normalize_ticker(ticker))
        except UnknownTickerError:
            return False

    # ---------------- internals ----------------

    def _write(self, t: str) -> None:
        """Write current price AND baseline (used on start and on every (re)add)."""
        self._cache.update(t, self._sim.get_price(t), open_price=self._sim.get_open_price(t))

    async def _run_loop(self) -> None:
        while True:
            try:
                for t, price in self._sim.step().items():
                    self._cache.update(t, price)  # baseline is sticky in the cache
            except Exception:
                logger.exception("Simulator step failed")  # never let the loop die
            await asyncio.sleep(self._interval)
```

Notes:

- **No locks needed in the simulator.** Everything runs on the event loop, and neither `add_ticker` nor `remove_ticker` awaits between touching the simulator and the cache, so they cannot interleave with `step()`.
- `start()` with `["AAPL", "XYZQ", ""]` tracks only AAPL and logs two warnings.
- Cadence: `sleep(0.5)` after a step of ~50 µs gives about 2 ticks/s. A fixed-rate scheduler isn't worth it.

---

## 8. Massive client

Vendor details (plans, endpoints, field names, units) are in `MASSIVE_API.md`. The facts that shape this design:

- The `massive` client is **synchronous** (urllib3). Every call goes through `asyncio.to_thread`.
- **Free keys cannot call snapshots** (403, `NOT_AUTHORIZED`, "not entitled"). They get end-of-day data only, with a limit of **5 requests/min**.
- Snapshot `last_trade` is `None` on the Starter plan, and `day.c` is `0` right after the daily reset. Price needs a fallback chain.
- `last_trade.sip_timestamp` and `updated` are **nanoseconds**; aggregate `timestamp`s are **milliseconds**. There is no `last_trade.timestamp` attribute (the current code's bug).
- `BadResponse` carries only the response body text, no status code. The status is read from the JSON body's `status` field.
- `get_snapshot_all(tickers=[...])` silently omits unknown tickers, so validation on add needs the single-ticker endpoint (paid) or the grouped-daily universe (free).

### 8.1 Modes

`start()` probes once with `get_snapshot_all("stocks", tickers=["AAPL"])`:

| Probe result | Mode | Background work |
|---|---|---|
| 200 | `snapshot` | every `poll_interval` (15 s): one `get_snapshot_all(tickers=tracked)` |
| `BadResponse` meaning "not entitled" | `eod` | load the EOD universe (2–6 grouped-daily calls), then refresh every `eod_refresh_interval` (1 h) |
| Anything else (bad key, network, 5xx) | stays `unknown` | log an error; retry detection every `poll_interval`. The cache stays empty; trades return "No price available for X"; `add_ticker` raises `MarketDataError` |

The client is built with `retries=0`. On the free plan, urllib3's automatic 429 retries spend the 5/min budget, and on paid plans our own loop retries 15 s later anyway. `read_timeout=5.0` stops a hung request from stalling `add_ticker` (and the HTTP request behind it) for the default 10 s.

### 8.2 Code

```python
# backend/app/market/massive_client.py
"""Massive (formerly Polygon.io) REST client: real market data.

Two modes, chosen at start by probing the key:
  snapshot  paid plans: poll the multi-ticker snapshot endpoint
  eod       free plan:  end-of-day closes from the grouped-daily endpoint
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections import deque
from collections.abc import Awaitable, Callable, Iterable
from datetime import date, timedelta
from typing import Any, Literal

from massive import RESTClient
from massive.exceptions import BadResponse

from .cache import PriceCache
from .errors import MarketDataError, UnknownTickerError
from .interface import MarketDataSource
from .tickers import normalize_ticker

logger = logging.getLogger(__name__)

Mode = Literal["unknown", "snapshot", "eod"]
STOCKS = "stocks"  # SnapshotMarketType.STOCKS
FREE_TIER_CALLS_PER_MINUTE = 5
EOD_MAX_LOOKBACK_DAYS = 10


# ====================== pure parsing helpers (unit-tested directly) ======================


def snapshot_price(s: Any) -> float | None:
    """Best current price from a TickerSnapshot. None and 0 count as missing."""
    for value in (
        s.last_trade.price if s.last_trade else None,  # Developer plan and up
        s.min.close if s.min else None,  # Starter: no last_trade
        s.day.close if s.day else None,
        s.prev_day.close if s.prev_day else None,  # pre-market / right after reset
    ):
        if value:
            return float(value)
    return None


def snapshot_timestamp(s: Any) -> float | None:
    """Unix seconds. last_trade/updated are ns, minute bars are ms."""
    if s.last_trade and s.last_trade.sip_timestamp:
        return s.last_trade.sip_timestamp / 1e9
    if s.updated:
        return s.updated / 1e9
    if s.min and s.min.timestamp:
        return s.min.timestamp / 1e3
    return None


def snapshot_prev_close(s: Any) -> float | None:
    """Previous trading day's close: FinAlly's open_price in snapshot mode."""
    if s.prev_day and s.prev_day.close:
        return float(s.prev_day.close)
    return None


def error_status(exc: BaseException) -> str:
    """The `status` field of a BadResponse body, e.g. 'NOT_FOUND', or ''."""
    try:
        body = json.loads(str(exc))
    except ValueError:
        return ""
    return str(body.get("status", "")) if isinstance(body, dict) else ""


def is_not_entitled(exc: BaseException) -> bool:
    """True if the key is valid but its plan does not include the endpoint (403)."""
    return isinstance(exc, BadResponse) and (
        "not entitled" in str(exc).lower() or error_status(exc) == "NOT_AUTHORIZED"
    )


class RateLimiter:
    """At most `max_calls` per `period` seconds (sliding window). Used outside snapshot mode."""

    def __init__(
        self,
        max_calls: int,
        period: float = 60.0,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._max = max_calls
        self._period = period
        self._clock = clock  # clock and sleep are injectable for tests
        self._sleep = sleep
        self._calls: deque[float] = deque()
        self._lock = asyncio.Lock()

    async def acquire(self) -> None:
        async with self._lock:
            while True:
                now = self._clock()
                while self._calls and now - self._calls[0] >= self._period:
                    self._calls.popleft()
                if len(self._calls) < self._max:
                    self._calls.append(now)
                    return
                await self._sleep(self._period - (now - self._calls[0]))


# ====================== the data source ======================


class MassiveDataSource(MarketDataSource):
    def __init__(
        self,
        api_key: str,
        price_cache: PriceCache,
        poll_interval: float = 15.0,
        eod_refresh_interval: float = 3600.0,
        client_factory: Callable[[], Any] | None = None,
    ) -> None:
        self._cache = price_cache
        self._poll_interval = poll_interval
        self._eod_interval = eod_refresh_interval
        self._client_factory = client_factory or (
            lambda: RESTClient(api_key=api_key, read_timeout=5.0, retries=0)
        )
        self._client: Any = None
        self._mode: Mode = "unknown"
        self._tickers: list[str] = []
        self._eod: dict[str, tuple[float, float]] = {}  # ticker -> (last_close, prev_close)
        self._eod_date = ""  # date of the latest loaded grouped-daily bars
        self._limiter = RateLimiter(FREE_TIER_CALLS_PER_MINUTE)
        self._task: asyncio.Task | None = None

    # ---------------- interface ----------------

    @property
    def name(self) -> str:
        return "massive" if self._mode == "unknown" else f"massive-{self._mode}"

    @property
    def mode(self) -> Mode:
        return self._mode

    async def start(self, tickers: Iterable[str]) -> None:
        if self._task is not None:
            raise RuntimeError("MassiveDataSource already started")
        self._client = self._client_factory()
        for raw in tickers:
            try:
                t = normalize_ticker(raw)
            except UnknownTickerError:
                logger.warning("Massive: skipping malformed ticker %r", raw)
                continue
            if t not in self._tickers:
                self._tickers.append(t)

        try:
            await self._refresh()  # detect mode + first fill, before the app serves
        except Exception:
            logger.exception("Massive: initial fetch failed; will retry in background")

        if self._mode == "eod" and self._eod:
            unknown = [t for t in self._tickers if t not in self._eod]
            if unknown:
                logger.warning("Massive EOD: skipping unknown tickers %s", unknown)
                self._tickers = [t for t in self._tickers if t in self._eod]

        self._task = asyncio.create_task(self._run_loop(), name="massive-poller")
        logger.info("Massive started: mode=%s, %d tickers", self._mode, len(self._tickers))

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task is not None and not task.done():
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass

    async def add_ticker(self, ticker: str) -> None:
        t = normalize_ticker(ticker)
        if t in self._tickers and t in self._cache:
            return
        if self._mode == "unknown":
            try:
                await self._refresh()  # maybe the API is back
            except Exception:
                logger.exception("Massive: refresh during add_ticker failed")

        if self._mode == "snapshot":
            price, open_price, ts = await self._fetch_one(t)  # raises on unknown / outage
        elif self._mode == "eod":
            price, open_price = self._lookup_eod(t)
            ts = None
        else:
            raise MarketDataError(f"Could not validate {t}: market data unavailable")

        if t not in self._tickers:  # re-check: we may have awaited
            self._tickers.append(t)
        self._cache.update(t, price, ts, open_price=open_price)
        logger.info("Massive: added %s at %.2f", t, price)

    async def remove_ticker(self, ticker: str) -> None:
        try:
            t = normalize_ticker(ticker)
        except UnknownTickerError:
            return
        if t in self._tickers:
            self._tickers.remove(t)
        self._cache.remove(t)

    def get_tickers(self) -> list[str]:
        return list(self._tickers)

    async def is_known_ticker(self, ticker: str) -> bool:
        try:
            t = normalize_ticker(ticker)
        except UnknownTickerError:
            return False
        try:
            if self._mode == "snapshot":
                await self._fetch_one(t)
                return True
            if self._mode == "eod":
                self._lookup_eod(t)
                return True
        except UnknownTickerError:
            return False
        raise MarketDataError(f"Could not validate {t}: market data unavailable")

    # ---------------- background work ----------------

    async def _run_loop(self) -> None:
        while True:
            await asyncio.sleep(self._next_delay())
            try:
                await self._refresh()
            except Exception:
                logger.exception("Massive refresh failed (mode=%s)", self._mode)

    def _next_delay(self) -> float:
        # Until the EOD universe has loaded once, retry at the fast cadence.
        if self._mode == "eod" and self._eod:
            return self._eod_interval
        return self._poll_interval

    async def _refresh(self) -> None:
        if self._mode == "unknown":
            await self._detect_mode()
        if self._mode == "snapshot":
            await self._poll_snapshots()
        elif self._mode == "eod":
            await self._refresh_eod()

    async def _call(self, fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
        """Run a blocking client call in a thread; rate-limited unless on a paid plan."""
        if self._mode != "snapshot":
            await self._limiter.acquire()
        return await asyncio.to_thread(fn, *args, **kwargs)

    async def _detect_mode(self) -> None:
        try:
            await self._call(self._client.get_snapshot_all, STOCKS, tickers=["AAPL"])
        except BadResponse as exc:
            if is_not_entitled(exc):
                self._mode = "eod"
                logger.info("Massive: key has no snapshot access; using end-of-day prices")
            else:
                logger.error("Massive: key check failed: %s", exc)
            return
        except Exception as exc:  # network, timeout
            logger.error("Massive: key check failed: %s", exc)
            return
        self._mode = "snapshot"
        logger.info("Massive: snapshot access OK; polling every %.0fs", self._poll_interval)

    # ---------------- snapshot mode ----------------

    async def _poll_snapshots(self) -> None:
        tickers = list(self._tickers)  # copy: add/remove may run while we await
        if not tickers:
            return
        snaps = await self._call(self._client.get_snapshot_all, STOCKS, tickers=tickers)
        written = 0
        for s in snaps or []:
            t = getattr(s, "ticker", None)
            if not t or t not in self._tickers:  # removed while the request was in flight
                continue
            price = snapshot_price(s)
            if price is None:
                continue  # one bad snapshot never fails the batch
            self._cache.update(t, price, snapshot_timestamp(s), open_price=snapshot_prev_close(s))
            written += 1
        logger.debug("Massive poll: %d/%d tickers priced", written, len(tickers))

    async def _fetch_one(self, t: str) -> tuple[float, float | None, float | None]:
        """Validate and price one ticker: (price, open_price, timestamp)."""
        try:
            snap = await self._call(self._client.get_snapshot_ticker, STOCKS, t)
        except BadResponse as exc:
            if error_status(exc) == "NOT_FOUND":
                raise UnknownTickerError(t) from exc
            raise MarketDataError(f"Could not validate {t}: market data unavailable") from exc
        except Exception as exc:
            raise MarketDataError(f"Could not validate {t}: market data unavailable") from exc
        price = snapshot_price(snap) if snap is not None else None
        if price is None:
            raise UnknownTickerError(t)
        return price, snapshot_prev_close(snap), snapshot_timestamp(snap)

    # ---------------- EOD mode ----------------

    async def _refresh_eod(self) -> None:
        """Load the two latest trading days of grouped bars, newest first.

        Costs 2 calls on a weekday, 4 after a weekend, more around holidays.
        If the newest day with data is already loaded, stops after finding it.
        """
        found: list[tuple[str, dict[str, float]]] = []
        d = date.today() - timedelta(days=1)  # free keys: today's bar appears after close
        for _ in range(EOD_MAX_LOOKBACK_DAYS):
            day = d.isoformat()
            if not found and day == self._eod_date:
                self._write_eod_prices()  # nothing new
                return
            bars = await self._call(self._client.get_grouped_daily_aggs, day, adjusted=True)
            if bars:
                found.append((day, {b.ticker: float(b.close) for b in bars if b.ticker and b.close}))
                if len(found) == 2:
                    break
            d -= timedelta(days=1)
        if len(found) < 2:
            raise MarketDataError("Massive EOD: could not find two trading days of data")

        (latest_day, latest), (_, previous) = found
        self._eod = {t: (c, previous.get(t, c)) for t, c in latest.items()}
        self._eod_date = latest_day
        logger.info("Massive EOD: loaded %d tickers for %s", len(self._eod), latest_day)
        self._write_eod_prices()

    def _write_eod_prices(self) -> None:
        for t in list(self._tickers):
            if t in self._eod:
                last_close, prev_close = self._eod[t]
                self._cache.update(t, last_close, open_price=prev_close)

    def _lookup_eod(self, t: str) -> tuple[float, float]:
        if not self._eod:
            raise MarketDataError(f"Could not validate {t}: market data unavailable")
        if t not in self._eod:
            raise UnknownTickerError(t)
        return self._eod[t]
```

### 8.3 Behavior examples

**Paid key (Developer plan), poll cycle.** The tracked set is `["AAPL", "PYPL"]`; one request:

```
GET /v2/snapshot/locale/us/markets/stocks/tickers?tickers=AAPL,PYPL
→ AAPL: lastTrade.p=191.23, lastTrade.t=1765280000123456789, prevDay.c=190.00
```

```python
cache.get("AAPL").to_dict()
# {'ticker': 'AAPL', 'price': 191.23, 'previous_price': 191.10, 'open_price': 190.0,
#  'timestamp': 1765280000.1234567, 'change': 0.13, ..., 'day_change_percent': 0.6474, ...}
```

**Starter plan**: `lastTrade` is absent, so the price comes from `min.c`, and the timestamp from `updated` (ns).

**Free key at startup on a Monday.** The probe gets 403 → `eod`. The grouped-daily calls are Sunday (empty), Saturday (empty), Friday (bars), Thursday (bars): 4 calls plus the probe, exactly the 5/min budget. AAPL is written as `price = Friday close`, `open_price = Thursday close`. Hourly refreshes then find Sunday and Saturday empty and Friday already loaded, which is 3 calls per hour, until Tuesday's run picks up Monday.

**Unknown ticker, paid key**: `add_ticker("XYZQ")` → `BadResponse('{"status":"NOT_FOUND",...}')` → `UnknownTickerError("Unknown ticker: XYZQ")` → route returns 400. **Unknown ticker, free key**: not in `self._eod` → the same error with no API call.

**Massive unreachable while adding**: `MarketDataError("Could not validate PYPL: market data unavailable")` → 400 with that message; the user can retry.

---

## 9. Factory, tracked-ticker sync, SSE stream

### 9.1 Factory

```python
# backend/app/market/factory.py
"""Selects the market data source from the environment."""

from __future__ import annotations

import logging
import os

from .cache import PriceCache
from .interface import MarketDataSource
from .massive_client import MassiveDataSource
from .simulator import SimulatorDataSource

logger = logging.getLogger(__name__)


def create_market_data_source(price_cache: PriceCache) -> MarketDataSource:
    """MASSIVE_API_KEY non-empty → MassiveDataSource, else SimulatorDataSource. Not started.

    Optional: MASSIVE_POLL_INTERVAL (seconds, default 15) for paid keys that can poll faster.
    """
    api_key = os.environ.get("MASSIVE_API_KEY", "").strip()
    if api_key:
        poll = _float_env("MASSIVE_POLL_INTERVAL", 15.0, minimum=1.0)
        logger.info("Market data source: Massive (poll %.0fs)", poll)
        return MassiveDataSource(api_key=api_key, price_cache=price_cache, poll_interval=poll)
    logger.info("Market data source: GBM simulator")
    return SimulatorDataSource(price_cache=price_cache)


def _float_env(name: str, default: float, minimum: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        return max(minimum, float(raw))
    except ValueError:
        logger.warning("Ignoring invalid %s=%r", name, raw)
        return default
```

### 9.2 Keeping the tracked set right

PLAN.md §6 says: tracked = **watchlist ∪ open positions**. The market package takes the wanted set as an argument; the DB layer supplies it with `SELECT ticker FROM watchlist WHERE user_id=? UNION SELECT ticker FROM positions WHERE user_id=?`.

```python
# backend/app/market/tracking.py
"""Reconcile a data source's tracked tickers with the set the app wants."""

from __future__ import annotations

import asyncio
import logging
import weakref
from collections.abc import Iterable

from .errors import MarketDataError
from .interface import MarketDataSource
from .tickers import normalize_ticker

logger = logging.getLogger(__name__)

# One lock per source, so two concurrent requests cannot interleave their syncs
# (add_ticker awaits network I/O in Massive mode).
_locks: weakref.WeakKeyDictionary[MarketDataSource, asyncio.Lock] = weakref.WeakKeyDictionary()


async def sync_tracked_tickers(source: MarketDataSource, wanted: Iterable[str]) -> None:
    """Make `source` track exactly `wanted`: removes first, then adds.

    Never raises for individual tickers. A ticker in `wanted` that cannot be
    tracked (stale DB row, Massive outage) is logged and skipped.
    """
    wanted_set: set[str] = set()
    for raw in wanted:
        try:
            wanted_set.add(normalize_ticker(raw))
        except MarketDataError:
            logger.warning("sync: skipping malformed ticker %r", raw)

    lock = _locks.setdefault(source, asyncio.Lock())
    async with lock:
        current = set(source.get_tickers())
        for t in sorted(current - wanted_set):
            await source.remove_ticker(t)
        for t in sorted(wanted_set - current):
            try:
                await source.add_ticker(t)
            except MarketDataError as exc:
                logger.warning("sync: cannot track %s: %s", t, exc)
```

Callers follow two rules:

1. **Before you need a price** for a ticker that might not be tracked, `await source.add_ticker(t)`. That validates it and guarantees a cached price.
2. **After any change** to the watchlist or positions (including failed trades and resets), `await sync_tracked_tickers(source, db.tracked_tickers(user_id))`.

Those two rules cover every case in PLAN.md §6 with no special-case code:

| Event | What happens |
|---|---|
| Watchlist add | rule 1 validates and tracks it, then the DB insert; sync is a no-op |
| Watchlist remove of a held ticker | DB delete, then sync keeps it (still a position) |
| Watchlist remove of an unheld ticker | DB delete, then sync removes it from the source and cache |
| Trade in an untracked known ticker | rule 1 tracks it; after the trade, sync keeps it (now a position) |
| Failed trade in an untracked ticker | rule 1 tracked it; sync afterwards drops it again |
| Sell out of a non-watchlist ticker | position row deleted; sync drops it |
| Reset | DB reset, then sync with the 10 defaults |
| Startup | `source.start(db.tracked_tickers())` |

### 9.3 SSE stream

Behavior per PLAN.md §6: the first message is `retry: 1000`. Every 500 ms the generator compares `cache.version`. If it changed, it sends **one** event with **all** cached tickers, keyed by ticker.

Changes from today's file:

- The `APIRouter` is created **inside** the factory. Today it is module-level, so calling the factory twice (as tests do) registers `/prices` twice.
- When a change leaves the cache empty, it sends `data: {}` so clients drop stale tickers. Today it sends nothing.
- A `: keepalive` comment line every 15 s with no data, so idle connections (EOD mode, empty watchlist) survive proxies. `EventSource` ignores comment lines.
- The generator takes an `is_disconnected` callable instead of the `Request`, so tests can drive it without a server.

```python
# backend/app/market/stream.py
"""SSE endpoint: GET /api/stream/prices."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import AsyncGenerator, Awaitable, Callable

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse

from .cache import PriceCache

logger = logging.getLogger(__name__)

SSE_HEADERS = {
    "Cache-Control": "no-cache",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",  # disable proxy buffering (nginx, some PaaS)
}


def create_stream_router(
    price_cache: PriceCache,
    interval: float = 0.5,
    heartbeat: float = 15.0,
) -> APIRouter:
    router = APIRouter(prefix="/api/stream", tags=["streaming"])

    @router.get("/prices")
    async def stream_prices(request: Request) -> StreamingResponse:
        return StreamingResponse(
            generate_price_events(price_cache, request.is_disconnected, interval, heartbeat),
            media_type="text/event-stream",
            headers=SSE_HEADERS,
        )

    return router


async def generate_price_events(
    price_cache: PriceCache,
    is_disconnected: Callable[[], Awaitable[bool]],
    interval: float = 0.5,
    heartbeat: float = 15.0,
) -> AsyncGenerator[str, None]:
    yield "retry: 1000\n\n"
    last_version = -1
    last_sent = time.monotonic()
    try:
        while not await is_disconnected():
            now = time.monotonic()
            version = price_cache.version
            if version != last_version:
                last_version = version
                payload = {t: u.to_dict() for t, u in price_cache.get_all().items()}
                yield f"data: {json.dumps(payload)}\n\n"
                last_sent = now
            elif now - last_sent >= heartbeat:
                yield ": keepalive\n\n"
                last_sent = now
            await asyncio.sleep(interval)
    except asyncio.CancelledError:
        pass  # client went away mid-sleep; Starlette cancels the generator
```

Wire format seen by the browser:

```
retry: 1000

data: {"AAPL": {"ticker": "AAPL", "price": 190.0, "previous_price": 190.0, "open_price": 190.0, "timestamp": 1765280000.1, "change": 0.0, "change_percent": 0.0, "day_change": 0.0, "day_change_percent": 0.0, "direction": "flat"}, "GOOGL": {...}}

data: {"AAPL": {"ticker": "AAPL", "price": 190.01, "previous_price": 190.0, ...}, "GOOGL": {...}}

: keepalive
```

Frontend side, for reference:

```ts
const es = new EventSource("/api/stream/prices");
es.onmessage = (e) => {
  const batch: Record<string, PriceUpdate> = JSON.parse(e.data);
  // replace the whole map: tickers missing from the batch are no longer tracked
};
es.onerror = () => setStatus(es.readyState === EventSource.CONNECTING ? "reconnecting" : "disconnected");
```

Cost: one `json.dumps` of ≤ ~60 tickers per client per tick, around 10 KB. Fine for a single-user app. With many clients, serialize once per version in a shared broadcaster instead; the cache's version counter already supports that.

---

## 10. Integration with the rest of the backend

None of this lives in `app/market/`, but it is the contract the backend agent implements against. Module names (`app.db`, `app.portfolio`, …) are suggestions.

### 10.1 App factory and lifespan

```python
# backend/app/main.py  (excerpt)
import asyncio
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from app import db
from app.market import (
    MarketDataError,
    PriceCache,
    create_market_data_source,
    create_stream_router,
)
from app.portfolio import record_snapshot, snapshot_loop

USER = "default"


def create_app() -> FastAPI:
    cache = PriceCache()
    source = create_market_data_source(cache)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        db.init_db()                                  # create + seed if needed
        await source.start(db.tracked_tickers(USER))  # watchlist ∪ positions
        record_snapshot(cache, USER)                  # PLAN §7: P&L chart never empty
        snapshots = asyncio.create_task(snapshot_loop(cache, USER, every=30))
        try:
            yield
        finally:
            snapshots.cancel()
            await source.stop()

    app = FastAPI(lifespan=lifespan)
    app.state.price_cache = cache
    app.state.market = source

    @app.exception_handler(MarketDataError)
    async def market_error(_: Request, exc: MarketDataError) -> JSONResponse:
        return JSONResponse({"error": str(exc)}, status_code=400)

    @app.get("/api/health")
    async def health() -> dict:
        return {"status": "ok", "market_data": source.name}

    app.include_router(create_stream_router(cache))
    # ... portfolio, watchlist and chat routers ...
    app.mount("/", StaticFiles(directory="static", html=True), name="static")  # LAST (PLAN §11)
    return app


app = create_app()
```

Handlers get the market objects from `request.app.state` (or a small `Depends`), so tests can build a fresh app with `create_app()` per test.

### 10.2 Watchlist routes

```python
async def add_to_watchlist(raw: str, source: MarketDataSource, cache: PriceCache) -> dict:
    ticker = normalize_ticker(raw)                      # UnknownTickerError → 400
    if db.on_watchlist(USER, ticker):
        raise ApiError(400, f"{ticker} is already on the watchlist")
    await source.add_ticker(ticker)                     # validates; price now cached
    row = db.insert_watchlist(USER, ticker)
    return watchlist_entry(ticker, row.added_at, cache)  # 201


async def remove_from_watchlist(raw: str, source: MarketDataSource) -> dict:
    ticker = normalize_ticker(raw)
    if not db.delete_watchlist(USER, ticker):
        raise ApiError(404, f"{ticker} is not on the watchlist")
    await sync_tracked_tickers(source, db.tracked_tickers(USER))  # keeps it if held
    return {"ticker": ticker}


def watchlist_entry(ticker: str, added_at: str, cache: PriceCache) -> dict:
    u = cache.get(ticker)
    return {
        "ticker": ticker,
        "price": u.price if u else None,
        "open_price": u.open_price if u else None,
        "day_change_percent": u.day_change_percent if u else None,
        "added_at": added_at,
    }
```

### 10.3 Trade execution (manual and AI)

```python
async def execute_trade(raw: str, side: str, quantity: float,
                        source: MarketDataSource, cache: PriceCache) -> dict:
    ticker = normalize_ticker(raw)
    if side not in ("buy", "sell"):
        raise ApiError(400, "Side must be 'buy' or 'sell'")
    if not quantity or quantity <= 0:
        raise ApiError(400, "Quantity must be greater than 0")
    try:
        await source.add_ticker(ticker)                 # tracks if needed; raises if unknown
        price = cache.get_price(ticker)
        if price is None:
            raise ApiError(400, f"No price available for {ticker}")
        trade, cash = db.apply_trade(USER, ticker, side, quantity, price)  # PLAN §7 rules
        record_snapshot(cache, USER)
        return {"trade": trade, "cash_balance": cash}
    finally:
        await sync_tracked_tickers(source, db.tracked_tickers(USER))
```

The AI path calls the same function. Before trades it auto-adds the ticker to the watchlist with `add_to_watchlist` (PLAN §9), catching the "already on the watchlist" error.

### 10.4 Reset

```python
async def reset(source: MarketDataSource, cache: PriceCache) -> dict:
    db.reset_all(USER)                                  # cash, positions, trades, snapshots, chat
    await sync_tracked_tickers(source, DEFAULT_WATCHLIST)
    record_snapshot(cache, USER)
    return portfolio_view(cache, USER)
```

### 10.5 Reading prices elsewhere

```python
# Portfolio valuation (PLAN §8): fall back to avg_cost when unpriced
current = cache.get_price(p.ticker) or p.avg_cost

# LLM context: compact view of the watchlist with live prices
lines = [f"{t}: ${u.price:.2f} ({u.day_change_percent:+.2f}% today)"
         for t, u in sorted(cache.get_all().items())]
```

---

## 11. Testing

All tests live in `backend/tests/market/` and run with `uv run --extra dev pytest`. `asyncio_mode = "auto"` is already set in `pyproject.toml`. Nothing touches the network: the Massive tests inject a fake client through `client_factory`.

### 11.1 Fake Massive client

```python
# backend/tests/market/fakes.py
"""In-memory stand-in for massive.RESTClient."""

from __future__ import annotations

import json
from types import SimpleNamespace

from massive.exceptions import BadResponse

NS = SimpleNamespace


def snap(ticker, *, last=None, minute=None, day=None, prev=None, sip_ns=None, updated_ns=None):
    """Build an object shaped like massive's TickerSnapshot (attributes only)."""
    return NS(
        ticker=ticker,
        last_trade=NS(price=last, sip_timestamp=sip_ns) if last is not None else None,
        min=NS(close=minute, timestamp=None) if minute is not None else None,
        day=NS(close=day) if day is not None else None,
        prev_day=NS(close=prev) if prev is not None else None,
        updated=updated_ns,
    )


def bad(status: str, message: str = "") -> BadResponse:
    return BadResponse(json.dumps({"status": status, "message": message}))


NOT_ENTITLED = bad("NOT_AUTHORIZED", "You are not entitled to this data. Please upgrade your plan")


class FakeClient:
    def __init__(self, snapshots=None, grouped=None, snapshot_error=None):
        self.snapshots = snapshots or {}  # ticker -> snap
        self.grouped = grouped or {}  # "YYYY-MM-DD" -> {ticker: close}
        self.snapshot_error = snapshot_error  # raised by every snapshot call
        self.calls: list[tuple] = []

    def get_snapshot_all(self, market_type, tickers=None):
        self.calls.append(("all", tuple(tickers or ())))
        if self.snapshot_error:
            raise self.snapshot_error
        return [self.snapshots[t] for t in tickers or () if t in self.snapshots]

    def get_snapshot_ticker(self, market_type, ticker):
        self.calls.append(("one", ticker))
        if self.snapshot_error:
            raise self.snapshot_error
        if ticker not in self.snapshots:
            raise bad("NOT_FOUND", "Ticker not found.")
        return self.snapshots[ticker]

    def get_grouped_daily_aggs(self, day, adjusted=None):
        self.calls.append(("grouped", day))
        return [NS(ticker=t, close=c) for t, c in self.grouped.get(day, {}).items()]
```

### 11.2 Representative tests

```python
# backend/tests/market/test_massive.py  (excerpt)
from datetime import date, timedelta

import pytest

from app.market import MarketDataError, PriceCache, UnknownTickerError
from app.market.massive_client import MassiveDataSource, snapshot_price, snapshot_timestamp

from .fakes import NOT_ENTITLED, FakeClient, snap


def make(client, cache=None):
    cache = cache or PriceCache()
    return MassiveDataSource("key", cache, client_factory=lambda: client), cache


def test_price_fallback_chain():
    assert snapshot_price(snap("A", last=191.23, minute=191.0)) == 191.23  # Developer+
    assert snapshot_price(snap("A", minute=191.0, day=190.5)) == 191.0  # Starter
    assert snapshot_price(snap("A", day=0, prev=190.0)) == 190.0  # right after reset
    assert snapshot_price(snap("A")) is None


def test_timestamps_are_nanoseconds():
    s = snap("A", last=1.0, sip_ns=1_765_280_000_123_456_789)
    assert snapshot_timestamp(s) == pytest.approx(1_765_280_000.123456789)


async def test_snapshot_mode_prices_and_baseline():
    client = FakeClient(snapshots={"AAPL": snap("AAPL", last=191.23, prev=190.0)})
    source, cache = make(client)
    await source.start(["AAPL"])
    try:
        assert source.name == "massive-snapshot"
        u = cache.get("AAPL")
        assert (u.price, u.open_price, u.day_change_percent) == (191.23, 190.0, 0.6474)
    finally:
        await source.stop()


async def test_add_unknown_ticker_raises_and_tracks_nothing():
    client = FakeClient(snapshots={"AAPL": snap("AAPL", last=191.0)})
    source, cache = make(client)
    await source.start([])
    with pytest.raises(UnknownTickerError, match="Unknown ticker: XYZQ"):
        await source.add_ticker("xyzq")
    assert "XYZQ" not in source.get_tickers() and "XYZQ" not in cache
    await source.stop()


async def test_free_key_falls_back_to_eod(monkeypatch):
    d1 = (date.today() - timedelta(days=1)).isoformat()
    d2 = (date.today() - timedelta(days=2)).isoformat()
    client = FakeClient(snapshot_error=NOT_ENTITLED,
                        grouped={d1: {"AAPL": 191.0, "PYPL": 71.0}, d2: {"AAPL": 190.0}})
    source, cache = make(client)
    await source.start(["AAPL", "NOPE"])
    try:
        assert source.name == "massive-eod"
        assert source.get_tickers() == ["AAPL"]  # unknown dropped at start
        assert (cache.get("AAPL").price, cache.get("AAPL").open_price) == (191.0, 190.0)
        n = len(client.calls)
        await source.add_ticker("PYPL")  # EOD lookup: no API call
        assert len(client.calls) == n
        assert cache.get("PYPL").open_price == 71.0  # missing on d2 → baseline = price
    finally:
        await source.stop()


async def test_outage_raises_market_data_error():
    source, _ = make(FakeClient(snapshot_error=ConnectionError("down")))
    await source.start([])
    assert source.name == "massive"
    with pytest.raises(MarketDataError, match="market data unavailable"):
        await source.add_ticker("AAPL")
    await source.stop()


async def test_in_flight_poll_does_not_resurrect_removed_ticker():
    client = FakeClient(snapshots={"AAPL": snap("AAPL", last=191.0)})
    source, cache = make(client)
    await source.start(["AAPL"])
    await source.remove_ticker("AAPL")
    # a poll whose response still contains AAPL
    client.get_snapshot_all = lambda *a, **k: [snap("AAPL", last=192.0)]
    await source._poll_snapshots()
    assert "AAPL" not in cache
    await source.stop()
```

```python
# backend/tests/market/test_contract.py
"""The same contract, run against every implementation."""

import numpy as np
import pytest

from app.market import PriceCache, UnknownTickerError
from app.market.massive_client import MassiveDataSource
from app.market.simulator import SimulatorDataSource

from .fakes import FakeClient, snap


def simulator(cache):
    return SimulatorDataSource(cache, update_interval=0.01, rng=np.random.default_rng(1))


def massive(cache):
    client = FakeClient(snapshots={t: snap(t, last=100.0, prev=99.0) for t in ("AAPL", "PYPL")})
    return MassiveDataSource("k", cache, poll_interval=0.01, client_factory=lambda: client)


@pytest.fixture(params=[simulator, massive], ids=["simulator", "massive"])
async def source_and_cache(request):
    cache = PriceCache()
    source = request.param(cache)
    await source.start(["AAPL"])
    yield source, cache
    await source.stop()


async def test_contract(source_and_cache):
    source, cache = source_and_cache
    assert source.get_tickers() == ["AAPL"] and cache.get("AAPL") is not None
    await source.add_ticker(" pypl ")
    assert cache.get("PYPL") is not None  # price immediately
    await source.add_ticker("PYPL")  # idempotent
    assert source.get_tickers().count("PYPL") == 1
    with pytest.raises(UnknownTickerError):
        await source.add_ticker("XYZQ")
    assert await source.is_known_ticker("PYPL") and not await source.is_known_ticker("XYZQ")
    await source.remove_ticker("PYPL")
    assert "PYPL" not in cache and "PYPL" not in source.get_tickers()
    await source.remove_ticker("PYPL")  # no-op
    await source.stop()
    await source.stop()  # idempotent
```

```python
# backend/tests/market/test_simulator.py  (excerpt)
import numpy as np

from app.market.seed_prices import CROSS_SECTOR_CORR, SECTOR_CORR, TICKER_UNIVERSE
from app.market.simulator import GBMSimulator


def test_deterministic_with_seed():
    a = GBMSimulator(["AAPL", "NVDA"], rng=np.random.default_rng(42))
    b = GBMSimulator(["AAPL", "NVDA"], rng=np.random.default_rng(42))
    assert [a.step() for _ in range(50)] == [b.step() for _ in range(50)]


def test_cholesky_valid_for_full_universe():
    GBMSimulator(TICKER_UNIVERSE)  # would raise LinAlgError if not positive definite
    assert 0 <= CROSS_SECTOR_CORR <= min(SECTOR_CORR.values()) < 1


def test_intra_sector_correlation():
    sim = GBMSimulator(["AAPL", "MSFT", "XOM"], dt=1 / 252, event_probability=0,
                       rng=np.random.default_rng(7))
    prices = np.array([[p["AAPL"], p["MSFT"], p["XOM"]] for p in (sim.step() for _ in range(20_000))])
    r = np.diff(np.log(prices), axis=0)
    assert abs(np.corrcoef(r[:, 0], r[:, 1])[0, 1] - 0.60) < 0.05  # tech-tech
    assert abs(np.corrcoef(r[:, 0], r[:, 2])[0, 1] - 0.30) < 0.05  # tech-energy


def test_resume_after_re_add():
    sim = GBMSimulator(["NVDA"], rng=np.random.default_rng(3))
    for _ in range(100):
        sim.step()
    before = sim.get_price("NVDA")
    sim.remove_ticker("NVDA")
    sim.add_ticker("NVDA")
    assert sim.get_price("NVDA") == before and sim.get_open_price("NVDA") == 800.0
```

```python
# backend/tests/market/test_stream.py
from app.market import PriceCache
from app.market.stream import generate_price_events


async def test_stream_sends_retry_then_batches_then_empty():
    cache = PriceCache()
    cache.update("AAPL", 190.0)
    ticks = iter([False, False, True])  # connected for two loop turns

    async def disconnected():
        return next(ticks)

    gen = generate_price_events(cache, disconnected, interval=0)
    assert await anext(gen) == "retry: 1000\n\n"
    assert '"AAPL"' in await anext(gen)
    cache.remove("AAPL")
    assert await anext(gen) == "data: {}\n\n"
```

### 11.3 Full test checklist

| Area | Tests |
|---|---|
| models | `day_change*` math; `open_price` defaults to `price`; `to_dict()` has exactly the 10 PLAN keys; zero baseline → 0.0 |
| cache | sticky baseline; explicit `open_price` wins; rounding to cents; `remove` bumps version only when something was removed |
| tickers | the table in §3 |
| seed_prices | ≥ 50 tickers; all PLAN §6 names present; every spec has `seed > 0`, `σ > 0`; correlation invariant |
| simulator | positivity (10k steps, `event_probability=0.5`); determinism; σ√dt statistics within 5 %; sector correlations; events at `p=1` move 2–5 %; unknown rejected; resume; batch add is atomic on an unknown |
| simulator source | `start` skips unknowns; price in cache immediately with `open_price = seed`; loop writes keep baseline; `stop` ends writes |
| massive helpers | price fallback chain; ns/ms timestamps; `error_status` with non-JSON bodies; `is_not_entitled` |
| massive source | mode detection (200 / not entitled / bad key / network); snapshot poll; `open_price` from `prev_day`; add 404 → unknown, outage → `MarketDataError`; EOD load across a weekend; EOD add makes no call; "nothing new" refresh stops early; removed ticker not resurrected; `RateLimiter` waits (injected clock and sleep) |
| tracking | every row of the table in §9.2, using the simulator source |
| stream | retry first; batch on version change; nothing on no change; `{}` when emptied; keepalive after `heartbeat` |
| contract | §11.2 parametrized test against both sources |

---

## 12. Work list against the current code

| # | File | Change | Ref |
|---|---|---|---|
| 1 | `errors.py`, `tickers.py` | New (§3) | PLAN §6 validation |
| 2 | `models.py` | `open_price` (default → `price`), `day_change`, `day_change_percent`, in `to_dict()` | PLAN §6 change 2 |
| 3 | `cache.py` | `update(..., *, open_price=None)` with sticky baseline; `remove()` bumps version | PLAN §6 |
| 4 | `interface.py` | `name`, `is_known_ticker`, documented post-condition and errors; `start` skips unknowns | PLAN §6 |
| 5 | `seed_prices.py` | `TickerSpec`, 52-ticker `TICKER_UNIVERSE`, `SECTOR_CORR`, `DEFAULT_WATCHLIST`, `is_known_ticker`; back-compat `SEED_PRICES` / `TICKER_PARAMS`; delete `DEFAULT_PARAMS` and the old group constants | PLAN §6 change 1 |
| 6 | `simulator.py` | Injected RNG; reject unknowns; `open_price`; resume on re-add; batch add; sector-table correlation | PLAN §6 |
| 7 | `massive_client.py` | Rewrite per §8: mode detection, fallback price chain, ns timestamps via `sip_timestamp`, `open_price = prev_day.close`, validating `add_ticker`, EOD mode with rate limiter, no resurrecting removed tickers, `client_factory` for tests | PLAN §6 changes 3–4 |
| 8 | `tracking.py` | New: `sync_tracked_tickers` | PLAN §6 tracked tickers |
| 9 | `factory.py` | Optional `MASSIVE_POLL_INTERVAL` | — |
| 10 | `stream.py` | Router inside factory; `{}` on empty; keepalive; `is_disconnected` callable | PLAN §6 SSE |
| 11 | `__init__.py`, `backend/CLAUDE.md` | Export new names; update the developer guide | — |
| 12 | tests | Update `test_massive.py` (old mocks set `source._tickers` and patch `RESTClient`; use `client_factory` + `FakeClient` instead); `test_simulator.py` tests that relied on random prices for unknown tickers must expect `UnknownTickerError`; add the files in §11 | PLAN §12 |
| 13 | `market_data_demo.py` | Keeps working through `SEED_PRICES`; optionally show `day_change_percent` | — |

Suggested order: 1–3 (no behavior change for callers) → 4–6 with the simulator tests → 8, 10 → 7 with the fake client → 9, 11–13.

---

## 13. Configuration, edge cases and open verifications

### 13.1 Configuration

| Variable | Default | Effect |
|---|---|---|
| `MASSIVE_API_KEY` | empty | Empty → simulator. Set → Massive, mode detected at start |
| `MASSIVE_POLL_INTERVAL` | `15` | Snapshot-mode poll period in seconds (min 1). Paid plans can use 2–5 |

Constructor-only knobs (for tests): `SimulatorDataSource(update_interval, event_probability, rng)`, `MassiveDataSource(poll_interval, eod_refresh_interval, client_factory)`, `create_stream_router(interval, heartbeat)`.

### 13.2 Edge cases

| Situation | Behavior |
|---|---|
| Empty watchlist and no positions | Sources run with zero tickers; SSE sends `{}` once, then keepalives |
| DB holds a ticker the simulator doesn't know (e.g. data from a Massive run) | `start` skips it with a warning; the position is valued at `avg_cost` (PLAN §8 fallback); trading it returns "Unknown ticker" |
| Massive key invalid | Mode stays `unknown`; logged every 15 s; `/api/health` shows `"market_data": "massive"`; adds and trades fail with clear messages. The app keeps running |
| Massive outage mid-session | Poll errors logged; cache keeps the last prices (stale but usable); adds raise `MarketDataError` |
| Snapshot reset window (3:30–4:00 AM ET) | `day.c == 0` and `last_trade` may be stale; the fallback chain lands on `prev_day.close`. Tickers missing from the response keep their last cached price |
| Concurrent add and poll (Massive) | Poll works on a copy of the list and only writes tickers still tracked |
| Two requests syncing at once | Serialized by the per-source lock in `tracking.py` |
| `stop()` during an in-flight Massive call | The task is cancelled; the worker thread finishes its HTTP call in the background, and its result is discarded |
| Simulator running for days | Prices drift (μ is tiny, σ is not); acceptable. Mean reversion is a listed extension in `MARKET_SIMULATOR.md` §9 |
| Timezone of "yesterday" in EOD mode | `date.today()` in the container (UTC). At worst one extra empty grouped-daily call; no wrong data |

### 13.3 To verify against a real key during implementation

These are the only behaviors the docs and the client source do not settle. Each is isolated in one helper, so a surprise is a one-line fix:

1. **The free-plan 403 body.** Expected `{"status":"NOT_AUTHORIZED","message":"You are not entitled to this data..."}` → `is_not_entitled`.
2. **The single-ticker snapshot for an unknown symbol.** Expected 404 with `status: "NOT_FOUND"` → `_fetch_one`. If it comes back as 200 with an empty `ticker` object instead, the "no usable price → `UnknownTickerError`" branch already handles it.
3. **The bad-key body (401).** Expected `status: "ERROR"`, which keeps the mode `unknown`. If it is `NOT_AUTHORIZED` without "entitled", the source goes to EOD mode, the grouped-daily calls fail, and it retries every 15 s. The outcome is the same (no prices, errors logged), only the log text differs.

```bash
curl -s -H "Authorization: Bearer $MASSIVE_API_KEY" \
  "https://api.massive.com/v2/snapshot/locale/us/markets/stocks/tickers/XYZQ" | python3 -m json.tool
```
