# Market Simulator: Approach and Code Structure

How FinAlly simulates live stock prices when no `MASSIVE_API_KEY` is set. The simulator is the default data source, and most users will only ever see it, so it has to look convincing: prices that move continuously, related stocks that move together, and an occasional dramatic jump.

This builds on the existing `backend/app/market/simulator.py` and `seed_prices.py` and adds what PLAN.md §6 needs: a ~50-ticker known universe, `open_price`, and rejection of unknown tickers. The interface it implements is in MARKET_INTERFACE.md. It supersedes `planning/archive/MARKET_SIMULATOR.md`.

---

## 1. Goals and non-goals

| Goals | Non-goals |
|---|---|
| Prices update every ~500 ms and visibly move (cents per tick) | Statistical realism over days or weeks |
| Moves are random but never absurd (no negative prices, no 50% jumps) | Order books, bid/ask spreads, volume |
| Stocks in the same sector move together | Market hours, weekends, overnight gaps |
| Occasional 2–5% "news" jumps for drama | Persisting prices across restarts |
| Deterministic when seeded (unit tests) | Mean reversion, volatility clustering |
| A fixed, known universe of ~50 large caps | Inventing prices for arbitrary symbols |

The process restarts from the seed prices on every boot. That is acceptable: positions keep their `avg_cost` in the DB and are revalued at the new simulated prices.

---

## 2. The model: geometric Brownian motion

Each ticker follows GBM, the standard textbook model for stock prices:

```
S(t+dt) = S(t) · exp( (μ − σ²/2)·dt + σ·√dt·Z )
```

| Symbol | Meaning | Typical value |
|---|---|---|
| `S(t)` | current price | seed, e.g. 190.00 |
| `μ` (`mu`) | annualized drift (expected return) | 0.03 – 0.08 |
| `σ` (`sigma`) | annualized volatility | 0.15 (staples) – 0.50 (TSLA) |
| `dt` | tick length as a fraction of a trading year | 0.5 s / 5,896,800 s ≈ 8.48e-8 |
| `Z` | standard normal draw, **correlated** across tickers (§3) | N(0, 1) |

Why GBM:

- **Prices stay positive.** The update multiplies by `exp(...)`, which is always > 0.
- **Moves scale with price.** A $800 stock moves more dollars per tick than a $25 one, but the same percentage for the same σ.
- **σ means what traders expect.** Annual volatility is a familiar number, and each ticker's character comes from one parameter.

**Time scale.** A trading year is `252 days × 6.5 h × 3600 s = 5,896,800 s`, so the simulated clock runs at real trading speed. The size of the moves:

| σ | 1 tick (0.5 s) σ of return | per-tick $ move on a $190 stock | 1-hour σ |
|---|---|---|---|
| 0.17 (V) | 0.005% | ~$0.01 | 0.42% |
| 0.22 (AAPL) | 0.006% | ~$0.012 | 0.54% |
| 0.50 (TSLA) | 0.015% | ~$0.03 | 1.24% |

That gives cent-level ticks, so the price flash fires on most updates, and over an hour of demo the sparklines drift by about half a percent to one percent. Drift `μ·dt` is a few × 1e-9 per tick, which is invisible within a session. μ is kept for correctness and future use.

**Precision.** The simulator keeps full float precision internally and rounds to cents **only when it writes to the cache**. If it rounded internally, every sub-cent move would be lost and low-σ tickers would freeze.

---

## 3. Correlated moves

Independent random walks look fake: on a real screen the tech names go green together. The simulator draws one vector of independent normals per tick and correlates it through the Cholesky factor of a correlation matrix:

```
z_ind  ~ N(0, I)          (n independent draws)
z_corr = L · z_ind        where L·Lᵀ = C (correlation matrix)
```

### Correlation structure: sector blocks

Each ticker belongs to one sector (§4). The pairwise correlation is:

| Pair | ρ |
|---|---|
| Same sector | `SECTOR_CORR[sector]` (table below) |
| Different sectors, or a sector with one member | `CROSS_SECTOR_CORR = 0.3` (the "market factor") |
| Diagonal | 1.0 |

