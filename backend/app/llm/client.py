"""Gets the assistant's reply from the LLM, or from the deterministic mock."""

import asyncio
import logging
import os

from .models import LLMReply, TradeAction

logger = logging.getLogger(__name__)

MODEL = "openrouter/openai/gpt-oss-120b"
EXTRA_BODY = {"provider": {"order": ["cerebras"]}}
TIMEOUT_SECONDS = 45
# Covers reasoning plus the reply. Without a cap, OpenRouter checks the account's credit against the
# model's maximum output, and skips providers whose worst-case cost exceeds it.
MAX_TOKENS = 4000

NOT_CONFIGURED_MESSAGE = (
    "Chat is not configured yet. Set OPENROUTER_API_KEY in the .env file and restart the app "
    "to talk to me. Everything else works without it."
)
UNAVAILABLE_MESSAGE = "Sorry, I couldn't reach the AI service just now. Please try again."


async def generate_reply(messages: list[dict]) -> LLMReply:
    """Reply to a prompt whose last message is the user's. Failures become a friendly reply."""
    if os.getenv("LLM_MOCK", "").strip().lower() == "true":
        return mock_reply(messages[-1]["content"])
    if not os.getenv("OPENROUTER_API_KEY", "").strip():
        return LLMReply(message=NOT_CONFIGURED_MESSAGE)
    try:
        # wait_for bounds the total time; the client's own timeout applies per attempt.
        content = await asyncio.wait_for(asyncio.to_thread(call_llm, messages), TIMEOUT_SECONDS)
        return LLMReply.model_validate_json(content)
    except Exception as exc:
        logger.warning("LLM call failed: %s: %s", type(exc).__name__, exc)
        return LLMReply(message=UNAVAILABLE_MESSAGE)


def call_llm(messages: list[dict]) -> str:
    """Blocking LLM call; returns the raw JSON text."""
    # Importing litellm takes over a second and by default downloads a price list,
    # so import it on first use, with the bundled list.
    os.environ.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")
    from litellm import completion

    response = completion(
        model=MODEL,
        messages=messages,
        response_format=LLMReply,
        reasoning_effort="low",
        extra_body=EXTRA_BODY,
        max_tokens=MAX_TOKENS,
        timeout=TIMEOUT_SECONDS,
    )
    return response.choices[0].message.content


def mock_reply(user_message: str) -> LLMReply:
    """Deterministic keyword replies for tests (LLM_MOCK=true)."""
    text = user_message.lower()
    if "buy" in text:
        return LLMReply(
            message="Mock: buying 1 share of AAPL.",
            trades=[TradeAction(ticker="AAPL", side="buy", quantity=1)],
        )
    if "sell" in text:
        return LLMReply(
            message="Mock: selling 1 share of AAPL.",
            trades=[TradeAction(ticker="AAPL", side="sell", quantity=1)],
        )
    return LLMReply(message="Mock: this is a test response.")
