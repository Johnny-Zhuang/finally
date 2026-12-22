"""POST /api/chat end to end, except for the LLM call itself."""

import json
import time

import pytest

from app.llm import client as llm_client
from app.llm.client import call_llm as real_call_llm
from app.llm.prompt import build_messages


def watchlist(api) -> list[str]:
    return [entry["ticker"] for entry in api.get("/api/watchlist").json()["tickers"]]


def positions(api) -> dict[str, float]:
    return {p["ticker"]: p["quantity"] for p in api.get("/api/portfolio").json()["positions"]}


def buy(ticker, quantity):
    return {"ticker": ticker, "side": "buy", "quantity": quantity}


class TestReplies:
    def test_message_only(self, chat, llm):
        llm.will_say("Hi there")
        assert chat() == {"message": "Hi there", "trades": [], "watchlist_changes": []}

    def test_executed_actions(self, api, chat, llm):
        llm.will_say(
            "Placing orders",
            trades=[buy("nvda", 2.5)],
            watchlist_changes=[{"ticker": "PYPL", "action": "add"}],
        )
        body = chat()
        [trade] = body["trades"]
        assert trade.pop("price") > 0
        assert trade == {
            "ticker": "NVDA", "side": "buy", "quantity": 2.5, "status": "executed", "error": None,
        }
        assert body["watchlist_changes"] == [
            {"ticker": "PYPL", "action": "add", "status": "executed", "error": None}
        ]
        assert positions(api) == {"NVDA": 2.5}
        assert "PYPL" in watchlist(api)

    @pytest.mark.parametrize("message", ["", "   "])
    def test_blank_message_is_rejected(self, api, llm, message):
        response = api.post("/api/chat", json={"message": message})
        assert response.status_code == 400
        assert "error" in response.json()
        assert llm.prompts == []


class TestActions:
    def test_failures_do_not_stop_other_actions(self, api, chat, llm):
        llm.will_say(
            trades=[
                buy("AAPL", -1),
                buy("AAPL", 1_000_000),
                buy("XYZQ", 1),
                {"ticker": "MSFT", "side": "sell", "quantity": 1},
                {"ticker": "MSFT", "side": "hold", "quantity": 1},
                buy("AAPL", 1),
            ],
            watchlist_changes=[
                {"ticker": "AAPL", "action": "add"},
                {"ticker": "PYPL", "action": "remove"},
                {"ticker": "PYPL", "action": "toggle"},
                {"ticker": "XYZQ", "action": "add"},
                {"ticker": "PYPL", "action": "add"},
            ],
        )
        body = chat()
        assert [t["error"] for t in body["trades"]] == [
            "Quantity must be greater than 0",
            "Insufficient cash",
            "Unknown ticker: XYZQ",
            "Insufficient shares",
            "Side must be 'buy' or 'sell'",
            None,
        ]
        assert [c["error"] for c in body["watchlist_changes"]] == [
            "AAPL is already on the watchlist",
            "PYPL is not on the watchlist",
            "Unknown watchlist action: toggle",
            "Unknown ticker: XYZQ",
            None,
        ]
        for result in body["trades"] + body["watchlist_changes"]:
            assert result["status"] == ("failed" if result["error"] else "executed")
        assert all(t["price"] is None for t in body["trades"] if t["error"])
        assert positions(api) == {"AAPL": 1}
        assert "XYZQ" not in watchlist(api)

    def test_watchlist_changes_run_before_trades(self, api, chat, llm):
        # In the other order the buy would find AAPL watched, and AAPL would end up removed.
        llm.will_say(
            trades=[buy("AAPL", 1)], watchlist_changes=[{"ticker": "AAPL", "action": "remove"}]
        )
        chat()
        assert "AAPL" in watchlist(api)

    def test_trade_adds_unwatched_ticker_to_watchlist(self, api, chat, llm):
        llm.will_say(trades=[buy("KO", 1)])
        body = chat()
        assert body["trades"][0]["status"] == "executed"
        assert body["watchlist_changes"] == []
        assert "KO" in watchlist(api)


class TestFailures:
    @pytest.mark.parametrize(
        "reply",
        [
            None,
            "",
            "not json",
            "{}",
            '{"message": "x", "trades": [{"ticker": "AAPL"}]}',
            '{"message": "x", "trades": [{"ticker": "AAPL", "side": "buy", "quantity": NaN}]}',
        ],
    )
    def test_malformed_reply(self, api, chat, llm, reply):
        llm.reply = reply
        assert chat() == {
            "message": llm_client.UNAVAILABLE_MESSAGE, "trades": [], "watchlist_changes": [],
        }
        assert positions(api) == {}

    def test_reply_truncated_at_the_token_cap(self, api, chat, monkeypatch):
        """A cut-off reply executes nothing, even if it already contains a complete trade."""
        monkeypatch.setenv("LITELLM_LOCAL_MODEL_COST_MAP", "True")  # No download on import
        import litellm

        sent = {}

        def truncated_completion(**kwargs):
            sent.update(kwargs)
            content = '{"message": "Buying", "trades": [{"ticker": "AAPL", "side": "buy", "quantity": 1}, {"tic'
            choice = {"finish_reason": "length", "message": {"role": "assistant", "content": content}}
            return litellm.ModelResponse(choices=[choice])

        monkeypatch.setattr(litellm, "completion", truncated_completion)
        monkeypatch.setattr(llm_client, "call_llm", real_call_llm)
        assert chat() == {
            "message": llm_client.UNAVAILABLE_MESSAGE, "trades": [], "watchlist_changes": [],
        }
        assert sent["max_tokens"] == llm_client.MAX_TOKENS
        assert positions(api) == {}

    def test_llm_error(self, chat, llm):
        llm.error = RuntimeError("connection failed")
        assert chat()["message"] == llm_client.UNAVAILABLE_MESSAGE

    def test_timeout(self, chat, monkeypatch):
        monkeypatch.setattr(llm_client, "TIMEOUT_SECONDS", 0.05)
        monkeypatch.setattr(llm_client, "call_llm", lambda messages: time.sleep(0.3))
        assert chat()["message"] == llm_client.UNAVAILABLE_MESSAGE

    def test_missing_api_key(self, chat, llm, monkeypatch):
        monkeypatch.setenv("OPENROUTER_API_KEY", "")
        assert chat() == {
            "message": llm_client.NOT_CONFIGURED_MESSAGE, "trades": [], "watchlist_changes": [],
        }
        assert llm.prompts == []


