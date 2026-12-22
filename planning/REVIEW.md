# Review: Changes Since Last Commit

Compared with `69a9c9d` (`Ready for Teams`). Reviewed tracked and untracked application, packaging, documentation, and test changes.

## Findings

### [P2] Cache removals do not trigger an SSE update

**Location:** `backend/app/market/cache.py:71-74`, `backend/app/market/stream.py:74-80`

`PriceCache.remove()` removes the ticker without incrementing `_version`. The SSE loop sends a full price snapshot only when that version changes, so connected clients are not immediately told that the ticker disappeared. They retain its last price and chart history until another ticker update occurs. If the last tracked ticker is removed, or the market feed stops updating, the stale client state can persist indefinitely. Increment the version on removal and send an empty snapshot when the cache becomes empty.

**For product managers:** After removing a ticker, the live display can keep showing its old price or chart data. This can last indefinitely if no other price update arrives.

## Review Notes

- The earlier Massive `NaN` price finding is fixed: the new validation rejects non-finite prices and previous closes, with regression tests added.
- Tests were not run as part of this review.
- `git diff --check HEAD` reports a trailing blank line at end of `.claude/settings.json`; this is formatting-only.
