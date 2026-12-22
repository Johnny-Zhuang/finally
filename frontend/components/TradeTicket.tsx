"use client";

import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatMoney, formatPrice, formatQuantity } from "@/lib/format";
import type { Prices, Side } from "@/lib/types";
import { Panel } from "./Panel";

interface TradeTicketProps {
  ticker: string;
  onTickerChange: (ticker: string) => void;
  prices: Prices;
  heldQuantity: number;
  onTraded: () => void;
}

export function TradeTicket({ ticker, onTickerChange, prices, heldQuantity, onTraded }: TradeTicketProps) {
  const [quantity, setQuantity] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const symbol = ticker.trim().toUpperCase();
  const price = prices[symbol]?.price;
  const amount = quantity.trim() === "" ? NaN : Number(quantity);
  const estimate = price !== undefined && amount > 0 ? price * amount : null;

  async function submit(side: Side) {
    if (!symbol) return setResult({ ok: false, text: "Enter a ticker." });
    if (!Number.isFinite(amount)) return setResult({ ok: false, text: "Enter a quantity as a number." });
    if (amount <= 0) return setResult({ ok: false, text: "Quantity must be greater than 0" });
    setBusy(true);
    setResult(null);
    try {
      const { trade } = await api.trade(symbol, side, amount);
      const verb = side === "buy" ? "Bought" : "Sold";
      setResult({
        ok: true,
        text: `${verb} ${formatQuantity(trade.quantity)} ${trade.ticker} at $${formatPrice(trade.price)}`,
      });
      setQuantity("");
      onTraded();
    } catch (e) {
      setResult({ ok: false, text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel area="ticket" title="Trade" aside="Market order, fills instantly">
      {/* Enter does nothing here on purpose: there is no way to know which side was meant. */}
      <form className="flex flex-col gap-3 px-3.5 pb-3.5" onSubmit={(event) => event.preventDefault()}>
        <div className="grid grid-cols-2 gap-2.5">
          <label className="text-[12px] text-mute">
            Ticker
            <input
              data-testid="trade-ticker"
              className="field mt-1 text-[14px] font-semibold"
              autoComplete="off"
              spellCheck={false}
              value={ticker}
              onChange={(event) => onTickerChange(event.target.value.toUpperCase())}
            />
          </label>
          <label className="text-[12px] text-mute">
            Quantity
            <input
              data-testid="trade-quantity"
              className="field mt-1 text-right text-[14px] font-semibold"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0"
              value={quantity}
              onChange={(event) => {
                setQuantity(event.target.value);
                setResult(null);
              }}
            />
          </label>
        </div>
        <div className="flex justify-between gap-2 text-[12px] text-soft">
          <span>{heldQuantity > 0 ? `You hold ${formatQuantity(heldQuantity)}` : "None held"}</span>
          <span>{estimate === null ? "" : `About ${formatMoney(estimate)}`}</span>
        </div>
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            data-testid="trade-buy"
            className="btn-submit"
            disabled={busy}
            onClick={() => void submit("buy")}
          >
            Buy
          </button>
          <button
            type="button"
            data-testid="trade-sell"
            className="btn-submit"
            disabled={busy}
            onClick={() => void submit("sell")}
          >
            Sell
          </button>
        </div>
        {result && (
          <p
            data-testid={result.ok ? "trade-success" : "trade-error"}
            role={result.ok ? "status" : "alert"}
            className={result.ok ? "text-ink" : "text-down"}
          >
            {result.text}
          </p>
        )}
      </form>
    </Panel>
  );
}
