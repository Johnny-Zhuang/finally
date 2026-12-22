#!/usr/bin/env bash
# Stop and remove the FinAlly container (macOS/Linux). The data volume is kept.
set -euo pipefail

CONTAINER=finally

fail() {
  echo "Error: $*" >&2
  exit 1
}

command -v docker >/dev/null || fail "Docker is not installed."
docker info >/dev/null 2>&1 || fail "Docker is not running."

if ! docker container inspect "$CONTAINER" >/dev/null 2>&1; then
  echo "FinAlly is not running."
  exit 0
fi

docker stop "$CONTAINER" >/dev/null
docker rm "$CONTAINER" >/dev/null
echo "FinAlly stopped. Your data is kept in the finally-data volume."
