# Massive API Reference (formerly Polygon.io)

How FinAlly gets real stock prices from Massive: which endpoints to use for **live** and **end-of-day (EOD)** prices of several tickers at once, what each plan includes, and how the Python client behaves.

Research date: 2026-12-17. Sources: the Massive REST docs (massive.com/docs), the source of the official `massive` Python client on GitHub (`massive-com/client-python`), and the version locked in `backend/uv.lock` (`massive==2.2.0`). This document supersedes `planning/archive/MASSIVE_API.md`. That file gets several field names and units wrong (see §9).

---

## 1. Basics

| Item | Value |
|---|---|
| Base URL | `https://api.massive.com` (the old `https://api.polygon.io` host still works) |
| Python package | `massive` (`uv add massive`); FinAlly locks `2.2.0` |
| Auth | `Authorization: Bearer <KEY>` header (the client sets it), or `?apiKey=<KEY>` query param for curl |
| Env var read by the client | `MASSIVE_API_KEY` (the `RESTClient()` default) |
| Response format | JSON with `status`, `request_id` and a result key (`tickers`, `ticker`, `results`) |

```bash
# Quick manual check of a key (header auth)
curl -s -H "Authorization: Bearer $MASSIVE_API_KEY" \
  "https://api.massive.com/v2/aggs/ticker/AAPL/prev" | python3 -m json.tool
```

---

## 2. Plans: what each tier can call

This decides the design. **The snapshot endpoints are not included in the free plan.**

| Plan | Rate limit | Snapshots (`/v2/snapshot/...`) | `lastTrade` in snapshot | `lastQuote` in snapshot | Aggregates / prev close / grouped daily |
|---|---|---|---|---|---|
| Stocks **Basic** (free) | **5 requests/min** | **Not included** | — | — | End-of-day |
| Stocks Starter | unlimited* | 15-min delayed | **no** | no | 15-min delayed |
| Stocks Developer | unlimited* | 15-min delayed | yes | no | 15-min delayed |
| Stocks Advanced | unlimited* | **real-time** | yes | yes | real-time |
| Stocks Business | unlimited* | real-time | yes | yes | real-time |

\* Massive's docs say paid plans have no per-minute limit. Stay under about 100 req/s anyway.

What this means for FinAlly:

- **Free key**: only EOD data is available. Use the **grouped daily** endpoint (one call covers every US stock for one date) and the **previous close** endpoint. Prices stay fixed for the day, so the UI shows no flashes. That is the expected result with free data, and it is why the simulator is the recommended default.
- **Starter**: snapshots work, but they carry no `lastTrade`. Take the price from `min.c` (latest minute bar close) and fall back to `day.c`.
- **Developer and above**: `lastTrade.p` is the best price field.
- The data is 15 minutes delayed below Advanced. That is fine for a simulated trading app.

---

## 3. Endpoints for live prices (paid plans)

### 3.1 Full-market snapshot filtered to a ticker list: the main polling call

`GET /v2/snapshot/locale/us/markets/stocks/tickers?tickers=AAPL,MSFT,NVDA`

- One request returns all the requested tickers, which keeps us within rate limits.
- `tickers` takes a comma-separated list. The Python client joins a list for you.
- Unknown tickers are **silently left out** of the response. No error is raised.
- `include_otc` defaults to false.
- The snapshot is **cleared daily at 3:30 AM ET** and refills from about 4:00 AM ET as trades arrive. Between those times, `day` fields can be `0` and some tickers can be missing. **Treat a `0` price as missing.**

Raw response (abridged; real example from the docs):

```json
{
  "status": "OK",
  "count": 1,
  "tickers": [
    {
      "ticker": "AAPL",
      "todaysChange": 1.23,
      "todaysChangePerc": 0.647,
      "updated": 1765280000123456789,
      "day":     {"o": 190.1, "h": 192.0, "l": 189.7, "c": 191.23, "v": 41234567, "vw": 190.9},
      "prevDay": {"o": 188.5, "h": 190.4, "l": 188.1, "c": 190.00, "v": 52345678, "vw": 189.6},
      "min":     {"o": 191.2, "h": 191.3, "l": 191.1, "c": 191.23, "v": 12000, "vw": 191.2,
                  "av": 41234567, "n": 85, "t": 1765279980000},
      "lastTrade": {"p": 191.23, "s": 100, "x": 4, "c": [14, 41],
                    "i": "71675577320245", "t": 1765280000123456789},
      "lastQuote": {"p": 191.22, "s": 2, "P": 191.24, "S": 3, "t": 1765280000100000000}
    }
  ]
}
```

Python client (`massive==2.2.0`):

