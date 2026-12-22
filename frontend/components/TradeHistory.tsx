import { formatPrice, formatQuantity, formatTimestamp } from "@/lib/format";
import type { Trade } from "@/lib/types";
import { EmptyState, Panel } from "./Panel";

export function TradeHistory({ trades }: { trades: Trade[] | null }) {
  return (
    <Panel area="trades" title="Trade history" aside={trades && trades.length > 0 && `${trades.length} trades`}>
      <div data-testid="trade-history" className="flex min-h-0 flex-1 flex-col overflow-auto">
        {trades?.length === 0 && <EmptyState>No trades yet. Every buy and sell is listed here, newest first.</EmptyState>}
        {trades && trades.length > 0 && (
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Side</th>
                <th scope="col">Ticker</th>
                <th scope="col">Quantity</th>
                <th scope="col">Price</th>
              </tr>
            </thead>
            <tbody>
              {trades.map((trade) => (
                <tr key={trade.id} data-testid="trade-row">
                  <td className="text-soft">{formatTimestamp(trade.executed_at)}</td>
                  <td>{trade.side === "buy" ? "Buy" : "Sell"}</td>
                  <td className="font-semibold">{trade.ticker}</td>
                  <td>{formatQuantity(trade.quantity)}</td>
                  <td>{formatPrice(trade.price)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Panel>
  );
}
