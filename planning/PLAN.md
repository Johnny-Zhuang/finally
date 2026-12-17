# FinAlly — AI Trading Workstation

## Project Specification

## 1. Vision

FinAlly (Finance Ally) is a visually stunning AI-powered trading workstation that streams live market data, lets users trade a simulated portfolio, and integrates an LLM chat assistant that can analyze positions and execute trades on the user's behalf. It looks and feels like a modern Bloomberg terminal with an AI copilot.

This is the capstone project for an agentic AI coding course. It is built entirely by Coding Agents demonstrating how orchestrated AI agents can produce a production-quality full-stack application. Agents interact through files in `planning/`.

## 2. User Experience

### First Launch

The user runs a single Docker command (or a provided start script). A browser opens to `http://localhost:8000`. No login, no signup. They immediately see:

- A watchlist of 10 default tickers with live-updating prices in a grid
- $10,000 in virtual cash
- A dark, data-rich trading terminal aesthetic
- An AI chat panel ready to assist

### What the User Can Do

- **Watch prices stream** — prices flash green (uptick) or red (downtick) with subtle CSS animations that fade
- **View sparkline mini-charts** — price action beside each ticker in the watchlist, accumulated on the frontend from the SSE stream since page load (sparklines fill in progressively)
- **Click a ticker** to see a larger detailed chart in the main chart area
- **Buy and sell shares** — market orders only, instant fill at current price, no fees, no confirmation dialog. Fractional quantities are allowed.
- **Monitor their portfolio** — a heatmap (treemap) showing positions sized by weight and colored by P&L, plus a P&L chart tracking total portfolio value over the last 24 hours
- **View a positions table** — ticker, quantity, average cost, current price, unrealized P&L, % change
- **View trade history** — a list of executed trades, newest first
- **Chat with the AI assistant** — ask about their portfolio, get analysis, and have the AI execute trades and manage the watchlist through natural language. The chat panel starts empty on each page load.
- **Manage the watchlist** — add/remove tickers manually or via the AI chat
- **Reset the portfolio** — return to a completely fresh state ($10k cash, default watchlist, no positions, trades or chat history)

### Visual Design

- **Dark theme**: backgrounds around `#0d1117` or `#1a1a2e`, muted gray borders, no pure black
- **Price flash animations**: brief green/red background highlight on price change, fading over ~500ms via CSS transitions
- **Connection status indicator**: a small colored dot (green = connected, yellow = reconnecting, red = disconnected) visible in the header
- **Professional, data-dense layout**: inspired by Bloomberg/trading terminals — every pixel earns its place
- **Responsive but desktop-first**: optimized for wide screens, functional on tablet

### Color Scheme
- Accent Yellow: `#ecad0a`
- Blue Primary: `#209dd7`
- Purple Secondary: `#753991` (submit buttons)

## 3. Architecture Overview

### Single Container, Single Port

```
┌─────────────────────────────────────────────────┐
│  Docker Container (port 8000)                   │
│                                                 │
│  FastAPI (Python/uv)                            │
│  ├── /api/*          REST endpoints             │
│  ├── /api/stream/*   SSE streaming              │
│  └── /*              Static file serving        │
│                      (Next.js export)           │
│                                                 │
│  SQLite database (volume-mounted)               │
│  Background tasks:                              │
│  ├── Market data (simulator or Massive poller)  │
│  └── Portfolio snapshot recorder (every 30s)    │
└─────────────────────────────────────────────────┘
```

- **Frontend**: Next.js with TypeScript, built as a static export (`output: 'export'`), served by FastAPI as static files
- **Backend**: FastAPI (Python), managed as a `uv` project
- **Database**: SQLite, single file at `db/finally.db`, volume-mounted for persistence
- **Real-time data**: Server-Sent Events (SSE) — simpler than WebSockets, one-way server→client push, works everywhere
- **AI integration**: LiteLLM → OpenRouter (Cerebras for fast inference), with structured outputs for trade execution
- **Market data**: Environment-variable driven — simulator by default, real data via Massive API if key provided

### Why These Choices

