"""Request model and the structured output the LLM must return."""

from typing import Annotated

from pydantic import BaseModel, Field, StringConstraints

Ticker = Annotated[str, StringConstraints(strip_whitespace=True, to_upper=True)]


class ChatRequest(BaseModel):
    message: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


# `side` and `action` are enums in the schema sent to the LLM but plain strings when parsing,
# so a bad value fails that one action instead of the whole reply.


class TradeAction(BaseModel):
    ticker: Ticker
    side: str = Field(json_schema_extra={"enum": ["buy", "sell"]})
    quantity: float = Field(allow_inf_nan=False)


class WatchlistAction(BaseModel):
    ticker: Ticker
    action: str = Field(json_schema_extra={"enum": ["add", "remove"]})


class LLMReply(BaseModel):
    message: str
    trades: list[TradeAction] = []
    watchlist_changes: list[WatchlistAction] = []