| Sector | Intra-sector ρ | Rationale |
|---|---|---|
| `tech` | 0.60 | Megacaps and semis trade as one factor |
| `finance` | 0.50 | Banks and payments, rate-sensitive |
| `energy` | 0.70 | All driven by oil prices |
| `healthcare` | 0.45 | Pharma names diverge on pipeline news |
| `industrial` | 0.45 | |
| `consumer` | 0.40 | Staples and discretionary mixed |
| `auto` (TSLA) | — | Only member → 0.3 with everything ("does its own thing", as today) |

**The matrix is always valid.** A block matrix with off-block value `c` and in-block values `r_k` satisfying `0 ≤ c ≤ r_k < 1` is positive definite. It splits into `c·J` (PSD) + `Σ_k (r_k − c)·J_k` (PSD) + a diagonal with entries `1 − r_k > 0` (PD). So `np.linalg.cholesky` cannot fail for any subset of tickers, provided this invariant holds. Add a unit test asserting `0 ≤ CROSS_SECTOR_CORR ≤ min(SECTOR_CORR.values()) < 1`, so a careless tweak cannot break Cholesky.

The matrix is rebuilt on every add or remove: O(n³) with n ≤ 52, so microseconds. A tick costs one `n×n @ n` product.

---

## 4. The known universe (`seed_prices.py`)

PLAN.md §6: in simulator mode the known tickers are exactly the seed list. One table defines each ticker's seed price, GBM parameters and sector:

```python
from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class TickerSpec:
    seed_price: float
    sigma: float        # annualized volatility
    mu: float           # annualized drift
    sector: str         # key into SECTOR_CORR, or a sector with a single member


TICKER_UNIVERSE: dict[str, TickerSpec] = {
    # --- default watchlist (values unchanged from today's seed_prices.py) ---
    "AAPL":  TickerSpec(190.00, 0.22, 0.05, "tech"),
    "GOOGL": TickerSpec(175.00, 0.25, 0.05, "tech"),
    "MSFT":  TickerSpec(420.00, 0.20, 0.05, "tech"),
    "AMZN":  TickerSpec(185.00, 0.28, 0.05, "tech"),
    "TSLA":  TickerSpec(250.00, 0.50, 0.03, "auto"),
    "NVDA":  TickerSpec(800.00, 0.40, 0.08, "tech"),
    "META":  TickerSpec(500.00, 0.30, 0.05, "tech"),
    "JPM":   TickerSpec(195.00, 0.18, 0.04, "finance"),
    "V":     TickerSpec(280.00, 0.17, 0.04, "finance"),
    "NFLX":  TickerSpec(600.00, 0.35, 0.05, "tech"),
    # ...the other ~42 from the table below
}

SECTOR_CORR: dict[str, float] = {
    "tech": 0.60, "finance": 0.50, "energy": 0.70,
    "healthcare": 0.45, "industrial": 0.45, "consumer": 0.40,
}
CROSS_SECTOR_CORR = 0.3


def is_known_ticker(ticker: str) -> bool:
    return ticker in TICKER_UNIVERSE


# Back-compat views (existing code and tests import these names)
SEED_PRICES = {t: s.seed_price for t, s in TICKER_UNIVERSE.items()}
TICKER_PARAMS = {t: {"sigma": s.sigma, "mu": s.mu} for t, s in TICKER_UNIVERSE.items()}
```

`DEFAULT_PARAMS` and the "random price for an unknown ticker" path are **removed**. Unknown tickers are rejected instead.

### Full universe (52 tickers)

Seed prices are round numbers near recent real levels. They only need to look plausible. They are not market data.