| Decision | Rationale |
|---|---|
| SSE over WebSockets | One-way push is all we need; simpler, no bidirectional complexity, universal browser support |
| Static Next.js export | Single origin, no CORS issues, one port, one container, simple deployment |
| SQLite over Postgres | No auth = no multi-user = no need for a database server; self-contained, zero config |
| Single Docker container | Students run one command; no docker-compose for production, no service orchestration |
| uv for Python | Fast, modern Python project management; reproducible lockfile; what students should learn |
| Market orders only | Eliminates order book, limit order logic, partial fills — dramatically simpler portfolio math |

---

## 4. Directory Structure

```
finally/
├── frontend/                 # Next.js TypeScript project (static export)
├── backend/                  # FastAPI uv project (Python)
│   └── db/                   # Schema definitions, seed data, migration logic
├── planning/                 # Project-wide documentation for agents
│   ├── PLAN.md               # This document
│   └── ...                   # Additional agent reference docs
├── scripts/
│   ├── start_mac.sh          # Launch Docker container (macOS/Linux)
│   ├── stop_mac.sh           # Stop Docker container (macOS/Linux)
│   ├── start_windows.ps1     # Launch Docker container (Windows PowerShell)
│   └── stop_windows.ps1      # Stop Docker container (Windows PowerShell)
├── test/                     # Playwright E2E tests + docker-compose.test.yml
├── db/                       # Volume mount target (SQLite file lives here at runtime)
│   └── .gitkeep              # Directory exists in repo; finally.db is gitignored
├── Dockerfile                # Multi-stage build (Node → Python)
├── docker-compose.yml        # Optional convenience wrapper
├── .env                      # Environment variables (gitignored, .env.example committed)
└── .gitignore
```

### Key Boundaries

- **`frontend/`** is a self-contained Next.js project. It knows nothing about Python. It talks to the backend via `/api/*` endpoints and `/api/stream/*` SSE endpoints. Internal structure is up to the Frontend Engineer agent.
- **`backend/`** is a self-contained uv project with its own `pyproject.toml`. It owns all server logic including database initialization, schema, seed data, API routes, SSE streaming, market data, and LLM integration. Internal structure is up to the Backend/Market Data agents.
- **`backend/db/`** contains schema SQL definitions and seed logic. The backend initializes the database at startup — creating tables and seeding default data if the SQLite file doesn't exist or is empty.
- **`db/`** at the top level is the runtime volume mount point. The SQLite file (`db/finally.db`) is created here by the backend and persists across container restarts via Docker volume.
- **`planning/`** contains project-wide documentation, including this plan. All agents reference files here as the shared contract.
- **`test/`** contains Playwright E2E tests and supporting infrastructure (e.g., `docker-compose.test.yml`). Unit tests live within `frontend/` and `backend/` respectively, following each framework's conventions.
- **`scripts/`** contains start/stop scripts that wrap Docker commands.

---

## 5. Environment Variables

```bash
# Required for chat: OpenRouter API key for LLM chat functionality.
# The app starts and works without it; only chat degrades to a friendly error message.
OPENROUTER_API_KEY=your-openrouter-api-key-here

# Optional: Massive (Polygon.io) API key for real market data
# If not set, the built-in market simulator is used (recommended for most users)
MASSIVE_API_KEY=

# Optional: Set to "true" for deterministic mock LLM responses (testing)
LLM_MOCK=false
```

### Behavior

- If `MASSIVE_API_KEY` is set and non-empty → backend uses Massive REST API for market data
- If `MASSIVE_API_KEY` is absent or empty → backend uses the built-in market simulator
- If `LLM_MOCK=true` → backend returns deterministic mock LLM responses (for E2E tests)
- If `OPENROUTER_API_KEY` is missing and `LLM_MOCK` is not `true` → `/api/chat` returns a friendly assistant message explaining that chat is not configured (HTTP 200)
- The backend reads `.env` from the project root (mounted into the container or read via docker `--env-file`)

---

## 6. Market Data

The market data component is already built (see `planning/MARKET_DATA_SUMMARY.md` and `backend/app/market/`). This section is the contract; the changes it still needs are listed at the end.

### Two Implementations, One Interface

Both the simulator and the Massive client implement the same abstract interface. The backend selects which to use based on the environment variable. All downstream code (SSE streaming, price cache, frontend) is agnostic to the source.

### Simulator (Default)

- Generates prices using geometric Brownian motion (GBM) with configurable drift and volatility per ticker
- Updates at ~500ms intervals
- Correlated moves across tickers (e.g., tech stocks move together)
- Occasional random "events" — sudden 2-5% moves on a ticker for drama
- Starts from realistic seed prices (e.g., AAPL ~$190, GOOGL ~$175, etc.)
- Runs as an in-process background task — no external dependencies

