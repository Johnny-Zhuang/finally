import { directionClass, formatPrice, formatQuantity, formatSignedMoney, formatSignedPercent } from "@/lib/format";
import type { LivePosition } from "@/lib/portfolio";
import { EmptyState, Panel } from "./Panel";

interface PositionsTableProps {
  positions: LivePosition[] | null;
  onSelect: (ticker: string) => void;
}

export function PositionsTable({ positions, onSelect }: PositionsTableProps) {
  return (
    <Panel area="positions" title="Positions" aside={positions && positions.length > 0 && `${positions.length} open`}>
      <div data-testid="positions-table" className="flex min-h-0 flex-1 flex-col overflow-auto">
        {positions?.length === 0 && (
          <EmptyState>No open positions. Pick a ticker, enter a quantity and choose Buy.</EmptyState>
        )}
        {positions && positions.length > 0 && (
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Ticker</th>
                <th scope="col">Quantity</th>
                <th scope="col">Avg cost</th>
                <th scope="col">Price</th>
                <th scope="col">P&L</th>
                <th scope="col">Change</th>
              </tr>
            </thead>
            <tbody>
              {positions.map((p) => (
                <tr
                  key={p.ticker}
                  data-testid={`position-row-${p.ticker}`}
                  onClick={() => onSelect(p.ticker)}
                  className="cursor-pointer hover:bg-raised/60"
                >
                  <td>
                    <button type="button" className="font-semibold">
                      {p.ticker}
                    </button>
                  </td>
                  <td data-testid={`position-quantity-${p.ticker}`}>{formatQuantity(p.quantity)}</td>
                  <td>{formatPrice(p.avg_cost)}</td>
                  <td>{formatPrice(p.current_price)}</td>
                  <td className={directionClass(p.unrealized_pnl)}>{formatSignedMoney(p.unrealized_pnl)}</td>
                  <td className={directionClass(p.unrealized_pnl_percent)}>
                    {formatSignedPercent(p.unrealized_pnl_percent)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Panel>
  );
}
