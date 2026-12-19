# Market Data Interface: Unified Python API

The one Python API that all FinAlly backend code uses for stock prices. It runs on **Massive** when `MASSIVE_API_KEY` is set and on the built-in **simulator** otherwise. Code outside `backend/app/market/` never knows which one is active.

This is the target design. It builds on what already exists in `backend/app/market/` and adds what PLAN.md §6 requires: `open_price` / day change, known-ticker validation, a guaranteed price on add, and tracked tickers = watchlist ∪ positions. It also fixes the Massive problems found in MASSIVE_API.md §9. §8 lists every change against the current code. It supersedes `planning/archive/MARKET_INTERFACE.md`.

Related docs: MASSIVE_API.md (the vendor API) and MARKET_SIMULATOR.md (the simulator internals).

---

## 1. Design in one picture

```
                    create_market_data_source(cache)   ← reads MASSIVE_API_KEY
                                   │
              ┌────────────────────┴────────────────────┐
              ▼                                         ▼
   SimulatorDataSource                        MassiveDataSource
   (GBM, 500 ms ticks)                        mode "snapshot" (paid key, poll 15 s)
                                              mode "eod"      (free key, refresh hourly)
              │  writes                                 │  writes
              └──────────────────┬──────────────────────┘
                                 ▼
                     PriceCache  (ticker → PriceUpdate, version counter)
                                 │  reads
        ┌───────────────┬────────┴────────┬──────────────────┐
        ▼               ▼                 ▼                  ▼
  SSE /api/stream   portfolio value   trade execution   watchlist / chat context
```

Rules:

1. **Producers write, consumers read.** A data source is the only writer of the cache. Everything else reads prices from the cache and never asks the data source for a price.
2. **Consumers only control the tracked set**, through `add_ticker` / `remove_ticker` (or the helper `sync_tracked_tickers`).
3. **`add_ticker` is the validation point.** It either leaves a price in the cache or raises `UnknownTickerError`. Nothing else validates tickers.
4. The market package knows nothing about the database. The caller works out *which* tickers should be tracked (watchlist ∪ positions) and passes that set in.

---

## 2. Module layout

```
backend/app/market/
├── __init__.py        # public exports (below)
├── models.py          # PriceUpdate
├── errors.py          # MarketDataError, UnknownTickerError           (new)
├── tickers.py         # normalize_ticker()                             (new)
├── cache.py           # PriceCache
├── interface.py       # MarketDataSource (ABC)
├── seed_prices.py     # simulator universe: ~50 tickers (see MARKET_SIMULATOR.md)
├── simulator.py       # GBMSimulator + SimulatorDataSource
├── massive_client.py  # MassiveDataSource (snapshot + EOD modes)
├── tracking.py        # sync_tracked_tickers()                         (new)
├── factory.py         # create_market_data_source()
└── stream.py          # create_stream_router() — SSE
```

Public API (`from app.market import ...`):

```python
__all__ = [
    "PriceUpdate", "PriceCache",
    "MarketDataSource", "create_market_data_source",
    "MarketDataError", "UnknownTickerError",
    "normalize_ticker", "sync_tracked_tickers",
    "create_stream_router",
]
```

---

## 3. Core types

### 3.1 `PriceUpdate`: immutable price snapshot (`models.py`)

```python
from __future__ import annotations

import time
from dataclasses import dataclass, field


@dataclass(frozen=True, slots=True)
class PriceUpdate:
    """One ticker's price at one moment. Created only by PriceCache."""

    ticker: str
    price: float
    previous_price: float                 # price at the previous update (for flash direction)
    timestamp: float = field(default_factory=time.time)   # Unix seconds
    open_price: float | None = None       # daily-change baseline; defaults to `price`

    def __post_init__(self) -> None:
        if self.open_price is None:
            object.__setattr__(self, "open_price", self.price)

    # --- tick-to-tick (flash animation) ---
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

    # --- vs baseline ("daily change %") ---
    @property
    def day_change(self) -> float:
        return round(self.price - self.open_price, 4)

    @property
    def day_change_percent(self) -> float:
        if not self.open_price:
            return 0.0
        return round((self.price - self.open_price) / self.open_price * 100, 4)

    def to_dict(self) -> dict:
        """Exact SSE payload shape (PLAN.md §6)."""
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

`open_price` comes after `timestamp` and has a default, so existing calls such as `PriceUpdate("AAPL", 191.0, 190.0, timestamp=...)` still work.

| `open_price` meaning | Simulator | Massive snapshot mode | Massive EOD mode |
|---|---|---|---|
| Baseline for daily change | Seed price (the first price the simulator gave the ticker) | `prev_day.close` | Close of the trading day before the latest one |

### 3.2 Errors (`errors.py`)

```python
class MarketDataError(Exception):
    """Base class. str(e) is a user-facing message, safe to return as {"error": str(e)}."""


