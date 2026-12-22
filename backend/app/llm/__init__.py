"""LLM chat assistant: POST /api/chat."""

from .router import create_chat_router

__all__ = ["create_chat_router"]
