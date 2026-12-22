# FinAlly — AI Trading Workstation

An AI-powered trading terminal: live streaming prices, a simulated $10k portfolio, and an LLM chat assistant that can analyze your holdings and place trades for you. Built entirely by coding agents as the capstone of an agentic AI coding course.

Everything runs in one Docker container on port 8000: a Next.js static export served by a FastAPI backend, with SQLite for storage. The full specification is in [`planning/PLAN.md`](planning/PLAN.md).

## Quick Start

You need Docker.

```bash
cp .env.example .env          # optional: add OPENROUTER_API_KEY to enable the AI chat
./scripts/start_mac.sh        # macOS/Linux
```

On Windows, run `powershell -ExecutionPolicy Bypass -File scripts\start_windows.ps1`.

The script builds the image on first use, waits until the app is healthy, and opens http://localhost:8000.

| | macOS/Linux | Windows |
|---|---|---|
| Rebuild after code changes | `./scripts/start_mac.sh --build` | `scripts\start_windows.ps1 -Build` |
| Start without opening the browser | `./scripts/start_mac.sh --no-open` | `scripts\start_windows.ps1 -NoOpen` |
| Stop (keeps your data) | `./scripts/stop_mac.sh` | `scripts\stop_windows.ps1` |

`docker compose up --build` works too. Your portfolio lives in the `finally-data` Docker volume; use the Reset button in the app to start over.

The app has no login, so it is only reachable from this computer. To expose it to your network on purpose, change `127.0.0.1:8000:8000` to `8000:8000` in `docker-compose.yml` and start it with `docker compose up --build`; anyone who can reach it can then trade and use your OpenRouter key.

## Configuration

Set these in `.env`, without quotes. To apply changes, stop and start the app.

| Variable | Purpose |
|---|---|
| `OPENROUTER_API_KEY` | Enables the AI chat; the rest of the app works without it |
| `MASSIVE_API_KEY` | Real market data from Massive (Polygon.io); leave empty for the built-in simulator |
| `LLM_MOCK` | `true` returns deterministic mock chat replies, for testing |

## Development

Needs [uv](https://docs.astral.sh/uv/) and Node 20+.

```bash
cd backend
uv sync --extra dev
uv run uvicorn app.main:app --reload --port 8001
```

```bash
cd frontend
npm install
npm run dev
```

## Tests

```bash
(cd backend && uv run --extra dev pytest)
(cd frontend && npm ci && npm test)
./test/run.sh                 # Playwright end-to-end tests, in Docker
```

## License

See [LICENSE](LICENSE).
