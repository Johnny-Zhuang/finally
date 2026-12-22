import type { ConnectionStatus, PricePoint, Prices } from "./types";

const STREAM_URL = "/api/stream/prices";
const RETRY_MS = 2000;
const DISCONNECTED_AFTER_MS = 8000;
const MAX_POINTS = 7200; // two hours at one point per second

export interface FeedSnapshot {
  prices: Prices;
  status: ConnectionStatus;
}

export const INITIAL_SNAPSHOT: FeedSnapshot = { prices: {}, status: "reconnecting" };

/**
 * Owns the EventSource and the price history since page load, as an external
 * store for useSyncExternalStore. It connects while it has subscribers.
 */
export class PriceFeed {
  private snapshot = INITIAL_SNAPSHOT;
  private histories = new Map<string, PricePoint[]>();
  private listeners = new Set<() => void>();
  private source: EventSource | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private outageTimer: ReturnType<typeof setTimeout> | undefined;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      this.markDown();
      this.connect();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.stop();
    };
  };

  getSnapshot = () => this.snapshot;

  getHistory = (ticker: string): readonly PricePoint[] => this.histories.get(ticker) ?? [];

  private connect() {
    const source = new EventSource(STREAM_URL);
    this.source = source;
    source.onopen = () => this.markUp();
    source.onmessage = (event) => this.ingest(JSON.parse(event.data));
    source.onerror = () => {
      this.markDown();
      // The browser retries by itself unless it has given up (e.g. on a 502).
      if (source.readyState === EventSource.CLOSED) {
        clearTimeout(this.retryTimer);
        this.retryTimer = setTimeout(() => this.connect(), RETRY_MS);
      }
    };
  }

  private stop() {
    this.source?.close();
    clearTimeout(this.retryTimer);
    clearTimeout(this.outageTimer);
    this.outageTimer = undefined;
  }

  private markUp() {
    clearTimeout(this.outageTimer);
    this.outageTimer = undefined;
    if (this.snapshot.status !== "connected") this.publish({ status: "connected" });
  }

  /** Yellow at once, red when the outage lasts. */
  private markDown() {
    if (this.outageTimer !== undefined || this.snapshot.status === "disconnected") return;
    this.outageTimer = setTimeout(() => {
      this.outageTimer = undefined;
      this.publish({ status: "disconnected" });
    }, DISCONNECTED_AFTER_MS);
    if (this.snapshot.status === "connected") this.publish({ status: "reconnecting" });
  }

  private ingest(prices: Prices) {
    for (const ticker of this.histories.keys()) {
      if (!(ticker in prices)) this.histories.delete(ticker);
    }
    for (const { ticker, price, timestamp } of Object.values(prices)) {
      const points = this.histories.get(ticker) ?? [];
      this.histories.set(ticker, points);
      const time = Math.floor(timestamp);
      const last = points.at(-1);
      if (last && time < last.time) continue;
      if (last?.time === time) points.pop();
      points.push({ time, value: price });
      if (points.length > MAX_POINTS) points.shift();
    }
    this.publish({ prices });
  }

  private publish(change: Partial<FeedSnapshot>) {
    this.snapshot = { ...this.snapshot, ...change };
    this.listeners.forEach((listener) => listener());
  }
}
