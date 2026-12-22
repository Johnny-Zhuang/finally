"""Tests for MassiveDataSource (mocked)."""

from unittest.mock import MagicMock, patch

import pytest

from app.market.cache import PriceCache
from app.market.interface import UnknownTickerError
from app.market.massive_client import MassiveDataSource


def _make_snapshot(ticker: str, price: float, timestamp_ms: int) -> MagicMock:
    """Create a mock Massive snapshot object."""
    snap = MagicMock()
    snap.ticker = ticker
    snap.last_trade = MagicMock()
    snap.last_trade.price = price
    snap.last_trade.timestamp = timestamp_ms
    return snap


@pytest.mark.asyncio
class TestMassiveDataSource:
    """Unit tests for MassiveDataSource with mocked API."""

    async def test_poll_updates_cache(self):
        """Test that polling updates the cache."""
        cache = PriceCache()
        source = MassiveDataSource(
            api_key="test-key",
            price_cache=cache,
            poll_interval=60.0,  # Long interval so the loop doesn't auto-poll
        )
        source._tickers = ["AAPL", "GOOGL"]
        source._client = MagicMock()  # Satisfy the _poll_once guard

        mock_snapshots = [
            _make_snapshot("AAPL", 190.50, 1707580800000),
            _make_snapshot("GOOGL", 175.25, 1707580800000),
        ]

        with patch.object(source, "_fetch_snapshots", return_value=mock_snapshots):
            await source._poll_once()

        assert cache.get_price("AAPL") == 190.50
        assert cache.get_price("GOOGL") == 175.25

    async def test_malformed_snapshot_skipped(self):
        """Test that malformed snapshots are skipped gracefully."""
        cache = PriceCache()
        source = MassiveDataSource(
            api_key="test-key",
            price_cache=cache,
            poll_interval=60.0,
        )
        source._tickers = ["AAPL", "BAD"]
        source._client = MagicMock()  # Satisfy the _poll_once guard

        good_snap = _make_snapshot("AAPL", 190.50, 1707580800000)
        bad_snap = MagicMock()
        bad_snap.ticker = "BAD"
        bad_snap.last_trade = None  # Will cause AttributeError

        with patch.object(source, "_fetch_snapshots", return_value=[good_snap, bad_snap]):
            await source._poll_once()

        # Good ticker processed, bad one skipped
        assert cache.get_price("AAPL") == 190.50
        assert cache.get_price("BAD") is None

    async def test_api_error_does_not_crash(self):
        """Test that API errors don't crash the poller."""
        cache = PriceCache()
        source = MassiveDataSource(
            api_key="test-key",
            price_cache=cache,
            poll_interval=60.0,
        )
        source._tickers = ["AAPL"]
        source._client = MagicMock()  # Satisfy the _poll_once guard

        with patch.object(source, "_fetch_snapshots", side_effect=Exception("network error")):
            await source._poll_once()  # Should not raise

        assert cache.get_price("AAPL") is None  # No update happened

    async def test_timestamp_conversion(self):
        """Test that timestamps are converted from milliseconds to seconds."""
        cache = PriceCache()
        source = MassiveDataSource(
            api_key="test-key",
            price_cache=cache,
            poll_interval=60.0,
        )
        source._tickers = ["AAPL"]
        source._client = MagicMock()  # Satisfy the _poll_once guard

        mock_snapshots = [_make_snapshot("AAPL", 190.50, 1707580800000)]

        with patch.object(source, "_fetch_snapshots", return_value=mock_snapshots):
            await source._poll_once()

        update = cache.get("AAPL")
        assert update is not None
        assert update.timestamp == 1707580800.0  # Converted to seconds

    async def test_add_ticker(self):
        """Test adding a ticker."""
        cache = PriceCache()
        source = MassiveDataSource(api_key="test-key", price_cache=cache)

        await source.add_ticker("AAPL")
        assert "AAPL" in source.get_tickers()

    async def test_add_ticker_uppercase_normalization(self):
        """Test that tickers are normalized to uppercase."""
        cache = PriceCache()
        source = MassiveDataSource(api_key="test-key", price_cache=cache)

        await source.add_ticker("aapl")
        assert "AAPL" in source.get_tickers()

    async def test_add_ticker_strips_whitespace(self):
        """Test that ticker whitespace is stripped."""
        cache = PriceCache()
        source = MassiveDataSource(api_key="test-key", price_cache=cache)

        await source.add_ticker("  AAPL  ")
        assert "AAPL" in source.get_tickers()

    async def test_remove_ticker(self):
        """Test removing a ticker."""
        cache = PriceCache()
        source = MassiveDataSource(api_key="test-key", price_cache=cache)
        source._tickers = ["AAPL", "GOOGL"]
        cache.update("AAPL", 190.00)

        await source.remove_ticker("AAPL")
        assert "AAPL" not in source.get_tickers()
        assert cache.get("AAPL") is None

    async def test_get_tickers(self):
        """Test getting the list of active tickers."""
        cache = PriceCache()
        source = MassiveDataSource(api_key="test-key", price_cache=cache)
        source._tickers = ["AAPL", "GOOGL"]

        tickers = source.get_tickers()
        assert tickers == ["AAPL", "GOOGL"]

    async def test_empty_tickers_skips_poll(self):
        """Test that polling is skipped when there are no tickers."""
        cache = PriceCache()
        source = MassiveDataSource(api_key="test-key", price_cache=cache)
        source._tickers = []

        # Should not call _fetch_snapshots
        with patch.object(source, "_fetch_snapshots") as mock_fetch:
            await source._poll_once()
            mock_fetch.assert_not_called()

    async def test_stop_is_idempotent(self):
        """Test that stop() can be called multiple times."""
        cache = PriceCache()
        source = MassiveDataSource(api_key="test-key", price_cache=cache)

        await source.stop()
        await source.stop()  # Should not raise

    async def test_stop_cancels_task(self):
        """Test that stop() cancels the polling task."""
        cache = PriceCache()
        source = MassiveDataSource(api_key="test-key", price_cache=cache, poll_interval=10.0)

        # Mock the client and start
        with patch("app.market.massive_client.RESTClient"):
            with patch.object(source, "_fetch_snapshots", return_value=[]):
                await source.start(["AAPL"])

        # Verify task is running
        assert source._task is not None
        assert not source._task.done()

        # Stop and verify task is cancelled
        await source.stop()
        assert source._task is None

    async def test_start_immediate_poll(self):
        """Test that start() does an immediate poll before starting the loop."""
        cache = PriceCache()
        source = MassiveDataSource(api_key="test-key", price_cache=cache, poll_interval=60.0)

        mock_snapshots = [_make_snapshot("AAPL", 190.50, 1707580800000)]

        with patch("app.market.massive_client.RESTClient"):
            with patch.object(source, "_fetch_snapshots", return_value=mock_snapshots):
                await source.start(["AAPL"])

        # Cache should have data immediately from the first poll
        assert cache.get_price("AAPL") == 190.50

        await source.stop()


