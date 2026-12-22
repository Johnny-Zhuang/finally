"""Trading rules: everything that changes or values the portfolio goes through here."""

from __future__ import annotations

import asyncio
import logging
import math

from app.market import MarketDataSource, PriceCache, UnknownTickerError
from db import Database

logger = logging.getLogger(__name__)

QUANTITY_TOLERANCE = 1e-9


class AppError(Exception):
    """A request that cannot be fulfilled; `message` is shown to the user."""

    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


class TradingService:
    """Portfolio, trades and watchlist, for manual and AI actions alike.

    Keeps the market data source tracking exactly watchlist ∪ open positions.
    """

    def __init__(self, db: Database, cache: PriceCache, source: MarketDataSource) -> None:
        self._db = db
        self._cache = cache
        self._source = source
        self._lock = asyncio.Lock()  # Serialises mutations

    async def execute_trade(self, ticker: str, side: str, quantity: float) -> dict:
        ticker = _normalize(ticker)
        if side not in ("buy", "sell"):
            raise AppError("Side must be 'buy' or 'sell'")
        if not math.isfinite(quantity) or quantity <= 0:
            raise AppError("Quantity must be greater than 0")

        async with self._lock:
            await self._track(ticker)
            try:
                result = self._fill(ticker, side, quantity)
            finally:
                # Covers both a rejected trade and a position that was sold out
                await self._untrack_if_unused(ticker)
            self.record_snapshot()
            return result

    def get_portfolio(self) -> dict:
        cash = self._db.get_cash()
        positions = []
        positions_value = 0.0
        unrealized_pnl = 0.0
        for row in self._db.get_positions():
            quantity, avg_cost = row["quantity"], row["avg_cost"]
            price = self._cache.get_price(row["ticker"])
            if price is None:
                price = avg_cost
            value = quantity * price
            pnl = quantity * (price - avg_cost)
            positions_value += value
            unrealized_pnl += pnl
            positions.append(
                {
                    "ticker": row["ticker"],
                    "quantity": quantity,
                    "avg_cost": round(avg_cost, 4),
                    "current_price": round(price, 4),
                    "market_value": round(value, 2),
                    "unrealized_pnl": round(pnl, 2),
                    "unrealized_pnl_percent": round((price - avg_cost) / avg_cost * 100, 4),
                }
            )
        return {
            "cash_balance": round(cash, 2),
            "positions_value": round(positions_value, 2),
            "total_value": round(cash + positions_value, 2),
            "unrealized_pnl": round(unrealized_pnl, 2),
            "positions": positions,
        }

    def get_watchlist(self) -> list[dict]:
        return [self._watchlist_entry(row) for row in self._db.get_watchlist()]

    async def add_to_watchlist(self, ticker: str) -> dict:
        ticker = _normalize(ticker)
        async with self._lock:
            if self._is_watched(ticker):
                raise AppError(f"{ticker} is already on the watchlist")
            await self._track(ticker)
            return self._watchlist_entry(self._db.add_to_watchlist(ticker))

    async def remove_from_watchlist(self, ticker: str) -> None:
        ticker = _normalize(ticker)
        async with self._lock:
            if not self._db.remove_from_watchlist(ticker):
                raise AppError(f"{ticker} is not on the watchlist", 404)
            await self._untrack_if_unused(ticker)

    def record_snapshot(self) -> None:
        self._db.add_snapshot(self.get_portfolio()["total_value"])

    async def reset(self) -> dict:
        async with self._lock:
            self._db.reset()
            for ticker in self._source.get_tickers():
                await self._untrack_if_unused(ticker)
            for row in self._db.get_watchlist():
                try:
                    await self._track(row["ticker"])
                except AppError as e:
                    # Massive could not price it right now; the reset itself still stands
                    logger.warning("Reset: %s not tracked: %s", row["ticker"], e.message)
            self.record_snapshot()
            return self.get_portfolio()

    def _fill(self, ticker: str, side: str, quantity: float) -> dict:
        """Validate and book a trade at the current cached price."""
        price = self._cache.get_price(ticker)
        if not price:
            raise AppError(f"No price available for {ticker}")

        cash = self._db.get_cash()
        position = self._db.get_position(ticker)
        held = position["quantity"] if position else 0.0
        avg_cost = position["avg_cost"] if position else 0.0
        amount = quantity * price

        if side == "buy":
            if amount > cash:
                raise AppError("Insufficient cash")
            new_cash = cash - amount
            new_quantity = held + quantity
            avg_cost += (price - avg_cost) * quantity / new_quantity  # Weighted average
        else:
            if position is None or quantity > held + QUANTITY_TOLERANCE:
                raise AppError("Insufficient shares")
            new_cash = cash + amount
            new_quantity = held - quantity
            if new_quantity < QUANTITY_TOLERANCE:
                new_quantity = 0.0

        trade = self._db.apply_trade(
            ticker, side, quantity, price, new_cash, new_quantity, avg_cost
        )
        return {"trade": trade, "cash_balance": round(new_cash, 2)}

    async def _track(self, ticker: str) -> None:
        if ticker in self._source.get_tickers():
            return
        try:
            await self._source.add_ticker(ticker)
        except UnknownTickerError as e:
            raise AppError(str(e)) from e

    async def _untrack_if_unused(self, ticker: str) -> None:
        if not self._is_watched(ticker) and self._db.get_position(ticker) is None:
            await self._source.remove_ticker(ticker)

    def _is_watched(self, ticker: str) -> bool:
        return any(row["ticker"] == ticker for row in self._db.get_watchlist())

    def _watchlist_entry(self, row: dict) -> dict:
        update = self._cache.get(row["ticker"])
        return {
            "ticker": row["ticker"],
            "price": update.price if update else None,
            "open_price": update.open_price if update else None,
            "day_change_percent": update.day_change_percent if update else None,
            "added_at": row["added_at"],
        }


def _normalize(ticker: str) -> str:
    return ticker.strip().upper()