```python
from massive import RESTClient
from massive.rest.models import SnapshotMarketType

client = RESTClient(api_key="...")  # or RESTClient() to read MASSIVE_API_KEY

snapshots = client.get_snapshot_all(
    market_type=SnapshotMarketType.STOCKS,   # or "stocks"
    tickers=["AAPL", "MSFT", "NVDA"],
)
for s in snapshots:                          # list[TickerSnapshot]
    print(s.ticker,
          s.last_trade.price if s.last_trade else None,   # Developer+ only
          s.min.close if s.min else None,                 # latest minute bar close
          s.day.close if s.day else None,                 # today's running close
          s.prev_day.close if s.prev_day else None,       # previous trading day's close
          s.todays_change_percent)
```

### 3.2 Single-ticker snapshot: validating a ticker when it is added

`GET /v2/snapshot/locale/us/markets/stocks/tickers/{ticker}`

```python
from massive.exceptions import BadResponse

try:
    snap = client.get_snapshot_ticker(SnapshotMarketType.STOCKS, "PYPL")  # TickerSnapshot
except BadResponse as e:      # unknown ticker -> non-200 (expected 404 "NOT_FOUND"); 403 on the free plan
    snap = None
```

The result key is `ticker` (singular), so the return value is a single `TickerSnapshot` and not a list.

### 3.3 Universal snapshot (v3)

`GET /v3/snapshot?ticker.any_of=AAPL,MSFT` (`client.list_universal_snapshots(...)`) covers several asset classes at once and paginates. It has the same plan restrictions and FinAlly does not need it. It is listed here only so nobody adopts it by mistake.

---

## 4. Endpoints for end-of-day prices (all plans, including free)

### 4.1 Grouped daily bars: EOD for the whole market in one call

`GET /v2/aggs/grouped/locale/us/market/stocks/{YYYY-MM-DD}?adjusted=true`

- Returns one OHLCV bar per US stock for that date (about 10–12k rows, a few MB gzipped).
- On weekends and market holidays, the response has `resultsCount: 0` and **no `results` key**. The client then returns `[]`.
- On a free key the latest available date is the **previous** trading day. Today's bar shows up only after the close.

```python
from datetime import date, timedelta

def latest_grouped_daily(client, max_lookback_days: int = 7) -> tuple[str, dict]:
    """Walk back from yesterday to the most recent date that has data.

    Returns (date_str, {ticker: GroupedDailyAgg}). Each probe costs one API call,
    so watch the 5/min limit on the free plan.
    """
    d = date.today() - timedelta(days=1)
    for _ in range(max_lookback_days):
        bars = client.get_grouped_daily_aggs(d.isoformat(), adjusted=True)
        if bars:
            return d.isoformat(), {b.ticker: b for b in bars}
        d -= timedelta(days=1)
    return "", {}
```

`GroupedDailyAgg` fields: `ticker`, `open`, `high`, `low`, `close`, `volume`, `vwap`, `timestamp` (**ms**), `transactions`, `otc`.

Two grouped-daily calls (the latest trading day `D` and the one before it, `D-1`) give everything needed for every ticker at once: `price = bars_D[t].close` and `open_price = bars_D-1[t].close`. The latest bar's ticker set also serves as the **known-ticker universe** in EOD mode, so validation needs no extra calls.

### 4.2 Previous close: one ticker, one call

`GET /v2/aggs/ticker/{ticker}/prev?adjusted=true`

```python
bars = client.get_previous_close_agg("AAPL")   # list[PreviousCloseAgg]; [] if unknown
if bars:
    bar = bars[0]
    print(bar.ticker, bar.close, bar.open, bar.high, bar.low, bar.volume, bar.timestamp)  # ms
```

On an unknown ticker this returns `[]` and does not raise. That makes it a cheap validity check on the free plan, but each call counts against the 5/min limit.

### 4.3 Custom bars (history for a range)

`GET /v2/aggs/ticker/{ticker}/range/{multiplier}/{timespan}/{from}/{to}`

```python
from datetime import date, timedelta

# Last ~2 weeks of daily bars for one ticker (newest last)
bars = client.get_aggs("AAPL", 1, "day",
                       from_=date.today() - timedelta(days=14), to=date.today(),
                       adjusted=True, sort="asc", limit=5000)    # list[Agg]
last_close, prev_close = bars[-1].close, bars[-2].close

# list_aggs(...) is the paginating iterator version (follows next_url for you)
for a in client.list_aggs("AAPL", 5, "minute", "2026-12-15", "2026-12-16", limit=50000):
    ...
```

`timespan` is one of `second | minute | hour | day | week | month | quarter | year`. Bar timestamps are **ms** and mark the start of the window. FinAlly does not need history today. This endpoint could later back-fill the main chart.

### 4.4 Daily open/close: one ticker on one date

