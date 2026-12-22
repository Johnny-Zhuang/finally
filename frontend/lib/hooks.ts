import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api } from "./api";
import { INITIAL_SNAPSHOT, PriceFeed } from "./priceFeed";
import type { ConnectionStatus, Portfolio, Snapshot, Trade, WatchlistEntry } from "./types";

const REFRESH_MS = 30_000;

export function usePriceFeed() {
  const [feed] = useState(() => new PriceFeed());
  const { prices, status } = useSyncExternalStore(feed.subscribe, feed.getSnapshot, () => INITIAL_SNAPSHOT);
  return { prices, status, getHistory: feed.getHistory };
}

export interface Account {
  portfolio: Portfolio | null;
  watchlist: WatchlistEntry[] | null;
  trades: Trade[] | null;
  snapshots: Snapshot[] | null;
}

/**
 * Server state: loaded on mount, when the stream (re)connects, every 30 seconds
 * and whenever `refresh` is called. A request that fails keeps the old data.
 */
export function useAccount(status: ConnectionStatus) {
  const [account, setAccount] = useState<Account>({ portfolio: null, watchlist: null, trades: null, snapshots: null });
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++latest.current;
    const [portfolio, watchlist, trades, history] = await Promise.all([
      api.portfolio().catch(() => null),
      api.watchlist().catch(() => null),
      api.trades().catch(() => null),
      api.history().catch(() => null),
    ]);
    if (id !== latest.current) return; // a newer refresh is on its way
    setAccount((old) => ({
      portfolio: portfolio ?? old.portfolio,
      watchlist: watchlist?.tickers ?? old.watchlist,
      trades: trades?.trades ?? old.trades,
      snapshots: history?.snapshots ?? old.snapshots,
    }));
  }, []);

  const connected = status === "connected";
  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh, connected]);

  return { ...account, refresh };
}

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => true,
  );
}

/** Size of an element, tracked with a ResizeObserver. */
export function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = ref.current!;
    const observer = new ResizeObserver(() =>
      setSize({ width: element.clientWidth, height: element.clientHeight }),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, ...size };
}
