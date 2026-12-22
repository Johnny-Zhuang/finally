"""Executes the actions in an LLM reply. Each one succeeds or fails on its own."""

from app.services import AppError, TradingService

from .models import LLMReply, TradeAction, WatchlistAction


async def execute_actions(trading: TradingService, reply: LLMReply) -> dict:
    """Run watchlist changes, then trades; returns both result lists in the API shape."""
    watchlist_changes = [await _change_watchlist(trading, c) for c in reply.watchlist_changes]
    trades = [await _trade(trading, t) for t in reply.trades]
    return {"trades": trades, "watchlist_changes": watchlist_changes}


async def _change_watchlist(trading: TradingService, change: WatchlistAction) -> dict:
    result = {**change.model_dump(), "status": "executed", "error": None}
    try:
        if change.action == "add":
            await trading.add_to_watchlist(change.ticker)
        elif change.action == "remove":
            await trading.remove_from_watchlist(change.ticker)
        else:
            raise AppError(f"Unknown watchlist action: {change.action}")
    except AppError as exc:
        result.update(status="failed", error=exc.message)
    return result


async def _trade(trading: TradingService, trade: TradeAction) -> dict:
    result = {**trade.model_dump(), "price": None, "status": "executed", "error": None}
    try:
        if trade.ticker not in {entry["ticker"] for entry in trading.get_watchlist()}:
            await trading.add_to_watchlist(trade.ticker)
        executed = await trading.execute_trade(trade.ticker, trade.side, trade.quantity)
        result["price"] = executed["trade"]["price"]
    except AppError as exc:
        result.update(status="failed", error=exc.message)
    return result
