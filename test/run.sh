#!/usr/bin/env bash
# Builds the app, runs the whole E2E suite in Docker and always cleans up. Exit code = test result.
set -euo pipefail
cd "$(dirname "$0")"

compose=(docker compose -f docker-compose.test.yml)
trap '"${compose[@]}" down --volumes --remove-orphans' EXIT

"${compose[@]}" up --build --abort-on-container-exit --exit-code-from playwright