| Sector | Ticker | Seed $ | σ | μ |
|---|---|---|---|---|
| tech | AAPL | 190 | 0.22 | 0.05 |
| tech | MSFT | 420 | 0.20 | 0.05 |
| tech | GOOGL | 175 | 0.25 | 0.05 |
| tech | AMZN | 185 | 0.28 | 0.05 |
| tech | META | 500 | 0.30 | 0.05 |
| tech | NFLX | 600 | 0.35 | 0.05 |
| tech | NVDA | 800 | 0.40 | 0.08 |
| tech | AMD | 160 | 0.45 | 0.06 |
| tech | INTC | 25 | 0.40 | 0.02 |
| tech | AVGO | 220 | 0.35 | 0.07 |
| tech | QCOM | 165 | 0.32 | 0.05 |
| tech | ORCL | 175 | 0.28 | 0.06 |
| tech | CRM | 270 | 0.30 | 0.05 |
| tech | ADBE | 450 | 0.30 | 0.04 |
| tech | CSCO | 60 | 0.20 | 0.04 |
| tech | IBM | 230 | 0.22 | 0.04 |
| tech | UBER | 75 | 0.40 | 0.06 |
| tech | SHOP | 100 | 0.50 | 0.06 |
| tech | ABNB | 135 | 0.40 | 0.04 |
| finance | JPM | 195 | 0.18 | 0.04 |
| finance | BAC | 42 | 0.25 | 0.04 |
| finance | GS | 560 | 0.25 | 0.05 |
| finance | MS | 120 | 0.25 | 0.05 |
| finance | WFC | 72 | 0.25 | 0.04 |
| finance | C | 70 | 0.28 | 0.04 |
| finance | V | 280 | 0.17 | 0.04 |
| finance | MA | 520 | 0.18 | 0.05 |
| finance | PYPL | 70 | 0.35 | 0.03 |
| finance | AXP | 290 | 0.24 | 0.05 |
| consumer | WMT | 90 | 0.16 | 0.05 |
| consumer | KO | 68 | 0.14 | 0.03 |
| consumer | PEP | 155 | 0.15 | 0.03 |
| consumer | PG | 165 | 0.15 | 0.03 |
| consumer | COST | 900 | 0.20 | 0.06 |
| consumer | MCD | 295 | 0.17 | 0.04 |
| consumer | NKE | 75 | 0.30 | 0.02 |
| consumer | SBUX | 95 | 0.28 | 0.03 |
| consumer | HD | 390 | 0.22 | 0.04 |
| consumer | DIS | 110 | 0.27 | 0.03 |
| healthcare | JNJ | 155 | 0.15 | 0.03 |
| healthcare | PFE | 26 | 0.22 | 0.01 |
| healthcare | UNH | 520 | 0.25 | 0.04 |
| healthcare | MRK | 100 | 0.20 | 0.03 |
| healthcare | LLY | 800 | 0.30 | 0.08 |
| healthcare | ABBV | 185 | 0.22 | 0.04 |
| energy | XOM | 115 | 0.25 | 0.03 |
| energy | CVX | 155 | 0.25 | 0.03 |
| energy | COP | 105 | 0.30 | 0.03 |
| industrial | BA | 175 | 0.35 | 0.02 |
| industrial | CAT | 360 | 0.28 | 0.05 |
| industrial | GE | 190 | 0.30 | 0.06 |
| auto | TSLA | 250 | 0.50 | 0.03 |

Every ticker PLAN.md §6 names explicitly is included: PYPL, AMD, INTC, ORCL, CRM, ADBE, DIS, KO, PEP, WMT, JNJ, PFE, XOM, CVX, BAC, GS, MA, UBER and SHOP.

---

## 5. Random events ("news")

On every tick, each ticker independently has probability `event_probability` (default `0.001`) of a shock:

```
S ← S · (1 ± U(0.02, 0.05))      sign chosen 50/50
```

- With 10 tracked tickers at 2 ticks/s, that is 0.02 events/s, about **one every 50 s** somewhere on the board. With 20 tickers it is about one every 25 s. That frequency is lively without being chaotic.
- Shocks are **not** correlated. A single-name surprise is what makes them stand out.
- A −5% shock times a positive price stays positive, so the positivity guarantee holds.
- Shocks are logged at DEBUG (`"Random event on NVDA: 3.2% up"`).

---

## 6. Code structure (`simulator.py`)

Two classes with a clean split: **pure math** (sync, no asyncio, no cache) and an **async adapter** (implements `MarketDataSource`).

### 6.1 `GBMSimulator`: pure and deterministic when seeded