class UnknownTickerError(MarketDataError):
    def __init__(self, ticker: str) -> None:
        super().__init__(f"Unknown ticker: {ticker}")
        self.ticker = ticker
```

`MarketDataError` (not `UnknownTickerError`) is raised when Massive cannot be reached while validating, e.g. `"Could not validate PYPL: market data unavailable"`. API routes map **any** `MarketDataError` to HTTP 400 `{"error": str(e)}`.

### 3.3 Ticker normalization (`tickers.py`)

```python
import re

_TICKER_RE = re.compile(r"^[A-Z][A-Z0-9.\-]{0,9}$")   # AAPL, BRK.B, BF-B


def normalize_ticker(raw: str) -> str:
    """Strip and upper-case. Raises UnknownTickerError for strings that cannot be tickers."""
    ticker = (raw or "").strip().upper()
    if not _TICKER_RE.match(ticker):
        raise UnknownTickerError(ticker or raw)
    return ticker
```

Every public `MarketDataSource` method normalizes its input, so callers may pass `"pypl "`.

### 3.4 `PriceCache` (`cache.py`)

Same class as today, with two additions: a sticky `open_price`, and a version bump on `remove`.

```python
class PriceCache:
    """Thread-safe latest-price store. One writer (the data source), many readers."""

    def update(
        self,
        ticker: str,
        price: float,
        timestamp: float | None = None,
        *,
        open_price: float | None = None,
    ) -> PriceUpdate:
        """Record a price. Returns the stored PriceUpdate.

        previous_price = the last stored price (or `price` on first sight -> direction 'flat').
        open_price     = the argument if given, else the last stored open_price,
                         else `price` (first sight). So the baseline is "sticky":
                         producers only pass it when they know it.
        """

    def get(self, ticker: str) -> PriceUpdate | None: ...
    def get_price(self, ticker: str) -> float | None: ...
    def get_all(self) -> dict[str, PriceUpdate]: ...        # shallow copy
    def remove(self, ticker: str) -> None: ...              # NOW also bumps version
    @property
    def version(self) -> int: ...                           # +1 on every update/remove
    def __contains__(self, ticker: str) -> bool: ...
    def __len__(self) -> int: ...
```

Bumping the version on `remove` matters: the SSE loop only sends a batch when the version changes. In EOD mode the version otherwise changes about once an hour, so a removed ticker would stay on the stream until then.

---

## 4. The interface: `MarketDataSource` (`interface.py`)

```python
from abc import ABC, abstractmethod
from collections.abc import Iterable


class MarketDataSource(ABC):
    """A producer of prices into a PriceCache.

    Lifecycle:
        source = create_market_data_source(cache)
        await source.start(initial_tickers)      # once
        await source.add_ticker("PYPL")          # any time; validates
        await source.remove_ticker("PYPL")       # any time
        await source.stop()                      # on shutdown; idempotent
    """

    @property
    @abstractmethod
    def name(self) -> str:
        """'simulator', 'massive-snapshot' or 'massive-eod'. For logs and /api/health."""

    @abstractmethod
    async def start(self, tickers: Iterable[str]) -> None:
        """Begin producing prices for `tickers` and start the background task.

        Unknown tickers in the list are skipped with a warning and do not raise,
        so stale DB rows cannot stop the app from booting. When start() returns,
        every known ticker that could be priced is in the cache.
        """

    @abstractmethod
    async def stop(self) -> None:
        """Cancel the background task. Safe to call more than once; no cache writes afterwards."""

    @abstractmethod
    async def add_ticker(self, ticker: str) -> None:
        """Track `ticker`. No-op if already tracked.

        Post-condition: cache.get(ticker) is not None.
        Raises UnknownTickerError if the ticker is not known, or MarketDataError
        if it cannot be validated right now (Massive unreachable). Nothing is
        tracked when it raises.
        """

    @abstractmethod
    async def remove_ticker(self, ticker: str) -> None:
        """Stop tracking `ticker` and remove it from the cache. No-op if not tracked."""

    @abstractmethod
    def get_tickers(self) -> list[str]:
        """Currently tracked tickers (a copy)."""

    @abstractmethod
    async def is_known_ticker(self, ticker: str) -> bool:
        """True if add_ticker(ticker) would succeed. Does not track it.

        Simulator: membership in the seed universe (no I/O).
        Massive snapshot mode: one single-ticker snapshot call.
        Massive EOD mode: lookup in the cached grouped-daily universe (no I/O).
        """
