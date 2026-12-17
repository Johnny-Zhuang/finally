# FinAlly — AI Trading Workstation

An AI-powered trading terminal: live streaming prices, a simulated $10k portfolio, and an LLM chat assistant that can analyze your holdings and place trades for you. Built entirely by coding agents as the capstone of an agentic AI coding course.

## Features

- Live prices over SSE, with green/red flash animations and sparklines
- Market orders with instant fills, fractional shares, no fees
- Portfolio heatmap, 24h P&L chart, positions table and trade history
- AI chat (LiteLLM → OpenRouter, Cerebras inference) that runs trades and edits the watchlist
- Dark, data-dense terminal look

## Stack

One Docker container on port 8000:

- **Frontend**: Next.js + TypeScript + Tailwind (static export)
- **Backend**: FastAPI (Python, managed with `uv`)
- **Database**: SQLite at `db/finally.db`, created and seeded on startup
- **Market data**: built-in GBM simulator by default, or the Massive (Polygon.io) API

## Quick Start

```bash
cp .env.example .env          # add OPENROUTER_API_KEY for chat
./scripts/start_mac.sh        # or scripts/start_windows.ps1
# open http://localhost:8000
```

Or run it by hand:

```bash
docker build -t finally .
docker run -v finally-data:/app/db -p 8000:8000 --env-file .env finally
```

## Environment Variables

| Variable | Required | Purpose |
|---|---|---|
| `OPENROUTER_API_KEY` | For chat | Enables the AI assistant; the rest of the app works without it |
| `MASSIVE_API_KEY` | No | Real market data; leave empty to use the simulator |
| `LLM_MOCK` | No | `true` returns deterministic mock chat replies (for tests) |

## Project Layout

```
backend/    FastAPI app, market data, database, LLM integration
frontend/   Next.js app
planning/   Specification (PLAN.md) and agent docs
test/       Playwright end-to-end tests
scripts/    Start/stop scripts
db/         SQLite volume mount (runtime)
```

## Status

The market data component is done (see `planning/MARKET_DATA_SUMMARY.md`). The rest of the platform is being built to the spec in [`planning/PLAN.md`](planning/PLAN.md).

Backend tests: `cd backend && uv sync --dev && uv run pytest`

## License

See [LICENSE](LICENSE).