### Massive API (Optional)

- REST API polling (not WebSocket) — simpler, works on all tiers
- Polls for all tracked tickers on a configurable interval
- Free tier (5 calls/min): poll every 15 seconds
- Paid tiers: poll every 2-15 seconds depending on tier
- Parses REST response into the same format as the simulator

### Tracked Tickers

The set of tickers the market data source tracks is **watchlist ∪ tickers with an open position**. This keeps held positions priced even when they are not on the watchlist.

- Adding to the watchlist → ticker is added to the data source (if not already tracked)
- Removing from the watchlist → ticker is removed from the data source **only if** there is no open position in it
- Selling out a position entirely → ticker is removed from the data source **only if** it is not on the watchlist
- At startup the backend starts the data source with the union of the stored watchlist and positions

### Ticker Validation (Known Tickers)

Unknown tickers are rejected everywhere (manual watchlist add, manual trade, AI actions).

- **Simulator mode**: the known universe is the set of tickers in `SEED_PRICES` (`backend/app/market/seed_prices.py`), expanded to ~50 well-known large caps (e.g. the 10 defaults plus PYPL, AMD, INTC, ORCL, CRM, ADBE, DIS, KO, PEP, WMT, JNJ, PFE, XOM, CVX, BAC, GS, MA, UBER, SHOP, etc.), each with a seed price, GBM params and a correlation group.
- **Massive mode**: when a ticker is added, the data source does an immediate single-ticker snapshot fetch. If it returns no valid price, the ticker is rejected.
- Validation error: HTTP 400 `{"error": "Unknown ticker: XYZQ"}`

### Immediate Price on Add

When a ticker is added, it must have a price in the cache before the add call returns, so it can be traded right away:
- Simulator: already the case (`SimulatorDataSource.add_ticker` seeds the cache)
- Massive: the validation fetch above writes the result into the cache (no waiting for the next poll cycle)

### Daily Change Baseline

Each ticker has an `open_price` baseline, used for "daily change %":
- Simulator: the ticker's seed price (the price when it was first added to the simulator)
- Massive: the previous day's close from the snapshot (`prev_day` close — verify the exact field name against the `massive` client)

### Shared Price Cache

- A single background task (simulator or Massive poller) writes to an in-memory price cache
- The cache holds the latest price, previous price, open price (baseline) and timestamp for each ticker
- SSE streams read from this cache and push updates to connected clients
- This architecture supports future multi-user scenarios without changes to the data layer

### SSE Streaming

- Endpoint: `GET /api/stream/prices`
- Long-lived SSE connection; client uses native `EventSource` API
- The first message is `retry: 1000` (browser reconnects after 1s if the connection drops)
- Every ~500ms the server checks the cache version; if anything changed it sends **one event containing all tracked tickers** (a batch, not one event per ticker)
- Tickers on the stream may include held positions that are not on the watchlist; the frontend's watchlist panel shows only tickers returned by `/api/watchlist`

Event payload (`data:` line, JSON object keyed by ticker; each value is `PriceUpdate.to_dict()`):

```json
{
  "AAPL": {
    "ticker": "AAPL",
    "price": 191.23,
    "previous_price": 191.10,
    "open_price": 190.00,
    "timestamp": 1765280000.123,
    "change": 0.13,
    "change_percent": 0.068,
    "day_change": 1.23,
    "day_change_percent": 0.6474,
    "direction": "up"
  },
  "GOOGL": { "...": "..." }
}
```

- `change` / `change_percent` / `direction`: relative to the previous tick (used for flash animation)
- `day_change` / `day_change_percent`: relative to `open_price` (shown as "daily change %")
- `timestamp`: Unix seconds (float)

### Required Changes to the Completed Market Data Component

The Backend/Market Data agent must make these changes to `backend/app/market/` (with tests):

1. **Expand `SEED_PRICES` / `TICKER_PARAMS` / `CORRELATION_GROUPS`** to ~50 large caps, and expose a way to check known tickers (e.g. `is_known_ticker(ticker)` on the data source; simulator checks the seed list, Massive does the validation fetch)
2. **Add `open_price`** to `PriceUpdate` and the cache, plus `day_change` and `day_change_percent` properties included in `to_dict()`
3. **Massive `add_ticker`**: immediately fetch a snapshot for the new ticker, reject if invalid, write price and previous close into the cache
4. **Massive polling**: populate `open_price` from the snapshot's previous-day close

