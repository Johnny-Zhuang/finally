"""Massive (Polygon.io) API client for real market data."""

from __future__ import annotations

import asyncio
import logging
import math

from massive import RESTClient
from massive.rest.models import SnapshotMarketType

from .cache import PriceCache
from .interface import MarketDataSource, UnknownTickerError

logger = logging.getLogger(__name__)


class MassiveDataSource(MarketDataSource):
    """MarketDataSource backed by the Massive (Polygon.io) REST API.

    Polls GET /v2/snapshot/locale/us/markets/stocks/tickers for all watched
    tickers in a single API call, then writes results to the PriceCache.

    Rate limits:
      - Free tier: 5 req/min → poll every 15s (default)
      - Paid tiers: higher limits → poll every 2-5s
    """

    def __init__(
        self,
        api_key: str,
        price_cache: PriceCache,
        poll_interval: float = 15.0,
    ) -> None:
        self._api_key = api_key
        self._cache = price_cache
        self._interval = poll_interval
        self._tickers: list[str] = []
        self._task: asyncio.Task | None = None
        self._client: RESTClient | None = None

    async def start(self, tickers: list[str]) -> None:
        self._client = RESTClient(api_key=self._api_key)
        self._tickers = list(tickers)

        # Do an immediate first poll so the cache has data right away
        await self._poll_once()

        self._task = asyncio.create_task(self._poll_loop(), name="massive-poller")
        logger.info(
            "Massive poller started: %d tickers, %.1fs interval",
            len(tickers),
            self._interval,
        )

    async def stop(self) -> None:
        if self._task and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        self._task = None
        self._client = None
        logger.info("Massive poller stopped")

    async def is_known_ticker(self, ticker: str) -> bool:
        """Validate by fetching a single-ticker snapshot (writes it to the cache)."""
        ticker = ticker.upper().strip()
        if not self._client:
            return False
        return await self._fetch_and_cache(ticker)

    async def add_ticker(self, ticker: str) -> None:
        """Add a ticker after an immediate snapshot fetch validates it.

        Raises UnknownTickerError if the snapshot has no valid price. Before
        start() (no client) the ticker is simply queued for the first poll.
        """
        ticker = ticker.upper().strip()
        if ticker in self._tickers:
            return
        if self._client is not None and not await self._fetch_and_cache(ticker):
            raise UnknownTickerError(ticker)
        self._tickers.append(ticker)
        logger.info("Massive: added ticker %s", ticker)

    async def remove_ticker(self, ticker: str) -> None:
        ticker = ticker.upper().strip()
        self._tickers = [t for t in self._tickers if t != ticker]
        self._cache.remove(ticker)
        logger.info("Massive: removed ticker %s", ticker)

    def get_tickers(self) -> list[str]:
        return list(self._tickers)

    # --- Internal ---

    async def _poll_loop(self) -> None:
        """Poll on interval. First poll already happened in start()."""
        while True:
            await asyncio.sleep(self._interval)
            await self._poll_once()

    async def _poll_once(self) -> None:
        """Execute one poll cycle: fetch snapshots, update cache."""
        if not self._tickers or not self._client:
            return

        try:
            # The Massive RESTClient is synchronous — run in a thread to
            # avoid blocking the event loop.
            snapshots = await asyncio.to_thread(self._fetch_snapshots)
            processed = 0
            for snap in snapshots:
                try:
                    if snap.ticker not in self._tickers:
                        continue  # Removed while the request was in flight
                    if self._write_snapshot(snap):
                        processed += 1
                except (AttributeError, TypeError) as e:
                    logger.warning(
                        "Skipping snapshot for %s: %s",
                        getattr(snap, "ticker", "???"),
                        e,
                    )
            logger.debug("Massive poll: updated %d/%d tickers", processed, len(self._tickers))

        except Exception as e:
            logger.error("Massive poll failed: %s", e)
            # Don't re-raise — the loop will retry on the next interval.
            # Common failures: 401 (bad key), 429 (rate limit), network errors.

    async def _fetch_and_cache(self, ticker: str) -> bool:
        """Fetch one ticker's snapshot and write it to the cache. False if invalid."""
        try:
            snap = await asyncio.to_thread(self._fetch_single, ticker)
            return self._write_snapshot(snap)
        except Exception as e:
            logger.warning("Massive: validation fetch failed for %s: %s", ticker, e)
            return False

    def _write_snapshot(self, snap) -> bool:
        """Write a snapshot into the cache. Returns False if it has no valid price."""
        price = snap.last_trade.price
        if not _is_valid_price(price):
            return False
        # Massive timestamps are Unix milliseconds → convert to seconds
        timestamp = snap.last_trade.timestamp / 1000.0
        open_price = None
        prev_day = getattr(snap, "prev_day", None)
        prev_close = getattr(prev_day, "close", None)
        if _is_valid_price(prev_close):
            open_price = prev_close
        self._cache.update(
            ticker=snap.ticker, price=price, timestamp=timestamp, open_price=open_price
        )
        return True

    def _fetch_single(self, ticker: str):
        """Synchronous single-ticker snapshot. Runs in a thread."""
        return self._client.get_snapshot_ticker(SnapshotMarketType.STOCKS, ticker)

    def _fetch_snapshots(self) -> list:
        """Synchronous call to the Massive REST API. Runs in a thread."""
        return self._client.get_snapshot_all(
            market_type=SnapshotMarketType.STOCKS,
            tickers=self._tickers,
        )


def _is_valid_price(value) -> bool:
    return isinstance(value, (int, float)) and math.isfinite(value) and value > 0