`GET /v1/open-close/{ticker}/{date}` → `client.get_daily_open_close_agg("AAPL", "2026-12-16")` returns a `DailyOpenCloseAgg` (`open`, `close`, `high`, `low`, `volume`, `pre_market`, `after_hours`, `status`). Not needed by FinAlly.

---

## 5. Python client behavior that matters

From `massive/rest/base.py` and `massive/rest/__init__.py` (2.2.0):

| Behavior | Detail | Consequence for FinAlly |
|---|---|---|
| Synchronous | Built on `urllib3.PoolManager`; no async API | Wrap every call in `await asyncio.to_thread(...)` so the event loop (and SSE) never blocks |
| Constructor | `RESTClient(api_key=os.getenv("MASSIVE_API_KEY"), connect_timeout=10.0, read_timeout=10.0, retries=3, base="https://api.massive.com", ...)` | Pass the key explicitly; consider `read_timeout=5` so a hung call cannot stall `add_ticker` |
| Missing key | `AuthError` raised in the constructor if `api_key is None` | Factory only builds the client when the key is non-empty |
| Non-200 | `BadResponse(body_text)`. The status code is not an attribute, so parse the JSON body (`{"status": "NOT_AUTHORIZED", "message": ...}`) or match text | Map `NOT_AUTHORIZED` (403), meaning "plan doesn't include this", to the EOD fallback |
| Retries | urllib3 `Retry(total=3, backoff_factor=0.1)` on 413/429/499/500/502/503/504 | On the free plan an automatic 429 retry burns more of the 5/min budget. Build the client with `retries=0` in EOD mode and let the slow poll loop retry |
| Missing result key | Returns `[]` (e.g. grouped daily on a holiday) | Check for empty results |
| JSON decode error | Logged; returns `[]` | Same |
| `raw=True` | Returns the urllib3 response and skips deserialization | Handy for debugging field names |
| Models | Every field is `Optional[...] = None`; nested objects are `None` if absent | Always guard `s.last_trade`, `s.min`, `s.day`, `s.prev_day` |

### Field map: raw JSON → Python attribute → units

| Raw | Python | Units / notes |
|---|---|---|
| `ticker` | `TickerSnapshot.ticker` | |
| `lastTrade.p` | `.last_trade.price` | USD; Developer+ |
| `lastTrade.t` | `.last_trade.sip_timestamp` | **nanoseconds** since epoch |
| `lastQuote.p` / `lastQuote.P` | `.last_quote.bid_price` / `.ask_price` | Advanced+ |
| `min.c` | `.min.close` | latest minute bar close |
| `min.t` | `.min.timestamp` | **milliseconds** |
| `day.o/h/l/c/v/vw` | `.day.open/high/low/close/volume/vwap` | today's running bar; `0` right after the 3:30 AM reset |
| `prevDay.c` | `.prev_day.close` | **previous trading day's close**, FinAlly's `open_price` |
| `todaysChange` / `todaysChangePerc` | `.todays_change` / `.todays_change_percent` | vs `prevDay.c`; percent is already ×100 |
| `updated` | `.updated` | **nanoseconds** |
| grouped / prev / aggs `t` | `.timestamp` | **milliseconds** |

**Getting the price from a snapshot** (works on every paid tier):

```python
def snapshot_price(s) -> float | None:
    """Best available current price from a TickerSnapshot, or None."""
    for value in (
        s.last_trade.price if s.last_trade else None,   # Developer+
        s.min.close if s.min else None,                 # Starter+ (no lastTrade there)
        s.day.close if s.day else None,
        s.prev_day.close if s.prev_day else None,       # pre-market / just after reset
    ):
        if value:            # skips None and 0
            return float(value)
    return None


def snapshot_timestamp(s) -> float | None:
    """Unix seconds (float)."""
    if s.last_trade and s.last_trade.sip_timestamp:
        return s.last_trade.sip_timestamp / 1e9          # ns -> s
    if s.updated:
        return s.updated / 1e9                           # ns -> s
    if s.min and s.min.timestamp:
        return s.min.timestamp / 1e3                     # ms -> s
    return None                                          # caller uses time.time()
```

---

## 6. Telling which plan a key has (runtime detection)

No endpoint reports the plan, so we probe once at startup:

```python
import json
from massive.exceptions import BadResponse

def detect_mode(client) -> str:
    """'snapshot' if the key can use snapshots, else 'eod'."""
    try:
        client.get_snapshot_all("stocks", tickers=["AAPL"])
        return "snapshot"
    except BadResponse as e:
        try:
            status = json.loads(str(e)).get("status", "")
        except ValueError:
            status = ""
        if status == "NOT_AUTHORIZED" or "not entitled" in str(e).lower():
            return "eod"
        raise   # 401 bad key, 5xx... -> let the caller log and decide
```

