"use client";

import { useCallback, useState } from "react";
import { useAccount, useMediaQuery, usePriceFeed } from "@/lib/hooks";
import { livePortfolio } from "@/lib/portfolio";
import { ChatPanel } from "./ChatPanel";
import { Header } from "./Header";
import { Heatmap } from "./Heatmap";
import { MainChart } from "./MainChart";
import { PnlChart } from "./PnlChart";
import { PositionsTable } from "./PositionsTable";
import { TradeHistory } from "./TradeHistory";
import { TradeTicket } from "./TradeTicket";
import { Watchlist } from "./Watchlist";

export function Terminal() {
  const { prices, status, getHistory } = usePriceFeed();
  const { portfolio, watchlist, trades, snapshots, refresh } = useAccount(status);
  const [picked, setPicked] = useState<string | null>(null);
  const [typedTicker, setTypedTicker] = useState<string | null>(null); // null: follow the chart
  const [chatChoice, setChatChoice] = useState<boolean | null>(null); // null: follow the screen width
  const [resets, setResets] = useState(0);
  const chatOpen = useMediaQuery("(min-width: 1180px)") ? chatChoice !== false : chatChoice === true;

  const live = portfolio && livePortfolio(portfolio, prices);
  const positions = live?.positions ?? null;

  // A ticker that is no longer tracked has no prices to chart.
  const available = [...(watchlist ?? []), ...(positions ?? [])].map((item) => item.ticker);
  const selected = picked && available.includes(picked) ? picked : (available[0] ?? null);
  const tradeTicker = typedTicker ?? selected ?? "";
  const heldQuantity = positions?.find((p) => p.ticker === tradeTicker.trim())?.quantity ?? 0;

  const select = useCallback((ticker: string) => {
    setPicked(ticker);
    setTypedTicker(null);
  }, []);

  function handleReset() {
    setPicked(null);
    setTypedTicker(null);
    setResets((count) => count + 1);
    void refresh();
  }

  return (
    <div className="flex min-h-dvh flex-col max-desk:pr-11 desk:h-dvh">
      <Header live={live} status={status} onReset={handleReset} />
      <div className="flex min-h-0 flex-1">
        <main className="workspace-frame min-w-0 flex-1 desk:overflow-y-auto">
          <div className="workspace">
            <Watchlist
              entries={watchlist}
              prices={prices}
              getHistory={getHistory}
              selected={selected}
              onSelect={select}
              onChanged={refresh}
            />
            <MainChart ticker={selected} update={selected ? prices[selected] : undefined} getHistory={getHistory} />
            <Heatmap positions={positions} onSelect={select} />
            <PnlChart snapshots={snapshots} liveTotal={live?.total ?? null} />
            <TradeTicket
              ticker={tradeTicker}
              onTickerChange={setTypedTicker}
              prices={prices}
              heldQuantity={heldQuantity}
              onTraded={refresh}
            />
            <PositionsTable positions={positions} onSelect={select} />
            <TradeHistory trades={trades} />
          </div>
        </main>
        {/* The key clears the conversation on reset, including a reply still on its way. */}
        <ChatPanel
          key={resets}
          open={chatOpen}
          onToggle={() => setChatChoice(!chatOpen)}
          onActions={refresh}
        />
      </div>
    </div>
  );
}
