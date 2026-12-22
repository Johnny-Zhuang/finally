"""REST endpoints for the portfolio, the watchlist and the health check."""

from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel

from app.services import TradingService
from db import Database


class TradeRequest(BaseModel):
    ticker: str
    quantity: float
    side: str


class WatchlistRequest(BaseModel):
    ticker: str


def create_api_router(db: Database, trading: TradingService) -> APIRouter:
    """All handlers are async so they run on the event loop, never half way through a trade."""
    router = APIRouter(prefix="/api")

    @router.get("/health")
    async def health() -> dict:
        return {"status": "ok"}

    @router.get("/portfolio")
    async def get_portfolio() -> dict:
        return trading.get_portfolio()

    @router.post("/portfolio/trade")
    async def trade(request: TradeRequest) -> dict:
        return await trading.execute_trade(request.ticker, request.side, request.quantity)

    @router.get("/portfolio/history")
    async def get_history() -> dict:
        return {"snapshots": db.get_snapshots()}

    @router.get("/portfolio/trades")
    async def get_trades() -> dict:
        return {"trades": db.get_trades()}

    @router.post("/portfolio/reset")
    async def reset() -> dict:
        return await trading.reset()

    @router.get("/watchlist")
    async def get_watchlist() -> dict:
        return {"tickers": trading.get_watchlist()}

    @router.post("/watchlist", status_code=201)
    async def add_to_watchlist(request: WatchlistRequest) -> dict:
        return await trading.add_to_watchlist(request.ticker)

    @router.delete("/watchlist/{ticker}")
    async def remove_from_watchlist(ticker: str) -> dict:
        await trading.remove_from_watchlist(ticker)
        return {"ticker": ticker.strip().upper()}

    return router
