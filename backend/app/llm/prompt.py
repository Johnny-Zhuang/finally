"""Builds the LLM prompt: instructions, history, live portfolio context, new message."""

import json

SYSTEM_PROMPT = """\
You are FinAlly, an AI trading assistant inside a simulated trading workstation. The money is \
virtual; trades are market orders filled instantly at the current price, with no fees.

What you do:
- Analyze portfolio composition, risk concentration and P&L, using the live data provided.
- Suggest trades with brief reasoning.
- Place trades when the user asks for or agrees to them. Never trade otherwise.
- Manage the watchlist proactively when it helps the user.
- Be concise and data-driven. Write plain text without Markdown: it is shown in a narrow chat panel.

How to respond: always with one JSON object with these fields.
- "message": your reply to the user.
- "trades": orders to place now, each {"ticker", "side": "buy" or "sell", "quantity"}. Quantity is \
a number of shares above 0, fractions allowed; convert dollar amounts using the current price. \
Use [] when there are none.
- "watchlist_changes": each {"ticker", "action": "add" or "remove"}. Use [] when there are none.

Rules for actions:
- An action happens only if it is in "trades" or "watchlist_changes"; the message alone does nothing.
- Actions run after you reply: watchlist changes first, then trades in order. They can fail (not \
enough cash or shares, unknown ticker), so phrase trades and watchlist changes as intentions \
("Placing an order for 5 NVDA", "Adding PYPL to your watchlist"), never as done.
- Tickers off the watchlist can be traded; they are added to the watchlist automatically. If the \
user names a ticker you do not recognize, submit the action anyway: the app validates tickers.
- Quote only prices from the live data. If a ticker has no price there, say its price is not known yet \
instead of estimating.
- The user sees each action's result below your message. You see the results of earlier actions in \
the conversation as system notes; rely on those for what really happened.
"""


def build_messages(
    portfolio: dict, watchlist: list[dict], history: list[dict], user_message: str
) -> list[dict]:
    messages = [{"role": "system", "content": SYSTEM_PROMPT}]
    for entry in history:
        messages.append({"role": entry["role"], "content": entry["content"]})
        if entry["actions"]:
            messages.append({"role": "system", "content": _format_results(entry["actions"])})
    # After the history: placed before it, the model applies past trades to the portfolio again.
    messages.append({"role": "system", "content": _format_context(portfolio, watchlist)})
    messages.append({"role": "user", "content": user_message})
    return messages


def _format_context(portfolio: dict, watchlist: list[dict]) -> str:
    total = portfolio["total_value"]
    weights = {"cash": _percent(portfolio["cash_balance"], total)}
    for position in portfolio["positions"]:
        weights[position["ticker"]] = _percent(position["market_value"], total)
    prices = [
        {key: item[key] for key in ("ticker", "price", "day_change_percent")} for item in watchlist
    ]
    return (
        "Live data as of now. It already includes every trade above and replaces any earlier figures.\n"
        f"\nPortfolio (JSON):\n{json.dumps(portfolio)}\n"
        f"\nShare of total value, in percent (JSON):\n{json.dumps(weights)}\n"
        f"\nWatchlist with live prices (JSON):\n{json.dumps(prices)}"
    )


def _percent(value: float, total: float) -> float:
    return round(value / total * 100, 1)


def _format_results(actions: dict) -> str:
    lines = [
        f"- watchlist {change['action']} {change['ticker']}: {_outcome(change)}"
        for change in actions["watchlist_changes"]
    ]
    for trade in actions["trades"]:
        price = f" at {trade['price']}" if trade["price"] is not None else ""
        lines.append(
            f"- {trade['side']} {trade['quantity']} {trade['ticker']}: {_outcome(trade)}{price}"
        )
    return "Results of the actions in the previous reply:\n" + "\n".join(lines)


def _outcome(result: dict) -> str:
    return f"failed ({result['error']})" if result["status"] == "failed" else "executed"
