# syntax=docker/dockerfile:1

# --- Stage 1: build the Next.js static export -------------------------------
FROM node:20-slim AS frontend
WORKDIR /build
ENV NEXT_TELEMETRY_DISABLED=1

COPY frontend/package.json frontend/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund

COPY frontend/ ./
RUN npm run build

# --- Stage 2: install the Python dependencies -------------------------------
FROM python:3.12-slim AS python-deps
WORKDIR /app/backend
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never

COPY --from=ghcr.io/astral-sh/uv:0.14.0 /uv /bin/uv
COPY backend/pyproject.toml backend/uv.lock ./
# The backend runs from its source directory, so only the dependencies are installed.
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --no-install-project

# --- Stage 3: runtime image -------------------------------------------------
FROM python:3.12-slim AS runtime
# Mirrors the repo layout: code in /app/backend, SQLite volume in /app/db.
WORKDIR /app/backend
ENV PATH="/app/backend/.venv/bin:$PATH" PYTHONUNBUFFERED=1

COPY --from=python-deps /app/backend/.venv ./.venv
COPY backend/ ./
COPY --from=frontend /build/out ./static

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --start-interval=1s --retries=3 \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=4)"]

# Open SSE streams never finish on their own; the graceful timeout cuts them so `docker stop` is quick.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--timeout-graceful-shutdown", "2"]
