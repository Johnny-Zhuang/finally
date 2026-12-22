"""TradingService against a real database and a real, frozen simulator."""

import asyncio

import pytest

from app.market import PriceCache
from app.market.simulator import SimulatorDataSource
from app.services import AppError, TradingService
from db import DEFAULT_TICKERS, Database


class Env:
    def __init__(self, db, cache, source):
        self.db, self.cache, self.source = db, cache, source
        self.trading = TradingService(db, cache, source)

    @property
    def tracked(self):
        return set(self.source.get_tickers())

    async def rejects(self, message, *trade):
        with pytest.raises(AppError) as error:
            await self.trading.execute_trade(*trade)
        assert (error.value.message, error.value.status_code) == (message, 400)


@pytest.fixture
async def env(tmp_path):
    db = Database(tmp_path / "test.db")
    db.initialize()
    cache = PriceCache()
    source = SimulatorDataSource(cache, update_interval=3600, event_probability=0)
    await source.start(DEFAULT_TICKERS)
    await asyncio.sleep(0)  # Let the only simulation step happen before prices are set
    cache.update("AAPL", 100.0)
    yield Env(db, cache, source)
    await source.stop()
    db.close()


async def test_buy_updates_cash_position_trades_and_snapshot(env):
    result = await env.trading.execute_trade(" aapl ", "buy", 2.5)

    assert result["cash_balance"] == 9750.0
    assert result["trade"].keys() == {"id", "ticker", "side", "quantity", "price", "executed_at"}
    assert (result["trade"]["ticker"], result["trade"]["price"]) == ("AAPL", 100.0)
    assert env.db.get_position("AAPL")["quantity"] == 2.5
    assert env.db.get_trades() == [result["trade"]]
    assert [s["total_value"] for s in env.db.get_snapshots()] == [10000.0]


async def test_avg_cost_is_weighted_on_buys_and_unchanged_on_sells(env):
    await env.trading.execute_trade("AAPL", "buy", 10)
    env.cache.update("AAPL", 130.0)
    await env.trading.execute_trade("AAPL", "buy", 5)
    assert env.db.get_position("AAPL")["avg_cost"] == pytest.approx(110.0)

    env.cache.update("AAPL", 90.0)  # At a loss
    result = await env.trading.execute_trade("AAPL", "sell", 5)
    position = env.db.get_position("AAPL")
    assert position["avg_cost"] == pytest.approx(110.0)
    assert position["quantity"] == 10
    assert result["cash_balance"] == 10000 - 1000 - 650 + 450


async def test_portfolio_valuation(env):
    await env.trading.execute_trade("AAPL", "buy", 10)
    env.cache.update("AAPL", 101.5)
    assert env.trading.get_portfolio() == {
        "cash_balance": 9000.0,
        "positions_value": 1015.0,
        "total_value": 10015.0,
        "unrealized_pnl": 15.0,
        "positions": [
            {
                "ticker": "AAPL",
                "quantity": 10,
                "avg_cost": 100.0,
                "current_price": 101.5,
                "market_value": 1015.0,
                "unrealized_pnl": 15.0,
                "unrealized_pnl_percent": 1.5,
            }
        ],
    }


async def test_position_without_price_is_valued_at_cost(env):
    await env.trading.execute_trade("AAPL", "buy", 10)
    env.cache.remove("AAPL")
    portfolio = env.trading.get_portfolio()
    assert portfolio["total_value"] == 10000.0
    assert portfolio["positions"][0]["current_price"] == 100.0


async def test_selling_everything_deletes_the_position_despite_float_dust(env):
    for _ in range(3):
        await env.trading.execute_trade("AAPL", "buy", 0.1)
    await env.trading.execute_trade("AAPL", "sell", 0.3)
    assert env.db.get_position("AAPL") is None
    assert "AAPL" in env.tracked  # Still on the watchlist


@pytest.mark.parametrize("quantity", [0, -1, float("nan"), float("inf")])
async def test_invalid_quantity(env, quantity):
    await env.rejects("Quantity must be greater than 0", "AAPL", "buy", quantity)


async def test_rejected_trades_change_nothing(env):
    await env.rejects("Side must be 'buy' or 'sell'", "AAPL", "hold", 1)
    await env.rejects("Insufficient cash", "AAPL", "buy", 100.01)
    await env.rejects("Insufficient shares", "AAPL", "sell", 1e-10)
    await env.rejects("Unknown ticker: XYZQ", "xyzq", "buy", 1)
    env.cache.remove("MSFT")
    await env.rejects("No price available for MSFT", "MSFT", "buy", 1)

    assert env.db.get_cash() == 10000.0
    assert env.db.get_trades() == env.db.get_positions() == env.db.get_snapshots() == []


