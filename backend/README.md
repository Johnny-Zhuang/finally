# FinAlly Backend

FastAPI backend for the FinAlly AI Trading Workstation: REST API, SSE price stream, AI chat, SQLite storage and the
static frontend, all on one port.

## Structure

- `app/main.py` - Application: startup/shutdown, route registration, error handling, snapshot task
- `app/api.py` - Portfolio, watchlist and health endpoints
- `app/services.py` - `TradingService`: trade rules, valuation, watchlist, tracked tickers
- `app/market/` - Market data: simulator, Massive client, price cache, SSE stream
- `app/llm/` - AI chat endpoint and action execution
- `db/` - SQLite schema, seed data and `Database` class
- `tests/` - Mirrors the above

## Run

```bash
uv sync --extra dev
DB_PATH=/tmp/finally-dev.db uv run uvicorn app.main:app --port 8001 --timeout-graceful-shutdown 2
```

Keep `--timeout-graceful-shutdown`: without it an open price stream blocks shutdown forever.

## Environment Variables

Read from the environment, then from `.env` in the project root.

| Variable | Default | Meaning |
|---|---|---|
| `OPENROUTER_API_KEY` | - | Needed for AI chat only |
| `MASSIVE_API_KEY` | - | Real market data; the simulator is used if empty |
| `LLM_MOCK` | `false` | `true` = deterministic chat replies |
| `DB_PATH` | `<project root>/db/finally.db` | SQLite file |
| `STATIC_DIR` | `<backend>/static` | Next.js export, served at `/` if the directory exists |

## Test and Lint

```bash
uv run --extra dev pytest
uv run --extra dev pytest --cov
uv run --extra dev ruff check app db tests
```
