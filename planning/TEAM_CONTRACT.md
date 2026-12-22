# Team Contract

How the build team splits `PLAN.md`. PLAN.md is the spec and wins on product behaviour; this file fixes
ownership and the internal interfaces PLAN.md leaves open. To change an interface here, message the affected
teammates and update this file.

## Ownership

| Teammate | Owns (only edits these) |
|---|---|
| `database-engineer` | `backend/db/`, `backend/tests/db/` |
| `backend-engineer` | `backend/app/` except `app/llm/`; `backend/tests/` except `tests/db`, `tests/llm`; `backend/pyproject.toml`, `uv.lock`, `backend/README.md`, `backend/CLAUDE.md` |
| `llm-engineer` | `backend/app/llm/`, `backend/tests/llm/` |
| `frontend-engineer` | `frontend/` |
| `devops-engineer` | `Dockerfile`, `.dockerignore`, `docker-compose.yml`, `scripts/`, `.env.example`, `.gitignore`, root `README.md` |
| `integration-tester` | `test/` |

Found a bug in someone else's area? Message the owner with a reproduction; do not fix it yourself.

## Working rules

- Everyone shares one working tree. Do not commit, stash, switch branches, or run `git checkout`/`restore`/`clean`.
- Never print, copy or commit the contents of `.env`.
- Stop only processes and containers you started. Never remove the `finally-data` volume.
- Host ports: container 8000 (devops), backend dev 8001, LLM dev 8002, Next dev 3000. E2E publishes no host port.
- Local runs must use a throwaway database: set `DB_PATH` to a temp file.
- Keep it simple: no speculative features, abstractions or defensive code beyond the plan.
- Dependencies already added: `litellm`, `pydantic`, `python-dotenv`, dev `httpx`. Ask `backend-engineer` for others.

## Paths and environment

The container mirrors the repo: `/app/backend` (working directory, backend code), `/app/db` (volume).

| Variable | Default | Meaning |
|---|---|---|
| `DB_PATH` | `<project root>/db/finally.db` | SQLite file; parent directory is created if missing |
| `STATIC_DIR` | `<backend>/static` | Next.js export; mounted at `/` only if the directory exists |

App entry point: `app.main:app` (module-level) plus a `create_app()` factory for tests. `.env` in the project root is
loaded with python-dotenv without overriding variables already set.

## Database: package `db` (`backend/db/`)

Synchronous stdlib `sqlite3`, one connection guarded by a lock (`check_same_thread=False`). Rows are returned as
plain dicts. Everything is for user `"default"`. This layer does storage only: no price lookups, no trade rules.
`backend-engineer` adds `db` to the hatch wheel packages.

```python
from db import Database, DEFAULT_TICKERS

db = Database(path)          # opens the connection, creates the parent directory
db.initialize()              # idempotent: creates missing tables, seeds only if there is no user profile
db.close()

db.get_cash() -> float
db.get_watchlist() -> list[dict]                 # {ticker, added_at}, in insertion order
db.add_to_watchlist(ticker) -> dict | None       # {ticker, added_at}; None if already present
db.remove_from_watchlist(ticker) -> bool         # False if not present
db.get_positions() -> list[dict]                 # {ticker, quantity, avg_cost, updated_at}, by ticker
db.get_position(ticker) -> dict | None
db.apply_trade(ticker, side, quantity, price, new_cash, new_quantity, new_avg_cost) -> dict
    # ONE transaction: set cash, upsert the position (delete it if new_quantity == 0), append the trade.
    # Returns {id, ticker, side, quantity, price, executed_at}
db.get_trades() -> list[dict]                    # same shape, newest first
db.add_snapshot(total_value) -> None
db.get_snapshots(hours=24) -> list[dict]         # {total_value, recorded_at}, oldest first
db.add_chat_message(role, content, actions: dict | None = None) -> None
db.get_chat_messages(limit=20) -> list[dict]     # the LAST `limit`, oldest first; {role, content, actions, created_at}
db.reset() -> None                               # ONE transaction, back to the seeded state, no snapshots
```

A seeded, then deliberately emptied watchlist must stay empty after a restart. Timestamps are UTC ISO 8601 ending in `Z`, with
microseconds so ordering is stable. `actions` is a dict going in and out, JSON in the table.

## Services: `backend/app/services.py` (backend-engineer)

```python
class AppError(Exception):           # .message, .status_code (400 default, 404)

class TradingService:
    def __init__(self, db, cache, source)
    async def execute_trade(ticker, side, quantity) -> dict   # {"trade": {...}, "cash_balance": float}
    def get_portfolio() -> dict                               # PLAN §8 shape
    def get_watchlist() -> list[dict]                         # PLAN §8 entries
    async def add_to_watchlist(ticker) -> dict                # entry; AppError if unknown or duplicate
    async def remove_from_watchlist(ticker) -> None           # AppError 404 if absent
    def record_snapshot() -> None
    async def reset() -> dict                                 # portfolio
```

- All rules and error texts are in PLAN §6-§8. Tickers are stripped and upper-cased here.
- Mutations are serialised with one `asyncio.Lock`, so concurrent trades cannot double-spend.
- A ticker tracked only to price a trade is untracked again if that trade is rejected.
- The error shape `{"error": "..."}` also covers FastAPI validation errors (return 400, not 422) and unknown `/api/*` paths.
- Non-finite quantities (NaN, infinity) are rejected.

## LLM: `backend/app/llm/` (llm-engineer)

```python
from app.llm import create_chat_router
app.include_router(create_chat_router(db, trading))   # serves POST /api/chat
```

- `llm-engineer` uses only the `Database` and `TradingService` methods above; `backend-engineer` does the wiring in `main.py`.
- For an AI trade on a known ticker that is not on the watchlist, call `trading.add_to_watchlist` first, then trade.
  That automatic add is not listed in `watchlist_changes`.
- The LLM call must not block the event loop, and needs a timeout.
- The request is `{"message": str}`; an empty or blank message is malformed (400).

## Frontend: `data-testid` contract

Used by `integration-tester`; `{T}` is an upper-case ticker.

| Area | Test ids |
|---|---|
| Header | `total-value`, `cash-balance`, `connection-status` (with `data-status="connected\|reconnecting\|disconnected"`), `reset-button`, `reset-confirm`, `reset-cancel` |
| Watchlist | `watchlist`, `watchlist-row-{T}`, `watchlist-price-{T}`, `watchlist-change-{T}`, `watchlist-sparkline-{T}`, `watchlist-remove-{T}`, `watchlist-add-input`, `watchlist-add-button`, `watchlist-error` |
| Main chart | `main-chart`, `main-chart-ticker` |
| Trade bar | `trade-ticker`, `trade-quantity`, `trade-buy`, `trade-sell`, `trade-error` |
| Portfolio | `heatmap`, `heatmap-cell-{T}` (with `data-pnl="profit\|loss\|flat"`), `pnl-chart` (with `data-points="<count>"`), `positions-table`, `position-row-{T}`, `position-quantity-{T}`, `trade-history`, `trade-row` |
| Chat | `chat-panel`, `chat-toggle`, `chat-input`, `chat-send`, `chat-loading`, `chat-message-user`, `chat-message-assistant`, `chat-action` (with `data-status="executed\|failed"`) |

Reset uses an in-page dialog, not `window.confirm`. The build is a static export in `frontend/out/`.

## Definition of done

1. Your unit tests and linter pass, and you ran them after your last change.
2. You exercised the real thing where possible (server started, page loaded, image built), not only mocks.
3. Your final report says what you built, what you verified and how, and anything not verified or left open.