```python
class GBMSimulator:
    TRADING_SECONDS_PER_YEAR = 252 * 6.5 * 3600          # 5,896,800
    DEFAULT_DT = 0.5 / TRADING_SECONDS_PER_YEAR          # ≈ 8.48e-8

    def __init__(
        self,
        tickers: Iterable[str],
        dt: float = DEFAULT_DT,
        event_probability: float = 0.001,
        rng: np.random.Generator | None = None,          # inject for deterministic tests
    ) -> None:
        self._rng = rng or np.random.default_rng()
        self._tickers: list[str] = []                    # order == Cholesky row order
        self._prices: dict[str, float] = {}              # full precision, tracked tickers
        self._baselines: dict[str, float] = {}           # open_price per ticker (seed)
        self._parked: dict[str, float] = {}              # last price of removed tickers
        self._cholesky: np.ndarray | None = None
        for t in tickers:
            if is_known_ticker(t):
                self._add_internal(t)                    # unknown → caller filtered/logged
        self._rebuild_cholesky()

    # Public API
    def step(self) -> dict[str, float]: ...              # advance one tick → {ticker: price (rounded 2dp)}
    def add_ticker(self, ticker: str) -> None: ...       # raises UnknownTickerError if unknown; no-op if tracked
    def remove_ticker(self, ticker: str) -> None: ...    # parks last price; no-op if untracked
    def get_price(self, ticker: str) -> float | None: ...
    def get_open_price(self, ticker: str) -> float | None: ...
    def get_tickers(self) -> list[str]: ...
```

`step()`, the hot path, keeps the existing algorithm but uses the injected generator for every random draw:

```python
def step(self) -> dict[str, float]:
    n = len(self._tickers)
    if n == 0:
        return {}
    z = self._rng.standard_normal(n)
    if self._cholesky is not None:
        z = self._cholesky @ z
    shocks = self._rng.random(n) < self._event_prob          # which tickers get news
    out: dict[str, float] = {}
    for i, t in enumerate(self._tickers):
        spec = TICKER_UNIVERSE[t]
        drift = (spec.mu - 0.5 * spec.sigma ** 2) * self._dt
        diffusion = spec.sigma * math.sqrt(self._dt) * z[i]
        price = self._prices[t] * math.exp(drift + diffusion)
        if shocks[i]:
            magnitude = self._rng.uniform(0.02, 0.05)
            price *= 1 + magnitude * (1 if self._rng.random() < 0.5 else -1)
        self._prices[t] = price
        out[t] = round(price, 2)
    return out
```

Today's code mixes `np.random` (global state) and the `random` module, which makes seeding awkward. One `np.random.Generator` fixes that: `GBMSimulator(["AAPL"], rng=np.random.default_rng(42))` reproduces exactly.

**Adding and removing (resume semantics):**

```python
def _add_internal(self, t: str) -> None:
    if t in self._prices:
        return
    self._tickers.append(t)
    self._prices[t] = self._parked.pop(t, TICKER_UNIVERSE[t].seed_price)
    self._baselines.setdefault(t, TICKER_UNIVERSE[t].seed_price)   # baseline never resets

def remove_ticker(self, t: str) -> None:
    if t not in self._prices:
        return
    self._tickers.remove(t)
    self._parked[t] = self._prices.pop(t)
    self._rebuild_cholesky()
```

So a user who removes NVDA at $812 and adds it back a minute later sees $812 (not $800), and its "daily change" is still measured from the $800 seed. A parked ticker does not move while it is untracked. That is unnoticeable, and much better than a jump.

**`_pairwise_correlation(t1, t2)`:**

```python
s1, s2 = TICKER_UNIVERSE[t1].sector, TICKER_UNIVERSE[t2].sector
if s1 == s2 and s1 in SECTOR_CORR:
    return SECTOR_CORR[s1]
return CROSS_SECTOR_CORR
```

This replaces the hard-coded `tech`/`finance`/`TSLA` branches. TSLA keeps 0.3 with everything because `auto` is not in `SECTOR_CORR`.

### 6.2 `SimulatorDataSource`: the async adapter