```

Why `is_known_ticker` exists even though `add_ticker` validates: the chat layer and tests sometimes need a yes/no answer without changing what is tracked. The normal routes should call `add_ticker` and catch the error, which avoids a second network call in Massive mode.

---

## 5. Implementations

### 5.1 `SimulatorDataSource`

Details are in MARKET_SIMULATOR.md. As far as the interface is concerned:

- **Known universe**: the ~50 tickers in `seed_prices.TICKER_UNIVERSE`. Anything else gets `UnknownTickerError`. The current code invents a random price for unknown tickers; that behavior goes away.
- `add_ticker`: adds the ticker to the GBM, then writes `cache.update(t, price, open_price=baseline)` straight away, so a price exists before the call returns.
- `open_price` = the seed price. A ticker that is removed and added again **resumes** from its last simulated price and keeps its baseline. No jump back to the seed.
- `name` = `"simulator"`.

### 5.2 `MassiveDataSource`

```python
class MassiveDataSource(MarketDataSource):
    def __init__(
        self,
        api_key: str,
        price_cache: PriceCache,
        poll_interval: float = 15.0,          # snapshot mode; free-tier-safe default
        eod_refresh_interval: float = 3600.0, # eod mode
    ) -> None: ...
```

**Mode detection** (`start`): build `RESTClient(api_key=..., read_timeout=5.0)`, then probe once with `get_snapshot_all("stocks", tickers=["AAPL"])` in a thread (MASSIVE_API.md §6):

| Probe result | Mode | Producer loop |
|---|---|---|
| 200 | `snapshot` | every `poll_interval`: one `get_snapshot_all(tickers=tracked)` |
| 403 `NOT_AUTHORIZED` | `eod` | at start and every `eod_refresh_interval`: two grouped-daily calls (latest trading day + the one before) |
| 401 / network error | still unknown | log an error; the loop retries detection every `poll_interval`. Cache stays empty, routes return "No price available" |

For the EOD mode client, pass `retries=0`, because automatic 429 retries waste the 5/min budget.

**Snapshot mode** (paid keys):

- Poll: `snaps = await asyncio.to_thread(client.get_snapshot_all, "stocks", tickers=self.get_tickers())`. For each snapshot, `cache.update(s.ticker, snapshot_price(s), snapshot_timestamp(s), open_price=prev_close)`, where `prev_close = s.prev_day.close if s.prev_day and s.prev_day.close else None`. The helpers are in MASSIVE_API.md §5. Skip tickers whose price comes back `None`; one bad snapshot never fails the batch.
- `add_ticker(t)`: `get_snapshot_ticker("stocks", t)` in a thread. A `BadResponse` with 404 or no usable price raises `UnknownTickerError(t)`. A network error or 5xx raises `MarketDataError`. On success, write the price and `prev_day.close` to the cache, **then** append to the tracked list.
- `is_known_ticker(t)`: the same fetch, without writing anything.
- `name` = `"massive-snapshot"`.

**EOD mode** (free keys):

- `self._eod: dict[str, tuple[float, float]]` = `{ticker: (last_close, previous_close)}` for every US stock, loaded by `load_eod()` (MASSIVE_API.md §7.2). It holds roughly 10k entries, which is fine in memory.
- The loop writes `cache.update(t, last_close, open_price=previous_close)` for each tracked ticker after each refresh.
- `add_ticker(t)` / `is_known_ticker(t)`: a lookup in `self._eod`, with **no API call**. Not found raises `UnknownTickerError`.
- Prices do not move during the day. That is the correct result for EOD data; the UI simply shows no flashes.
- `name` = `"massive-eod"`.

**Both modes:**

- All `RESTClient` calls run in `asyncio.to_thread`; the client is synchronous.
- The poll loop catches every exception, logs it, and sleeps. It never dies.
- `remove_ticker`: drop the ticker from the list and call `cache.remove(t)`.
- The poll loop takes a copy of the tracked list at the start of each cycle, so concurrent add/remove calls are safe.
- If a poll that started *before* a `remove_ticker` writes the removed ticker back into the cache, that is a bug. Guard against it: only write tickers still in `self._tickers`.

### 5.3 Factory (`factory.py`)

```python
def create_market_data_source(price_cache: PriceCache) -> MarketDataSource:
    """MASSIVE_API_KEY non-empty → MassiveDataSource, else SimulatorDataSource. Not started."""
    api_key = os.environ.get("MASSIVE_API_KEY", "").strip()
    if api_key:
        return MassiveDataSource(api_key=api_key, price_cache=price_cache)
    return SimulatorDataSource(price_cache=price_cache)