async def test_selling_more_than_owned(env):
    await env.trading.execute_trade("AAPL", "buy", 1)
    await env.rejects("Insufficient shares", "AAPL", "sell", 1.001)


async def test_can_spend_all_cash(env):
    result = await env.trading.execute_trade("AAPL", "buy", 100)
    assert result["cash_balance"] == 0.0


async def test_unwatched_ticker_is_tracked_only_while_held(env):
    await env.trading.execute_trade("PYPL", "buy", 1)
    assert "PYPL" in env.tracked
    assert "PYPL" not in [e["ticker"] for e in env.trading.get_watchlist()]

    await env.trading.execute_trade("PYPL", "sell", 1)
    assert "PYPL" not in env.tracked
    assert env.cache.get("PYPL") is None


async def test_rejected_trade_does_not_leave_ticker_tracked(env):
    await env.rejects("Insufficient cash", "PYPL", "buy", 1e6)
    await env.rejects("Insufficient shares", "PYPL", "sell", 1)
    assert env.tracked == set(DEFAULT_TICKERS)


async def test_unwatching_a_held_ticker_keeps_it_tracked_until_sold(env):
    await env.trading.execute_trade("AAPL", "buy", 1)
    await env.trading.remove_from_watchlist("aapl")
    assert "AAPL" in env.tracked
    await env.trading.execute_trade("AAPL", "sell", 1)
    assert "AAPL" not in env.tracked


async def test_watchlist_add_and_remove(env):
    entry = await env.trading.add_to_watchlist(" pypl ")
    assert entry["ticker"] == "PYPL"
    assert entry["price"] == entry["open_price"] > 0
    assert entry["day_change_percent"] == 0
    assert env.trading.get_watchlist()[-1] == entry

    with pytest.raises(AppError, match="PYPL is already on the watchlist"):
        await env.trading.add_to_watchlist("PYPL")
    with pytest.raises(AppError, match="Unknown ticker: XYZQ"):
        await env.trading.add_to_watchlist("XYZQ")

    await env.trading.remove_from_watchlist("PYPL")
    assert env.tracked == set(DEFAULT_TICKERS)
    with pytest.raises(AppError) as error:
        await env.trading.remove_from_watchlist("PYPL")
    assert error.value.status_code == 404


async def test_watchlist_entry_without_price_is_null(env):
    env.cache.remove("AAPL")
    entry = env.trading.get_watchlist()[0]
    assert (entry["price"], entry["open_price"], entry["day_change_percent"]) == (None, None, None)


async def test_concurrent_trades_cannot_double_spend(env):
    """PYPL needs an awaited add_ticker, which is where trades could interleave."""
    add_ticker = env.source.add_ticker

    async def slow_add(ticker):
        await asyncio.sleep(0.01)
        await add_ticker(ticker)
        env.cache.update("PYPL", 100.0)

    env.source.add_ticker = slow_add
    results = await asyncio.gather(
        *(env.trading.execute_trade("PYPL", "buy", 60) for _ in range(5)), return_exceptions=True
    )
    assert sum(isinstance(r, dict) for r in results) == 1
    assert {r.message for r in results if isinstance(r, AppError)} == {"Insufficient cash"}
    assert env.db.get_cash() == 4000.0
    assert env.db.get_position("PYPL")["quantity"] == 60


async def test_reset_restores_everything_and_resyncs_tickers(env):
    await env.trading.execute_trade("PYPL", "buy", 1)
    await env.trading.add_to_watchlist("AMD")
    await env.trading.remove_from_watchlist("NFLX")
    env.db.add_chat_message("user", "hello")

    portfolio = await env.trading.reset()

    assert portfolio["cash_balance"] == portfolio["total_value"] == 10000.0
    assert portfolio["positions"] == env.db.get_trades() == env.db.get_chat_messages() == []
    assert [e["ticker"] for e in env.trading.get_watchlist()] == DEFAULT_TICKERS
    assert all(e["price"] for e in env.trading.get_watchlist())
    assert env.tracked == set(DEFAULT_TICKERS)
    assert len(env.db.get_snapshots()) == 1