---

## 7. Database

### SQLite Initialization at Startup

The backend initializes the database in the FastAPI startup (lifespan) hook. If the file doesn't exist or tables are missing, it creates the schema and seeds default data. This means:

- No separate migration step
- No manual database setup
- Fresh Docker volumes start with a clean, seeded database automatically

After initialization and the market data source has started, the backend records a portfolio snapshot, so the P&L chart is never empty.

### Schema

All tables except `users_profile` include a `user_id` column defaulting to `"default"`. `users_profile.id` **is** the user id (no separate `user_id` column). This is hardcoded for now (single-user) but enables future multi-user support without schema migration.

**users_profile** — User state (cash balance)
- `id` TEXT PRIMARY KEY (default: `"default"`) — this is the user id
- `cash_balance` REAL (default: `10000.0`)
- `created_at` TEXT (ISO timestamp)

**watchlist** — Tickers the user is watching
- `id` TEXT PRIMARY KEY (UUID)
- `user_id` TEXT (default: `"default"`)
- `ticker` TEXT
- `added_at` TEXT (ISO timestamp)
- UNIQUE constraint on `(user_id, ticker)`

**positions** — Current holdings (one row per ticker per user)
- `id` TEXT PRIMARY KEY (UUID)
- `user_id` TEXT (default: `"default"`)
- `ticker` TEXT
- `quantity` REAL (fractional shares supported)
- `avg_cost` REAL
- `updated_at` TEXT (ISO timestamp)
- UNIQUE constraint on `(user_id, ticker)`

**trades** — Trade history (append-only log)
- `id` TEXT PRIMARY KEY (UUID)
- `user_id` TEXT (default: `"default"`)
- `ticker` TEXT
- `side` TEXT (`"buy"` or `"sell"`)
- `quantity` REAL (fractional shares supported)
- `price` REAL
- `executed_at` TEXT (ISO timestamp)

**portfolio_snapshots** — Portfolio value over time (for P&L chart). Recorded at startup, every 30 seconds by a background task, immediately after each trade execution, and after a reset.
- `id` TEXT PRIMARY KEY (UUID)
- `user_id` TEXT (default: `"default"`)
- `total_value` REAL
- `recorded_at` TEXT (ISO timestamp)

**chat_messages** — Conversation history with LLM
- `id` TEXT PRIMARY KEY (UUID)
- `user_id` TEXT (default: `"default"`)
- `role` TEXT (`"user"` or `"assistant"`)
- `content` TEXT
- `actions` TEXT (JSON — the `trades` and `watchlist_changes` results exactly as returned by `/api/chat`, including `status` and `error` per action; null for user messages and for assistant messages with no actions)
- `created_at` TEXT (ISO timestamp)

### Default Seed Data

- One user profile: `id="default"`, `cash_balance=10000.0`
- Ten watchlist entries: AAPL, GOOGL, MSFT, AMZN, TSLA, NVDA, META, JPM, V, NFLX

### Trade Rules

These rules apply identically to manual trades and AI trades:

- `side` must be `"buy"` or `"sell"`; `quantity` must be > 0 (fractional allowed)
- The ticker must be known (see §6) and must have a price in the cache, otherwise reject: `"No price available for XYZ"`
- Fill price = current cached price
- **Buy**: requires `cash_balance >= quantity × price`. Cash decreases. `avg_cost` is recomputed as the weighted average: `(old_qty × old_avg + qty × price) / (old_qty + qty)`
- **Sell**: requires `position.quantity >= quantity` (with a 1e-9 tolerance). Cash increases. `avg_cost` is unchanged.
- If the remaining quantity after a sell is < 1e-9, the position row is **deleted**
- Every executed trade is appended to `trades`, and a portfolio snapshot is recorded
- Trading a ticker that is not tracked (not on the watchlist and not held) is allowed if it is known: it is added to the tracked set (not to the watchlist) before pricing the trade. AI trades additionally auto-add the ticker to the watchlist (see §9).
- **Realized P&L is not tracked** anywhere — out of scope. Only unrealized P&L (current price vs. `avg_cost`) is shown.

---

## 8. API Endpoints

