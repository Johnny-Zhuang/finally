"""The /api/chat endpoint."""

from fastapi import APIRouter

from app.services import TradingService
from db import Database

from .actions import execute_actions
from .client import generate_reply
from .models import ChatRequest
from .prompt import build_messages

HISTORY_LIMIT = 20


def create_chat_router(db: Database, trading: TradingService) -> APIRouter:
    router = APIRouter(prefix="/api", tags=["chat"])

    @router.post("/chat")
    async def chat(request: ChatRequest) -> dict:
        messages = build_messages(
            trading.get_portfolio(),
            trading.get_watchlist(),
            db.get_chat_messages(limit=HISTORY_LIMIT),
            request.message,
        )
        reply = await generate_reply(messages)
        results = await execute_actions(trading, reply)

        has_actions = bool(results["trades"] or results["watchlist_changes"])
        db.add_chat_message("user", request.message)
        db.add_chat_message("assistant", reply.message, results if has_actions else None)
        return {"message": reply.message, **results}

    return router
