"""Tests for the expanded ticker universe and known-ticker validation."""

import pytest

from app.market import UnknownTickerError
from app.market.cache import PriceCache
from app.market.seed_prices import (
    CORRELATION_GROUPS,
    SEED_PRICES,
    TICKER_PARAMS,
    is_known_ticker,
)
from app.market.simulator import GBMSimulator, SimulatorDataSource

DEFAULTS = ["AAPL", "GOOGL", "MSFT", "AMZN", "TSLA", "NVDA", "META", "JPM", "V", "NFLX"]


def test_universe_size_and_defaults():
    assert len(SEED_PRICES) >= 45
    for t in DEFAULTS + ["PYPL", "AMD", "INTC", "ORCL", "CRM", "ADBE", "DIS", "KO", "PEP",
                         "WMT", "JNJ", "PFE", "XOM", "CVX", "BAC", "GS", "MA", "UBER", "SHOP"]:
        assert t in SEED_PRICES


def test_params_cover_every_seed_ticker():
    assert set(TICKER_PARAMS) == set(SEED_PRICES)
    for p in TICKER_PARAMS.values():
        assert p["sigma"] > 0


def test_every_ticker_has_one_correlation_group():
    for t in SEED_PRICES:
        assert sum(t in g for g in CORRELATION_GROUPS.values()) == 1


def test_is_known_ticker():
    assert is_known_ticker("AAPL")
    assert is_known_ticker(" pypl ")
    assert not is_known_ticker("XYZQ")


def test_full_universe_cholesky_is_valid():
    sim = GBMSimulator(list(SEED_PRICES))
    prices = sim.step()
    assert set(prices) == set(SEED_PRICES)
    assert all(p > 0 for p in prices.values())


@pytest.mark.asyncio
class TestSimulatorValidation:
    async def test_is_known_ticker(self):
        source = SimulatorDataSource(PriceCache())
        assert await source.is_known_ticker("PYPL")
        assert not await source.is_known_ticker("XYZQ")

    async def test_add_unknown_rejected(self):
        source = SimulatorDataSource(PriceCache())
        await source.start(["AAPL"])
        try:
            with pytest.raises(UnknownTickerError, match="Unknown ticker: XYZQ"):
                await source.add_ticker("xyzq")
            assert "XYZQ" not in source.get_tickers()
        finally:
            await source.stop()

    async def test_add_known_has_immediate_price_and_open(self):
        cache = PriceCache()
        source = SimulatorDataSource(cache)
        await source.start(["AAPL"])
        try:
            await source.add_ticker("pypl")
            u = cache.get("PYPL")
            assert u is not None
            assert u.open_price == SEED_PRICES["PYPL"]
        finally:
            await source.stop()

    async def test_start_seeds_open_price(self):
        cache = PriceCache()
        source = SimulatorDataSource(cache)
        await source.start(["AAPL"])
        try:
            assert cache.get("AAPL").open_price == SEED_PRICES["AAPL"]
        finally:
            await source.stop()