```python
class SimulatorDataSource(MarketDataSource):
    name = "simulator"

    def __init__(self, price_cache: PriceCache, update_interval: float = 0.5,
                 event_probability: float = 0.001, rng: np.random.Generator | None = None): ...

    async def start(self, tickers):
        known = [normalize_ticker(t) for t in tickers]
        unknown = [t for t in known if not is_known_ticker(t)]
        if unknown:
            logger.warning("Simulator: skipping unknown tickers %s", unknown)
        self._sim = GBMSimulator([t for t in known if is_known_ticker(t)],
                                 event_probability=self._event_prob, rng=self._rng)
        for t in self._sim.get_tickers():                 # seed cache: prices available immediately
            self._write(t, self._sim.get_price(t))
        self._task = asyncio.create_task(self._run_loop(), name="simulator-loop")

    async def add_ticker(self, ticker):
        t = normalize_ticker(ticker)
        if not is_known_ticker(t):
            raise UnknownTickerError(t)
        self._sim.add_ticker(t)
        self._write(t, self._sim.get_price(t))            # post-condition: price in cache

    async def remove_ticker(self, ticker):
        t = normalize_ticker(ticker)
        self._sim.remove_ticker(t)
        self._cache.remove(t)

    async def is_known_ticker(self, ticker):
        return is_known_ticker(normalize_ticker(ticker))

    def _write(self, t: str, price: float) -> None:
        self._cache.update(t, round(price, 2), open_price=self._sim.get_open_price(t))

    async def _run_loop(self):
        while True:
            try:
                for t, price in self._sim.step().items():
                    self._cache.update(t, price)          # open_price is sticky in the cache
            except Exception:
                logger.exception("Simulator step failed")  # never let the loop die
            await asyncio.sleep(self._interval)
```

Notes:

- **Single-threaded by construction.** Everything runs on the event loop, and `add_ticker`/`remove_ticker` cannot interleave with `step()` because neither awaits in between. No locks are needed in `GBMSimulator`. `PriceCache` keeps its lock for the thread-pool reads used by Massive.
- **`open_price` is written once** per (re)add. The loop's plain `update(t, price)` inherits it, because the cache baseline is sticky (MARKET_INTERFACE.md §3.4).
- `stop()` is unchanged: cancel the task and await it, idempotently.
- Tick drift: `sleep(0.5)` after a ~50 µs step gives ~2.0 ticks/s, which is fine. No fixed-rate scheduler is needed.

---

## 7. File structure summary

```
backend/app/market/
├── seed_prices.py   TickerSpec, TICKER_UNIVERSE (52), SECTOR_CORR, CROSS_SECTOR_CORR,
│                    is_known_ticker(), back-compat SEED_PRICES / TICKER_PARAMS
├── simulator.py     GBMSimulator (pure math) + SimulatorDataSource (async adapter)
└── ...              (cache, interface, errors, tickers — see MARKET_INTERFACE.md)

backend/tests/market/
├── test_seed_prices.py       universe size ≥ 50; every spec has σ>0, seed>0, sector valid;
│                             correlation invariant 0 ≤ cross ≤ min(intra) < 1
├── test_simulator.py         GBM math, correlation, events, determinism, resume semantics
└── test_simulator_source.py  interface contract, cache post-conditions, unknown rejection
```

---

## 8. Test plan

| Test | How |
|---|---|
| Positivity | 10,000 steps with `event_probability=0.5` → all prices > 0 |
| Determinism | two simulators with `default_rng(42)` → identical `step()` sequences |
| GBM statistics | σ=0.2, `dt=1/252`, 20k steps of one ticker → std of log-returns ≈ `σ·√dt` within 5% |
| Correlation | 2 tech tickers, 20k steps, events off → sample corr of log-returns ≈ 0.6 ± 0.05; tech vs energy ≈ 0.3 ± 0.05 |
| Cholesky always valid | build the matrix for the full universe and random subsets → `cholesky` succeeds |
| Events | `event_probability=1.0` → every tick moves 2–5% (± tiny GBM part) |
| Unknown rejected | `add_ticker("XYZQ")` raises `UnknownTickerError("Unknown ticker: XYZQ")`; nothing tracked or cached |
| Immediate price | after `await add_ticker("PYPL")`: `cache.get("PYPL").price` is 70.00 and `open_price` is 70.00 |
| Resume | add → step ×100 → remove → add: price equals the pre-remove price; `open_price` equals the seed |
| start skips unknown | `start(["AAPL", "XYZQ"])` → tracks only AAPL and logs a warning |
| Round only at the edge | internal price keeps sub-cent precision after one step; cache value has 2 dp |

---

## 9. Possible extensions (not required)

- **`SIMULATOR_SEED` env var** for fully reproducible E2E demos.
- **Mean reversion toward the seed** (an Ornstein–Uhlenbeck term on log-price), if long-running containers drift too far.
- **Intraday volatility smile**: higher σ for the first and last 30 minutes of a simulated session.
- **Market-wide events**: a rare correlated shock across all tickers ("Fed surprise").