> Verify the exact body of the 403 with a real free key during implementation. The docs mark snapshots "Not included" for Stocks Basic but do not print the error payload. Polygon historically returned `{"status":"NOT_AUTHORIZED","message":"You are not entitled to this data. Please upgrade your plan..."}`.

---

## 7. Complete examples

### 7.1 Live polling (paid plans): one call per cycle

```python
import asyncio, time
from massive import RESTClient

async def poll_snapshots(client: RESTClient, get_tickers, on_price, interval: float = 5.0):
    """Every `interval` seconds, fetch all tickers in ONE request and emit prices."""
    while True:
        tickers = list(get_tickers())               # copy: the set may change meanwhile
        if tickers:
            try:
                snaps = await asyncio.to_thread(client.get_snapshot_all, "stocks", tickers=tickers)
                for s in snaps:
                    price = snapshot_price(s)
                    if price is None:
                        continue
                    open_price = s.prev_day.close if s.prev_day and s.prev_day.close else None
                    on_price(s.ticker, price, open_price, snapshot_timestamp(s) or time.time())
            except Exception as exc:                  # 401/429/5xx/network: log, retry next cycle
                print("poll failed:", exc)
        await asyncio.sleep(interval)
```

### 7.2 End-of-day (free plan): two calls at startup, then hourly

```python
import asyncio
from datetime import date, timedelta

async def load_eod(client) -> dict[str, tuple[float, float]]:
    """{ticker: (last_close, previous_close)} for every US stock. Uses 2-6 API calls."""
    async def grouped(d: date):
        return await asyncio.to_thread(client.get_grouped_daily_aggs, d.isoformat(), adjusted=True)

    found: list[dict] = []
    d = date.today() - timedelta(days=1)
    while len(found) < 2 and d > date.today() - timedelta(days=10):
        bars = await grouped(d)
        if bars:
            found.append({b.ticker: b.close for b in bars if b.close})
        d -= timedelta(days=1)
    if len(found) < 2:
        return {}
    latest, previous = found
    return {t: (c, previous.get(t, c)) for t, c in latest.items()}
```

With 5 calls/min, space the probes out (`await asyncio.sleep(12)` between calls if more than 5 are needed). The data changes once a day, so refreshing every 1–4 hours is plenty.

### 7.3 Validating one ticker cheaply

```python
async def validate(client, ticker: str, mode: str, eod_universe: dict) -> tuple[float, float] | None:
    """(price, open_price) if the ticker is real, else None."""
    if mode == "eod":
        return eod_universe.get(ticker)               # zero API calls
    try:
        s = await asyncio.to_thread(client.get_snapshot_ticker, "stocks", ticker)
    except Exception:
        return None
    price = snapshot_price(s)
    if price is None:
        return None
    return price, (s.prev_day.close if s.prev_day and s.prev_day.close else price)
```

---

## 8. Error reference

| HTTP | `status` in body | Meaning | FinAlly handling |
|---|---|---|---|
| 401 | `ERROR` / `NOT_AUTHORIZED` | Bad or revoked key | Log an error at startup; keep the app running; prices stay empty. Optionally fall back to the simulator (see MARKET_INTERFACE.md §7) |
| 403 | `NOT_AUTHORIZED` | Plan does not include the endpoint | Switch to EOD mode |
| 404 | `NOT_FOUND` | Unknown ticker (single-ticker endpoints) | `UnknownTickerError` |
| 429 | `ERROR` | Rate limit (free: 5/min) | Back off; never tighten the loop |
| 5xx | — | Server problem; the client already retried 3× | Log, retry next cycle |
| 200, empty `results` | `OK`, `resultsCount: 0` | Holiday/weekend (grouped), unknown ticker (prev close) | Treat as "no data" |

---

## 9. Corrections to the archived doc and the current code

The current `backend/app/market/massive_client.py` follows the archived doc and has these problems. They are listed here for the implementing agent; MARKET_INTERFACE.md §8 has the fix list.

1. **`day.previous_close` does not exist.** The snapshot `day` is an `Agg` (`o/h/l/c/v/vw`). The previous close is `prev_day.close` (`prevDay.c`). PLAN.md §6 asked for this to be verified, and `prev_day.close` is the correct field.
2. **`last_trade.timestamp` does not exist** in the `LastTrade` model. The field is `sip_timestamp`, and it is in **nanoseconds**, so dividing by 1000 is wrong. The current code's `snap.last_trade.timestamp` raises `AttributeError` and silently skips every ticker.
3. **`last_trade` is `None` on Starter**, which leaves the current code with no prices on that plan. Use the fallback chain in §5.
4. **Free keys cannot call snapshots.** The current poller logs an error every cycle and never produces a price. An EOD mode is needed (§4, §7.2).
5. Unknown tickers are dropped silently by `get_snapshot_all`. Validate on add with the single-ticker snapshot (paid) or the EOD universe (free).
