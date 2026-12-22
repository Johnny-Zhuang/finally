# Backend — Developer Guide

## Project Setup

```bash
cd backend
uv sync --extra dev   # Install all dependencies including test/lint tools
```

Run it with `DB_PATH=/tmp/finally-dev.db uv run uvicorn app.main:app --port 8001 --timeout-graceful-shutdown 2`
(without the timeout an open SSE stream blocks shutdown).

## Application

- `app/main.py` — `create_app()` and `app`. The **lifespan** loads `.env`, builds `Database`, `PriceCache`, data source and
  `TradingService`, and registers all routes, so importing the module has no side effects. The static mount comes last.
- `app/services.py` — `TradingService` holds every trade, valuation and watchlist rule; manual and AI actions both use it.
  Mutations share one `asyncio.Lock`. It keeps tracked tickers equal to watchlist ∪ positions.
- `app/api.py` — thin REST handlers. Raise `AppError(message, status_code)`; `main.py` turns it into `{"error": ...}`.
- `app/llm/` — `create_chat_router(db, trading)`. `db/` — `Database`, storage only.
- Tests that start the app must use the `environment` fixture pattern in `tests/test_api.py` (temp `DB_PATH`, no `.env`).

## Market Data API

The market data subsystem lives in `app/market/`. Use these imports:

```python
from app.market import PriceCache, PriceUpdate, MarketDataSource, create_market_data_source
```

### Core Types

- **`PriceUpdate`** — Immutable dataclass: `ticker`, `price`, `previous_price`, `timestamp`, `open_price` (daily baseline), plus properties `change`, `change_percent`, `day_change`, `day_change_percent`, `direction` ("up"/"down"/"flat"), and `to_dict()` for JSON serialization.

- **`PriceCache`** — Thread-safe in-memory store. Key methods:
  - `update(ticker, price, timestamp=None, open_price=None) -> PriceUpdate` (open_price sticky once set)
  - `get(ticker) -> PriceUpdate | None`
  - `get_price(ticker) -> float | None`
  - `get_all() -> dict[str, PriceUpdate]`
  - `remove(ticker)`
  - `version` property — monotonic counter, increments on every update (for SSE change detection)

- **`MarketDataSource`** — Abstract interface implemented by `SimulatorDataSource` and `MassiveDataSource`. Lifecycle: `start(tickers)` -> `add_ticker()` / `remove_ticker()` -> `stop()`.

- **`create_market_data_source(cache)`** — Factory. Returns `MassiveDataSource` if `MASSIVE_API_KEY` is set, otherwise `SimulatorDataSource`.

### SSE Streaming

```python
from app.market import create_stream_router

router = create_stream_router(price_cache)  # Returns FastAPI APIRouter
# Endpoint: GET /api/stream/prices (text/event-stream)
```

### Seed Data

Default tickers: AAPL, GOOGL, MSFT, AMZN, TSLA, NVDA, META, JPM, V, NFLX. Seed prices and per-ticker volatility/drift params are in `app/market/seed_prices.py`.

## Running Tests

```bash
uv run --extra dev pytest -v              # All tests
uv run --extra dev pytest --cov           # With coverage
uv run --extra dev ruff check app db tests # Lint
```

## Demo

```bash
uv run market_data_demo.py   # Live terminal dashboard with simulated prices
```

- `add_ticker()` raises `UnknownTickerError` ("Unknown ticker: X") for invalid tickers and guarantees a cached price on return; `await is_known_ticker(t)` checks validity (simulator: ~50-ticker seed universe; Massive: single-ticker snapshot fetch).