```

Optional, and not required by PLAN.md: read `MASSIVE_POLL_INTERVAL` (seconds) for paid keys that can poll faster (2–5 s).

---

## 6. Keeping the tracked set right (`tracking.py`)

PLAN.md §6: tracked = **watchlist ∪ open positions**. The market package takes the wanted set as an argument; the database layer supplies it.

```python
import logging
from collections.abc import Iterable

from .errors import MarketDataError
from .interface import MarketDataSource
from .tickers import normalize_ticker

logger = logging.getLogger(__name__)


async def sync_tracked_tickers(source: MarketDataSource, wanted: Iterable[str]) -> None:
    """Make the source track exactly `wanted`. Removes first, then adds.

    Never raises for individual tickers: an unknown ticker in `wanted` is logged
    and skipped (it can only come from stale data).
    """
    wanted_set = {normalize_ticker(t) for t in wanted}
    current = set(source.get_tickers())
    for t in sorted(current - wanted_set):
        await source.remove_ticker(t)
    for t in sorted(wanted_set - current):
        try:
            await source.add_ticker(t)
        except MarketDataError as exc:
            logger.warning("Cannot track %s: %s", t, exc)
```

How callers use it comes down to two rules:

1. **Before you need a price** for a ticker that might not be tracked, call `await source.add_ticker(t)`. This validates the ticker and puts a price in the cache.
2. **After any change** to the watchlist or positions (including failed trades and resets), call `await sync_tracked_tickers(source, db.tracked_tickers(user_id))`, where `tracked_tickers` is `SELECT ticker FROM watchlist UNION SELECT ticker FROM positions`.

That covers every case in PLAN.md §6 without special-case code:

| Event | Effect |
|---|---|
| Watchlist add | rule 1 validates and tracks it, then the DB insert |
| Watchlist remove of a held ticker | sync keeps it (still in positions) |
| Sell out of a non-watchlist ticker | sync removes it |
| Trade in an untracked known ticker | rule 1 tracks it; sync after the trade keeps it (now a position) |
| Failed trade in an untracked ticker | rule 1 tracked it; sync afterwards drops it again |
| Reset | DB reset, then sync with the 10 defaults |
| Startup | `source.start(db.tracked_tickers())` |

---

## 7. How the rest of the backend uses it

### 7.1 App wiring (FastAPI lifespan)

```python
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.market import PriceCache, create_market_data_source, create_stream_router


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()                                           # create + seed if needed
    cache = PriceCache()
    source = create_market_data_source(cache)
    await source.start(db.tracked_tickers("default"))   # watchlist ∪ positions
    app.state.price_cache = cache
    app.state.market = source
    record_portfolio_snapshot(cache)                    # PLAN §7: snapshot at startup
    snapshot_task = asyncio.create_task(snapshot_loop(cache))  # every 30 s
    try:
        yield
    finally:
        snapshot_task.cancel()
        await source.stop()


app = FastAPI(lifespan=lifespan)
# Routers that need the cache take it from request.app.state.
# The stream router must exist before the static mount, which is registered last (PLAN §11).
```

`create_stream_router(cache)` needs the cache when routes are registered. Either build the cache at module level (one `PriceCache()` shared by the lifespan), or make the SSE handler read `request.app.state.price_cache`. The second is cleaner and testable.

### 7.2 Watchlist add (`POST /api/watchlist`)

```python
async def add_to_watchlist(raw_ticker: str, source: MarketDataSource, cache: PriceCache) -> dict:
    ticker = normalize_ticker(raw_ticker)               # may raise UnknownTickerError → 400
    if db.on_watchlist(ticker):
        raise ApiError(400, f"{ticker} is already on the watchlist")
    await source.add_ticker(ticker)                     # validates; price now cached
    row = db.insert_watchlist(ticker)
    u = cache.get(ticker)
    return {"ticker": ticker, "price": u.price if u else None,
            "open_price": u.open_price if u else None,
            "day_change_percent": u.day_change_percent if u else None,
            "added_at": row.added_at}