def _snap(ticker, price, prev_close, ts=1707580800000):
    snap = _make_snapshot(ticker, price, ts)
    snap.prev_day = MagicMock()
    snap.prev_day.close = prev_close
    return snap


@pytest.mark.asyncio
class TestMassiveValidation:
    async def test_poll_sets_open_price_from_prev_close(self):
        cache = PriceCache()
        source = MassiveDataSource(api_key="k", price_cache=cache)
        source._tickers = ["AAPL"]
        source._client = MagicMock()
        with patch.object(source, "_fetch_snapshots", return_value=[_snap("AAPL", 191.0, 190.0)]):
            await source._poll_once()
        u = cache.get("AAPL")
        assert u.open_price == 190.0
        assert u.day_change == 1.0

    async def test_add_ticker_fetches_immediately(self):
        cache = PriceCache()
        source = MassiveDataSource(api_key="k", price_cache=cache)
        source._client = MagicMock()
        with patch.object(source, "_fetch_single", return_value=_snap("PYPL", 65.0, 64.0)):
            await source.add_ticker("pypl")
        assert "PYPL" in source.get_tickers()
        assert cache.get_price("PYPL") == 65.0
        assert cache.get("PYPL").open_price == 64.0

    async def test_add_ticker_rejects_invalid(self):
        from app.market import UnknownTickerError

        cache = PriceCache()
        source = MassiveDataSource(api_key="k", price_cache=cache)
        source._client = MagicMock()
        with patch.object(source, "_fetch_single", side_effect=Exception("404 not found")):
            with pytest.raises(UnknownTickerError, match="Unknown ticker: XYZQ"):
                await source.add_ticker("XYZQ")
        assert "XYZQ" not in source.get_tickers()
        assert cache.get("XYZQ") is None

    async def test_add_ticker_rejects_zero_price(self):
        from app.market import UnknownTickerError

        cache = PriceCache()
        source = MassiveDataSource(api_key="k", price_cache=cache)
        source._client = MagicMock()
        with patch.object(source, "_fetch_single", return_value=_snap("ZZZ", 0, 0)):
            with pytest.raises(UnknownTickerError):
                await source.add_ticker("ZZZ")

    async def test_add_existing_ticker_is_noop(self):
        source = MassiveDataSource(api_key="k", price_cache=PriceCache())
        source._client = MagicMock()
        source._tickers = ["AAPL"]
        with patch.object(source, "_fetch_single") as m:
            await source.add_ticker("AAPL")
        m.assert_not_called()

    async def test_is_known_ticker(self):
        source = MassiveDataSource(api_key="k", price_cache=PriceCache())
        assert not await source.is_known_ticker("AAPL")  # no client yet
        source._client = MagicMock()
        with patch.object(source, "_fetch_single", return_value=_snap("AAPL", 190.0, 189.0)):
            assert await source.is_known_ticker("aapl")
        with patch.object(source, "_fetch_single", side_effect=Exception("nope")):
            assert not await source.is_known_ticker("XYZQ")


