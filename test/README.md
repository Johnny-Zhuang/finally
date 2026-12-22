# E2E tests

Playwright tests that run against the real app container, with the simulator and `LLM_MOCK=true`.

```bash
./test/run.sh
```

This builds the app image, runs the suite in a Playwright container and removes both containers. Only Docker is
needed. The exit code is the test result. No host port is published, `.env` is not used, and the database lives in
memory, so it cannot affect a running FinAlly. On Windows, run it from Git Bash or WSL.

After a failure, open `test/playwright-report/index.html`; traces and screenshots are in `test/test-results/`.

## Notes

- All tests share one server and one database, so they run serially, and each starts with `POST /api/portfolio/reset`.
- `BASE_URL` has no default on purpose: **the tests wipe the database of the server they run against.**
- Elements are found through the `data-testid` contract in `planning/TEAM_CONTRACT.md`.
- When you upgrade `@playwright/test`, change the image tag in `docker-compose.test.yml` to the same version.
- Type check without running: `npm ci && npm run typecheck`.