All errors use the shape `{"error": "Human-readable message"}` with HTTP 400 (validation failure) or 404 (not found). Timestamps are ISO 8601 strings unless noted.

### Market Data
| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/stream/prices` | SSE stream of live price updates (format in §6) |

### Portfolio
| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/portfolio` | Current positions, cash balance, total value, unrealized P&L |
| POST | `/api/portfolio/trade` | Execute a trade: `{ticker, quantity, side}` |
| GET | `/api/portfolio/history` | Portfolio value snapshots from the last 24 hours (for P&L chart) |
| GET | `/api/portfolio/trades` | Trade history, newest first |
| POST | `/api/portfolio/reset` | Reset everything to a fresh state |

`GET /api/portfolio`:
```json
{
  "cash_balance": 8095.00,
  "positions_value": 1912.30,
  "total_value": 10007.30,
  "unrealized_pnl": 12.30,
  "positions": [
    {
      "ticker": "AAPL",
      "quantity": 10,
      "avg_cost": 190.00,
      "current_price": 191.23,
      "market_value": 1912.30,
      "unrealized_pnl": 12.30,
      "unrealized_pnl_percent": 0.6474
    }
  ]
}
```
If a position has no cached price (should not happen given §6), `current_price` falls back to `avg_cost`.

`POST /api/portfolio/trade` — request `{"ticker": "AAPL", "quantity": 10, "side": "buy"}`; response (200):
```json
{
  "trade": {"id": "uuid", "ticker": "AAPL", "side": "buy", "quantity": 10, "price": 191.23, "executed_at": "2026-12-09T10:00:00Z"},
  "cash_balance": 8087.70
}
```
Errors (400): `"Insufficient cash"`, `"Insufficient shares"`, `"Quantity must be greater than 0"`, `"Unknown ticker: XYZQ"`, `"No price available for XYZ"`.

`GET /api/portfolio/history`:
```json
{"snapshots": [{"total_value": 10000.00, "recorded_at": "2026-12-09T09:00:00Z"}, "..."]}
```
Oldest first, last 24 hours only.

`GET /api/portfolio/trades`:
```json
{"trades": [{"id": "uuid", "ticker": "AAPL", "side": "buy", "quantity": 10, "price": 191.23, "executed_at": "2026-12-09T10:00:00Z"}]}
```

`POST /api/portfolio/reset` — no body. Resets **everything**: cash to $10,000; deletes all positions, trades, portfolio snapshots and chat messages; restores the watchlist to the 10 defaults; re-syncs the tracked tickers in the market data source; records a fresh snapshot. Response (200): same shape as `GET /api/portfolio`.

### Watchlist
| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/watchlist` | Current watchlist tickers with latest prices |
| POST | `/api/watchlist` | Add a ticker: `{ticker}` |
| DELETE | `/api/watchlist/{ticker}` | Remove a ticker |

`GET /api/watchlist`:
```json
{"tickers": [{"ticker": "AAPL", "price": 191.23, "open_price": 190.00, "day_change_percent": 0.6474, "added_at": "2026-12-09T09:00:00Z"}]}
```
`price`, `open_price` and `day_change_percent` are `null` if no price is cached yet.

`POST /api/watchlist` — request `{"ticker": "PYPL"}` (case-insensitive, normalized to upper case). Response (201): the new entry in the same shape as above. Errors: 400 `"Unknown ticker: XYZQ"`, 400 `"PYPL is already on the watchlist"`.

`DELETE /api/watchlist/{ticker}` — response (200) `{"ticker": "PYPL"}`; 404 if not on the watchlist.

### Chat
| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/chat` | Send a message, receive complete JSON response (message + action results) |

Request `{"message": "Buy 5 shares of NVDA"}`; response (always 200 unless the request itself is malformed):
```json
{
  "message": "Placing an order for 5 NVDA shares — that brings tech to 40% of your portfolio.",
  "trades": [
    {"ticker": "NVDA", "side": "buy", "quantity": 5, "price": 801.20, "status": "executed", "error": null}
  ],
  "watchlist_changes": [
    {"ticker": "PYPL", "action": "add", "status": "failed", "error": "PYPL is already on the watchlist"}
  ]
}
```
`price` is `null` for failed trades.