class TestPrompt:
    def test_contains_live_portfolio_and_watchlist(self, api, chat, llm):
        api.post("/api/portfolio/trade", json=buy("TSLA", 3))
        api.post("/api/watchlist", json={"ticker": "DIS"})
        chat("How am I doing?")
        _, context, user = llm.prompts[-1]
        assert context["role"] == "system"
        assert '"ticker": "TSLA", "quantity": 3' in context["content"]
        assert '"ticker": "DIS", "price": ' in context["content"]
        assert user == {"role": "user", "content": "How am I doing?"}

    def test_contains_portfolio_weights(self):
        portfolio = {
            "cash_balance": 6000.0,
            "total_value": 10000.0,
            "positions": [{"ticker": "NVDA", "market_value": 4000.0}],
        }
        [_, context, _] = build_messages(portfolio, [], [], "hi")
        assert '{"cash": 60.0, "NVDA": 40.0}' in context["content"]

    def test_history_includes_action_results(self, chat, llm):
        llm.will_say(
            "Placing orders",
            trades=[buy("AAPL", 1_000_000), buy("AAPL", 1)],
            watchlist_changes=[{"ticker": "PYPL", "action": "add"}],
        )
        price = chat("first")["trades"][1]["price"]
        chat("second")
        *history, context, user = llm.prompts[-1][1:]
        # Live data comes after the history, so past trades are not mistaken for pending ones
        assert "already includes every trade above" in context["content"]
        assert user == {"role": "user", "content": "second"}
        assert history == [
            {"role": "user", "content": "first"},
            {"role": "assistant", "content": "Placing orders"},
            {
                "role": "system",
                "content": "Results of the actions in the previous reply:\n"
                "- watchlist add PYPL: executed\n"
                "- buy 1000000.0 AAPL: failed (Insufficient cash)\n"
                f"- buy 1.0 AAPL: executed at {price}",
            },
        ]

    def test_history_is_the_last_20_messages(self, chat, llm):
        for i in range(12):
            chat(f"message {i}")
        prompt = llm.prompts[-1]
        assert len(prompt) == 1 + 20 + 2
        assert prompt[1]["content"] == "message 1"
        assert prompt[-1]["content"] == "message 11"

    def test_failed_exchange_is_stored(self, chat, llm):
        llm.error = RuntimeError("down")
        chat("first")
        llm.error = None
        chat("second")
        assert [m["content"] for m in llm.prompts[-1][1:3]] == [
            "first", llm_client.UNAVAILABLE_MESSAGE,
        ]


class TestMock:
    @pytest.fixture(autouse=True)
    def mock_mode(self, api, monkeypatch):
        monkeypatch.setenv("LLM_MOCK", "true")
        monkeypatch.setenv("OPENROUTER_API_KEY", "")

    def test_buy_then_sell(self, api, chat, llm):
        body = chat("Please BUY something")
        assert body["message"] == "Mock: buying 1 share of AAPL."
        assert body["trades"][0]["status"] == "executed"
        assert positions(api) == {"AAPL": 1}

        body = chat("now sell it")
        assert body["message"] == "Mock: selling 1 share of AAPL."
        assert body["trades"][0]["side"] == "sell"
        assert positions(api) == {}
        assert llm.prompts == []

    def test_buy_wins_over_sell(self, chat):
        assert chat("sell or buy?")["trades"][0]["side"] == "buy"

    def test_sell_without_shares_fails(self, chat):
        [trade] = chat("sell")["trades"]
        assert (trade["status"], trade["error"]) == ("failed", "Insufficient shares")

    def test_anything_else(self, chat):
        assert chat("hello") == {
            "message": "Mock: this is a test response.", "trades": [], "watchlist_changes": [],
        }


def test_provider_schema_is_strict(monkeypatch):
    """The schema sent to the provider requires every field and lists the allowed values."""
    monkeypatch.setenv("LITELLM_LOCAL_MODEL_COST_MAP", "True")  # No download on import
    from litellm.llms.base_llm.base_utils import type_to_response_format_param

    from app.llm.models import LLMReply

    spec = type_to_response_format_param(LLMReply)["json_schema"]
    assert spec["strict"] is True
    schema = spec["schema"]
    assert schema["required"] == ["message", "trades", "watchlist_changes"]
    assert '"enum": ["buy", "sell"]' in json.dumps(schema)
