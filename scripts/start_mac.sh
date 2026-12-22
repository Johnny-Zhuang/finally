#!/usr/bin/env bash
# Start FinAlly in Docker (macOS/Linux).
# Usage: start_mac.sh [--build] [--no-open]
set -euo pipefail

IMAGE=finally
CONTAINER=finally
VOLUME=finally-data
PORT=8000
URL="http://localhost:$PORT"
START_TIMEOUT=90
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

usage() {
  echo "Usage: $(basename "$0") [--build] [--no-open]"
  echo "  --build    rebuild the image and restart the container"
  echo "  --no-open  do not open the browser"
}

fail() {
  echo "Error: $*" >&2
  exit 1
}

build=false
open_browser=true
for arg in "$@"; do
  case "$arg" in
    --build) build=true ;;
    --no-open) open_browser=false ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; fail "unknown option: $arg" ;;
  esac
done

container_state() {
  docker container inspect -f "{{$1}}" "$CONTAINER" 2>/dev/null || true
}

wait_until_healthy() {
  echo "Waiting for FinAlly to become healthy..."
  local deadline=$((SECONDS + START_TIMEOUT))
  while [ "$(container_state .State.Health.Status)" != healthy ]; do
    if [ "$(container_state .State.Running)" != true ] || [ "$SECONDS" -ge "$deadline" ]; then
      docker logs --tail 30 "$CONTAINER" >&2 || true
      fail "FinAlly did not become healthy (container logs above)."
    fi
    sleep 1
  done
}

command -v docker >/dev/null || fail "Docker is not installed. See https://docs.docker.com/get-docker/"
docker info >/dev/null 2>&1 || fail "Docker is not running. Start Docker and try again."

if $build || ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "Building the image (the first build takes a few minutes)..."
  docker build -t "$IMAGE" "$ROOT"
fi

if ! $build && [ "$(container_state .State.Running)" = true ]; then
  echo "FinAlly is already running. To apply .env changes, stop it first; to apply code changes, use --build."
else
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true

  if (exec 3<>"/dev/tcp/localhost/$PORT") 2>/dev/null; then
    fail "port $PORT is already in use. Stop the program using it and try again."
  fi

  run_args=(-d --name "$CONTAINER" -p "127.0.0.1:$PORT:8000" -v "$VOLUME:/app/db")
  if [ -f "$ROOT/.env" ]; then
    run_args+=(--env-file "$ROOT/.env")
  else
    echo "No .env file found: starting without AI chat. To enable it, copy .env.example to .env and add your key."
  fi
  docker run "${run_args[@]}" "$IMAGE" >/dev/null || fail "the container could not be started."
fi

wait_until_healthy
echo "FinAlly is running at $URL"

if $open_browser; then
  if command -v open >/dev/null; then
    open "$URL" || true
  elif command -v xdg-open >/dev/null; then
    xdg-open "$URL" >/dev/null 2>&1 || true
  fi
fi