### System
| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/health` | Health check (for Docker/deployment): `{"status": "ok"}` |

---

## 9. LLM Integration

When writing code to make calls to LLMs, use cerebras-inference skill to use LiteLLM via OpenRouter to the `openrouter/openai/gpt-oss-120b` model with Cerebras as the inference provider. Structured Outputs should be used to interpret the results.

There is an OPENROUTER_API_KEY in the .env file in the project root.

### How It Works

When the user sends a chat message, the backend:

1. Loads the user's current portfolio context (cash, positions with P&L, watchlist with live prices, total portfolio value)
2. Loads the **last 20** messages from the `chat_messages` table (across all sessions — there is no session concept; the frontend UI starts empty on each page load, but the AI still remembers earlier conversations). Assistant messages include their stored action results so the LLM can see earlier failures.
3. Constructs a prompt with a system message, portfolio context, conversation history, and the user's new message
4. Calls the LLM via LiteLLM → OpenRouter, requesting structured output, using the cerebras-inference skill
5. Parses the complete structured JSON response
6. Auto-executes actions in this order: **watchlist changes first, then trades**. Each action is validated independently; one failure does not stop the others.
7. Stores the user message and the assistant message (with action results in `actions`) in `chat_messages`
8. Returns the response to the frontend (shape in §8) — no token-by-token streaming; Cerebras inference is fast enough that a loading indicator is sufficient

### Structured Output Schema

The LLM is instructed to respond with JSON matching this schema:

```json
{
  "message": "Your conversational response to the user",
  "trades": [
    {"ticker": "AAPL", "side": "buy", "quantity": 10}
  ],
  "watchlist_changes": [
    {"ticker": "PYPL", "action": "add"}
  ]
}
```

- `message` (required): The conversational text shown to the user
- `trades` (optional): Array of trades to auto-execute. Each trade goes through the same validation as manual trades (§7 Trade Rules)
- `watchlist_changes` (optional): Array of watchlist modifications (`action` is `"add"` or `"remove"`)

### Auto-Execution

Trades specified by the LLM execute automatically — no confirmation dialog. This is a deliberate design choice:
- It's a simulated environment with fake money, so the stakes are zero
- It creates an impressive, fluid demo experience
- It demonstrates agentic AI capabilities — the core theme of the course

The AI may trade tickers that are **not on the watchlist**: if the ticker is known (§6), the backend automatically adds it to the watchlist before executing the trade. Unknown tickers fail validation.

**Failures are not sent back to the LLM** (no second LLM call). Each action in the response carries `status: "executed" | "failed"` and an `error` message; the frontend renders failures inline under the assistant message. Because the LLM writes its message before execution, the system prompt tells it to phrase trades as intentions ("Placing an order for…") rather than confirmed results. The stored action results are included in the next turn's history, so the LLM learns about failures then.

### Failure Handling

If the LLM call fails (timeout, network error, missing API key, response that doesn't match the schema), `/api/chat` returns **HTTP 200** with a friendly assistant message (e.g. "Sorry, I couldn't reach the AI service just now. Please try again.") and empty `trades` / `watchlist_changes`. No actions are executed. The exchange is stored like any other.

### System Prompt Guidance

The LLM should be prompted as "FinAlly, an AI trading assistant" with instructions to:
- Analyze portfolio composition, risk concentration, and P&L
- Suggest trades with reasoning
- Execute trades when the user asks or agrees, phrasing them as orders being placed
- Manage the watchlist proactively
- Be concise and data-driven in responses
- Always respond with valid structured JSON

### LLM Mock Mode

When `LLM_MOCK=true`, the backend returns deterministic mock responses instead of calling OpenRouter. This enables:
- Fast, free, reproducible E2E tests
- Development without an API key
- CI/CD pipelines

Mock responses (case-insensitive keyword match on the user message, first match wins); the actions go through normal execution:

| User message contains | Mock response |
|---|---|
| `buy` | message `"Mock: buying 1 share of AAPL."`, trades `[{"ticker": "AAPL", "side": "buy", "quantity": 1}]` |
| `sell` | message `"Mock: selling 1 share of AAPL."`, trades `[{"ticker": "AAPL", "side": "sell", "quantity": 1}]` |
| anything else | message `"Mock: this is a test response."`, no actions |

---

## 10. Frontend Design

### Layout

The frontend is a single-page application with a dense, terminal-inspired layout. The specific component architecture and layout system is up to the Frontend Engineer, but the UI should include these elements:

- **Watchlist panel** — grid/table of watched tickers (from `/api/watchlist`) with: ticker symbol, current price (flashing green/red on change), daily change % (`day_change_percent` from SSE), a sparkline mini-chart (accumulated from SSE since page load), and a remove control. An input to add a ticker; validation errors from the API are shown inline.
- **Main chart area** — larger chart for the currently selected ticker, with at minimum price over time. Clicking a ticker in the watchlist selects it here.
- **Portfolio heatmap** — treemap visualization where each rectangle is a position, sized by portfolio weight, colored by P&L (green = profit, red = loss)
- **P&L chart** — line chart showing total portfolio value over the last 24 hours, using `/api/portfolio/history`
- **Positions table** — tabular view of all positions: ticker, quantity, avg cost, current price, unrealized P&L, % change
- **Trade history** — list of executed trades from `/api/portfolio/trades`, newest first: time, ticker, side, quantity, price
- **Trade bar** — simple input area: ticker field, quantity field (accepts fractional values), buy button, sell button. Market orders, instant fill. API errors shown inline.
- **AI chat panel** — docked/collapsible sidebar. Starts empty on each page load. Message input, scrolling conversation history, loading indicator while waiting for LLM response. Each action is shown inline under the assistant message: executed actions as confirmations, failed actions with their error.
- **Header** — portfolio total value (updating live), cash balance, connection status indicator, and a **Reset** button (asks for confirmation, since it wipes all data)

### Data Flow

- **Live total value**: computed client-side as `cash + Σ(position.quantity × latest SSE price)`, so it updates with every price tick. Positions and cash come from `/api/portfolio`.
- **Refetch** `/api/portfolio`, `/api/watchlist`, `/api/portfolio/trades` and `/api/portfolio/history` after every manual trade, every chat response with actions, every watchlist change, and after a reset.
- The P&L chart refetches `/api/portfolio/history` periodically (e.g. every 30s) to pick up background snapshots.

### Technical Notes

- Use `EventSource` for SSE connection to `/api/stream/prices`
- Canvas-based charting library preferred (Lightweight Charts or Recharts) for performance
- Price flash effect: on receiving a new price, briefly apply a CSS class with background color transition, then remove it
- All API calls go to the same origin (`/api/*`) — no CORS configuration needed
- Tailwind CSS for styling with a custom dark theme

---

## 11. Docker & Deployment

### Multi-Stage Dockerfile

```
Stage 1: Node 20 slim
  - Copy frontend/
  - npm install && npm run build (produces static export)

Stage 2: Python 3.12 slim
  - Install uv
  - Copy backend/
  - uv sync (install Python dependencies from lockfile)
  - Copy frontend build output into a static/ directory
  - Expose port 8000
  - CMD: uvicorn serving FastAPI app
```

FastAPI serves the static frontend files and all API routes on port 8000. The static files mount (`/`) must be registered **after** all `/api` routers, so it does not swallow API or SSE routes. The app is a single page, so no client-side routing fallback is needed.

### Docker Volume

The SQLite database persists via a named Docker volume:

```bash
docker run -v finally-data:/app/db -p 8000:8000 --env-file .env finally
```

The `db/` directory in the project root maps to `/app/db` in the container. The backend writes `finally.db` to this path.

### Start/Stop Scripts

**`scripts/start_mac.sh`** (macOS/Linux):
- Builds the Docker image if not already built (or if `--build` flag passed)
- Runs the container with the volume mount, port mapping, and `.env` file
- Prints the URL to access the app
- Optionally opens the browser

**`scripts/stop_mac.sh`** (macOS/Linux):
- Stops and removes the running container
- Does NOT remove the volume (data persists)

**`scripts/start_windows.ps1`** / **`scripts/stop_windows.ps1`**: PowerShell equivalents for Windows.

All scripts should be idempotent — safe to run multiple times.

### Optional Cloud Deployment

The container is designed to deploy to AWS App Runner, Render, or any container platform. A Terraform configuration for App Runner may be provided in a `deploy/` directory as a stretch goal, but is not part of the core build.

---

## 12. Testing Strategy

### Unit Tests (within `frontend/` and `backend/`)

**Backend (pytest)**:
- Market data: simulator generates valid prices, GBM math is correct, Massive API response parsing works, both implementations conform to the abstract interface, known-ticker validation, `open_price` / day-change fields, Massive immediate fetch on add
- Portfolio: trade execution logic, weighted `avg_cost` on buys, unchanged `avg_cost` on sells, P&L calculations, edge cases (selling more than owned, buying with insufficient cash, zero/negative quantity, unknown ticker, no cached price, selling at a loss, selling the whole position deletes the row including float dust)
- Tracked tickers: removing a held ticker from the watchlist keeps it tracked; selling out of a non-watchlist ticker untracks it
- Reset: all tables reset, watchlist back to defaults, tracked tickers re-synced
- LLM: structured output parsing handles all valid schemas, graceful handling of malformed responses (friendly message, HTTP 200), missing API key, watchlist-then-trades execution order, auto-add of non-watchlist tickers, per-action status/error, mock keyword responses
- API routes: correct status codes, response shapes (§8), error shape

**Frontend (React Testing Library or similar)**:
- Component rendering with mock data
- Price flash animation triggers correctly on price changes
- Watchlist CRUD operations
- Portfolio display calculations (including client-side live total value)
- Chat message rendering, loading state, and inline executed/failed actions

### E2E Tests (in `test/`)

**Infrastructure**: A separate `docker-compose.test.yml` in `test/` that spins up the app container plus a Playwright container. This keeps browser dependencies out of the production image.

**Environment**: Tests run with `LLM_MOCK=true` by default for speed and determinism. Each test starts by calling `POST /api/portfolio/reset` for a clean state.

**Key Scenarios**:
- Fresh start: default watchlist appears, $10k balance shown, prices are streaming
- Add and remove a ticker from the watchlist; adding an unknown ticker shows an error
- Buy shares: cash decreases, position appears, portfolio updates, trade appears in trade history
- Sell shares: cash increases, position updates or disappears
- Portfolio visualization: heatmap renders with correct colors, P&L chart has data points
- AI chat (mocked): send "buy", receive a response, the executed AAPL trade appears inline and in the positions table
- Reset: after trading, reset returns to $10k, default watchlist, empty positions and trade history
- SSE resilience: disconnect and verify reconnection

---

## 13. Review Decisions Log

Decisions from the documentation review, now incorporated above:

| # | Topic | Decision |
|---|---|---|
| 1 | Daily change baseline | `open_price` = seed price (simulator) / previous close (Massive); sent in SSE (§6) |
| 2 | SSE payload | Batch event of all tracked tickers, keyed by ticker, `PriceUpdate.to_dict()` format (§6) |
| 3 | Tracked tickers | Watchlist ∪ open positions (§6) |
| 4 | Ticker validation | Reject unknown tickers; simulator universe expanded to ~50 large caps (§6) |
| 5 | No price available | Reject trade with a clear error (§7) |
| 6 | Quantity | > 0, fractional allowed in API and trade bar (§7, §10) |
| 7 | Full sell | Delete position row (1e-9 tolerance) (§7) |
| 8 | Avg cost / realized P&L | Avg cost changes on buys only; realized P&L not tracked (§7) |
| 9 | API shapes | Defined with examples; error shape `{"error": ...}` (§8) |
| 10 | Chat action results | Per-action `status` / `error`; stored in `chat_messages.actions` (§8, §7) |
| 11 | Failed LLM trades | No second LLM call; failures rendered inline (§9) |
| 12 | History length | Last 20 messages, across sessions (§9) |
| 13 | LLM failures | Friendly message, HTTP 200; API key "required for chat" (§5, §9) |
| 14 | Mock LLM | Keyword-based deterministic responses (§9) |
| 15 | Snapshots | History returns last 24h; snapshot recorded at startup (§7, §8) |
| 16 | Live total value | Computed client-side from SSE, refetch after changes (§10) |
| 17 | Static mount order | Static files registered after `/api` routers (§11) |
| 18 | Massive add latency | Immediate snapshot fetch on add (§6) |
| — | Background tasks | Both listed in architecture diagram (§3) |
| — | `users_profile.id` | Is the user id; no `user_id` column (§7) |
| — | AI trades non-watchlist tickers | Allowed; auto-added to watchlist (§9) |
| — | Reset portfolio | `POST /api/portfolio/reset` resets everything incl. watchlist and chat (§8) |
| — | Trade history | `GET /api/portfolio/trades` + UI panel (§8, §10) |
| — | Chat on page load | Starts empty; no chat history endpoint (§10) |