async def test_ticker_removed_during_a_poll_does_not_return_to_the_cache():
    cache = PriceCache()
    source = MassiveDataSource(api_key="test-key", price_cache=cache)
    source._client = MagicMock()
    source._tickers = ["AAPL"]
    with patch.object(
        source,
        "_fetch_snapshots",
        return_value=[_make_snapshot("AAPL", 190.0, 1), _make_snapshot("GONE", 5.0, 1)],
    ):
        await source._poll_once()
    assert set(cache.get_all()) == {"AAPL"}


@pytest.mark.parametrize("bad", [float("nan"), float("inf")])
class TestNonFiniteValues:
    """NaN passes a plain `price <= 0` check, so it must be rejected explicitly."""

    @staticmethod
    def _source(snapshot):
        source = MassiveDataSource(api_key="test-key", price_cache=PriceCache())
        source._client = MagicMock()
        source._client.get_snapshot_ticker.return_value = snapshot
        source._client.get_snapshot_all.return_value = [snapshot]
        return source

    async def test_add_rejects_price(self, bad):
        source = self._source(_make_snapshot("AAPL", bad, 1000))
        with pytest.raises(UnknownTickerError):
            await source.add_ticker("AAPL")
        assert source.get_tickers() == []
        assert source._cache.get("AAPL") is None

    async def test_poll_keeps_last_valid_price(self, bad):
        source = self._source(_make_snapshot("AAPL", bad, 1000))
        source._tickers = ["AAPL"]
        source._cache.update("AAPL", 190.0)
        await source._poll_once()
        assert source._cache.get_price("AAPL") == 190.0

    async def test_previous_close_is_treated_as_missing(self, bad):
        snapshot = _make_snapshot("AAPL", 190.0, 1000)
        snapshot.prev_day.close = bad
        source = self._source(snapshot)
        await source.add_ticker("AAPL")
        assert source._cache.get("AAPL").open_price == 190.0
        await source._poll_once()
        assert source._cache.get("AAPL").open_price == 190.0