```

### 7.3 Trade (`POST /api/portfolio/trade`, also used for AI trades)

```python
async def execute_trade(raw_ticker: str, side: str, quantity: float, source, cache) -> Trade:
    ticker = normalize_ticker(raw_ticker)
    if quantity <= 0:
        raise ApiError(400, "Quantity must be greater than 0")
    try:
        await source.add_ticker(ticker)                 # tracks if needed; raises if unknown
        price = cache.get_price(ticker)
        if price is None:
            raise ApiError(400, f"No price available for {ticker}")
        trade = db.apply_trade(ticker, side, quantity, price)   # cash/position rules, PLAN §7
        record_portfolio_snapshot(cache)
        return trade
    finally:
        await sync_tracked_tickers(source, db.tracked_tickers("default"))
```

### 7.4 Reading prices elsewhere

```python
u = cache.get("AAPL")                 # PriceUpdate | None
cache.get_price("AAPL")               # float | None
{t: u.to_dict() for t, u in cache.get_all().items()}   # e.g. LLM context

# Portfolio valuation (PLAN §8): fall back to avg_cost when unpriced
current = cache.get_price(p.ticker) or p.avg_cost
```

### 7.5 SSE (`stream.py`)

The behavior stays the same: send `retry: 1000` first, then every 500 ms compare `cache.version` and, if it changed, send one batch `{ticker: update.to_dict()}` with **all** cached tickers. Two fixes:

- Create the `APIRouter` **inside** `create_stream_router`. Today it is module-level, so calling the factory twice (e.g. in tests) registers `/prices` twice.
- When the cache becomes empty after a change (all tickers removed), send `data: {}` so clients drop stale tickers. Today nothing is sent.

---

## 8. Changes against the current code (work list)

| # | File | Change | PLAN ref |
|---|---|---|---|
| 1 | `models.py` | Add `open_price` (default → `price`), `day_change`, `day_change_percent`; include them in `to_dict()` | §6 change 2 |
| 2 | `cache.py` | `update(..., *, open_price=None)` with sticky baseline; `remove()` bumps `version` | §6 |
| 3 | `errors.py`, `tickers.py` | New: `MarketDataError`, `UnknownTickerError`, `normalize_ticker` | §6 validation |
| 4 | `interface.py` | Add `name`, `is_known_ticker`; document the `add_ticker` post-condition and errors; `start` skips unknown tickers | §6 |
| 5 | `seed_prices.py` | ~50-ticker universe (MARKET_SIMULATOR.md §4) | §6 change 1 |
| 6 | `simulator.py` | Reject unknown tickers; pass `open_price`; resume on re-add | §6 |
| 7 | `massive_client.py` | Mode detection (snapshot/EOD); price fallback chain; **ns→s timestamps via `sip_timestamp`**; `open_price = prev_day.close`; validating `add_ticker`; EOD universe; don't write removed tickers | §6 changes 3–4; MASSIVE_API.md §9 |
| 8 | `tracking.py` | New: `sync_tracked_tickers` | §6 tracked tickers |
| 9 | `stream.py` | Router created inside the factory; send `{}` when the cache empties | §6 SSE |
| 10 | `__init__.py`, `backend/CLAUDE.md` | Export the new names; update the developer guide | — |

---

## 9. Tests the implementer should add (`backend/tests/market/`)

- **models**: `day_change*` math; `open_price` defaults to `price`; `to_dict()` has exactly the 10 keys in PLAN.md §6.
- **cache**: open_price is sticky across updates; an explicit open_price overrides it; `remove` bumps the version.
- **normalize_ticker**: `" pypl "` → `"PYPL"`; `"BRK.B"` is accepted; `""`, `"123"` and `"TOOLONGTICKER"` raise.
- **simulator source**: unknown ticker raises with nothing tracked; a price is in the cache right after `add_ticker`; re-add resumes at the last price and keeps the baseline; `start` skips unknown tickers.
- **massive (mocked `RESTClient`)**:
  - mode detection for the 200, 403 and 401 cases
  - snapshot parse with `last_trade` present, with `last_trade` missing (Starter), and with `day.c == 0`
  - timestamps converted from ns
  - `open_price` from `prev_day`
  - `add_ticker` with 404 → `UnknownTickerError` and with a network error → `MarketDataError`
  - EOD load across a weekend (empty grouped results)
  - EOD validation makes no API call
  - a poll in flight does not re-add a removed ticker
- **tracking**: each row of the table in §6.
- **interface conformance**: one parametrized test runs the same contract (start → add → price cached → remove → gone → stop) against both sources, with Massive mocked.
