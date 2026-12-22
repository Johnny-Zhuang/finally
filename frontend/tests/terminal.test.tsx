import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Terminal } from "@/components/Terminal";
import type { ChatReply } from "@/lib/types";
import { FakeBackend, FakeEventSource, position, tick } from "./fakes";

let backend: FakeBackend;
const text = (id: string) => screen.getByTestId(id).textContent;
const flash = (ticker: string) => screen.getByTestId(`watchlist-price-${ticker}`).querySelector(".flash");

async function renderTerminal() {
  const user = userEvent.setup();
  render(<Terminal />);
  await waitFor(() => expect(text("cash-balance")).toMatch(/^\$/));
  return { user, stream: FakeEventSource.latest };
}

beforeEach(() => {
  backend = new FakeBackend();
  FakeEventSource.instances = [];
  vi.stubGlobal("fetch", backend.fetch);
  vi.stubGlobal("EventSource", FakeEventSource);
});

describe("first load", () => {
  it("shows the watchlist, cash and helpful empty states", async () => {
    await renderTerminal();
    expect(screen.getByTestId("watchlist-row-AAPL")).toBeTruthy();
    expect(text("total-value")).toBe("$10,000.00");
    expect(text("main-chart-ticker")).toBe("AAPL");
    expect(text("heatmap")).toContain("No positions yet");
    expect(text("positions-table")).toContain("No open positions");
    expect(text("trade-history")).toContain("No trades yet");
    expect(screen.getByTestId("pnl-chart").dataset.points).toBe("1");
    expect(screen.queryByTestId("chat-message-assistant")).toBeNull();
  });

  it("reports the connection state and reloads data when the stream connects", async () => {
    const { stream } = await renderTerminal();
    expect(screen.getByTestId("connection-status").dataset.status).toBe("reconnecting");
    backend.cash = 5000;
    stream.open();
    expect(screen.getByTestId("connection-status").dataset.status).toBe("connected");
    await waitFor(() => expect(text("cash-balance")).toBe("$5,000.00"));
  });
});

describe("streaming prices", () => {
  it("flashes in the tick's direction and restarts on consecutive ticks", async () => {
    const { stream } = await renderTerminal();
    stream.send(tick("AAPL", 191, { timestamp: 1 }));
    const first = flash("AAPL")!;
    expect(first.className).toContain("flash-up");
    expect(text("watchlist-price-AAPL")).toBe("191.00");
    expect(text("watchlist-change-AAPL")).toBe("+0.53%");

    // The same tick again (another ticker moved) must not flash.
    stream.send(tick("AAPL", 191, { timestamp: 1 }), tick("MSFT", 420, { timestamp: 2 }));
    expect(flash("AAPL")).toBe(first);

    stream.send(tick("AAPL", 192, { timestamp: 2 }));
    expect(flash("AAPL")).not.toBe(first);
    expect(flash("AAPL")!.className).toContain("flash-up");

    stream.send(tick("AAPL", 191, { timestamp: 3, direction: "down" }));
    expect(flash("AAPL")!.className).toContain("flash-down");
    stream.send(tick("AAPL", 191, { timestamp: 4, direction: "flat" }));
    expect(flash("AAPL")).toBeNull();
  });

  it("revalues the portfolio live, including holdings that are not watched", async () => {
    backend.cash = 1000;
    backend.positions = [position("KO", 10, 60)];
    const { stream } = await renderTerminal();
    expect(text("total-value")).toBe("$1,600.00");
    stream.send(tick("KO", 65.5));
    expect(text("total-value")).toBe("$1,655.00");
    expect(text("position-row-KO")).toContain("+$55.00");
    expect(screen.getByTestId("heatmap-cell-KO").dataset.pnl).toBe("profit");
    stream.send(tick("KO", 59));
    expect(screen.getByTestId("heatmap-cell-KO").dataset.pnl).toBe("loss");
    expect(screen.queryByTestId("watchlist-row-KO")).toBeNull();
  });
});

describe("watchlist", () => {
  it("adds, removes and selects tickers", async () => {
    const { user } = await renderTerminal();
    await user.type(screen.getByTestId("watchlist-add-input"), "pypl{Enter}");
    await user.click(await screen.findByTestId("watchlist-row-PYPL"));
    expect(text("main-chart-ticker")).toBe("PYPL");
    expect((screen.getByTestId("trade-ticker") as HTMLInputElement).value).toBe("PYPL");

    await user.click(screen.getByTestId("watchlist-remove-PYPL"));
    await waitFor(() => expect(screen.queryByTestId("watchlist-row-PYPL")).toBeNull());
    expect(text("main-chart-ticker")).toBe("AAPL");
  });

  it("shows the API error for an unknown ticker", async () => {
    const { user } = await renderTerminal();
    await user.type(screen.getByTestId("watchlist-add-input"), "XYZQ");
    await user.click(screen.getByTestId("watchlist-add-button"));
    expect((await screen.findByTestId("watchlist-error")).textContent).toBe("Unknown ticker: XYZQ");
  });
});

describe("trading", () => {
  it("buys a fractional quantity and refreshes every panel", async () => {
    const { user } = await renderTerminal();
    await user.type(screen.getByTestId("trade-quantity"), "2.5");
    await user.click(screen.getByTestId("trade-buy"));
    expect((await screen.findByTestId("position-quantity-AAPL")).textContent).toBe("2.5");
    expect(text("cash-balance")).toBe("$9,525.00");
    expect(screen.getAllByTestId("trade-row")).toHaveLength(1);
    expect(screen.getByTestId("heatmap-cell-AAPL").dataset.pnl).toBe("flat");
  });

  it("shows API errors inline", async () => {
    const { user } = await renderTerminal();
    await user.type(screen.getByTestId("trade-quantity"), "1000");
    await user.click(screen.getByTestId("trade-buy"));
    expect((await screen.findByTestId("trade-error")).textContent).toBe("Insufficient cash");
  });

  it.each(["", "abc", "0", "-1"])("rejects the quantity %j without calling the API", async (quantity) => {
    const { user } = await renderTerminal();
    if (quantity) await user.type(screen.getByTestId("trade-quantity"), quantity);
    await user.click(screen.getByTestId("trade-buy"));
    expect(screen.getByTestId("trade-error")).toBeTruthy();
    expect(backend.requests).not.toContain("POST /api/portfolio/trade");
  });
});

describe("chat", () => {
  async function ask(message: string) {
    const result = await renderTerminal();
    await result.user.type(screen.getByTestId("chat-input"), `${message}{Enter}`);
    return result;
  }

  it("shows a loading state, then the reply with executed and failed actions", async () => {
    let answer!: (reply: ChatReply) => void;
    backend.chatReply = new Promise((resolve) => (answer = resolve));
    await ask("buy");
    expect(text("chat-message-user")).toBe("buy");
    expect(screen.getByTestId("chat-loading")).toBeTruthy();

    backend.cash = 9000;
    answer({
      message: "Placing **an order** <img src=x>",
      trades: [{ ticker: "NVDA", side: "buy", quantity: 5, price: 801.2, status: "executed", error: null }],
      watchlist_changes: [{ ticker: "PYPL", action: "add", status: "failed", error: "PYPL is already on the watchlist" }],
    });
    const reply = await screen.findByTestId("chat-message-assistant");
    expect(screen.queryByTestId("chat-loading")).toBeNull();
    expect(reply.textContent).toContain("Placing an order <img src=x>");
    expect(reply.querySelector("img")).toBeNull();

    const [failed, executed] = within(reply).getAllByTestId("chat-action");
    expect(failed.dataset.status).toBe("failed");
    expect(failed.textContent).toContain("PYPL is already on the watchlist");
    expect(executed.dataset.status).toBe("executed");
    expect(executed.textContent).toBe("Bought 5 NVDA at $801.20");
    await waitFor(() => expect(text("cash-balance")).toBe("$9,000.00"));
  });

  it("explains a failed request", async () => {
    const failure = Promise.reject(new Error("network"));
    failure.catch(() => {}); // it rejects before the request awaits it
    backend.chatReply = failure;
    await ask("hello");
    expect((await screen.findByTestId("chat-message-assistant")).textContent).toContain("Can't reach the server");
    expect(screen.queryByTestId("chat-loading")).toBeNull();
  });

  it("keeps the conversation while collapsed", async () => {
    const { user } = await ask("hello");
    await screen.findByTestId("chat-message-assistant");
    await user.click(screen.getByTestId("chat-toggle"));
    expect(screen.queryByTestId("chat-input")).toBeNull();
    await user.click(screen.getByTestId("chat-toggle"));
    expect(text("chat-message-user")).toBe("hello");
  });
});

describe("reset", () => {
  it("asks first, then clears the account and the conversation", async () => {
    backend.cash = 100;
    backend.positions = [position("AAPL", 10, 190)];
    const { user } = await renderTerminal();
    await user.type(screen.getByTestId("chat-input"), "hi{Enter}");
    await screen.findByTestId("chat-message-assistant");

    await user.click(screen.getByTestId("reset-button"));
    await user.click(screen.getByTestId("reset-cancel"));
    expect(screen.queryByTestId("reset-confirm")).toBeNull();
    expect(backend.requests).not.toContain("POST /api/portfolio/reset");

    await user.click(screen.getByTestId("reset-button"));
    await user.click(screen.getByTestId("reset-confirm"));
    await waitFor(() => expect(text("total-value")).toBe("$10,000.00"));
    expect(screen.queryByTestId("position-row-AAPL")).toBeNull();
    expect(screen.queryByTestId("chat-message-user")).toBeNull();
    expect(screen.queryByTestId("reset-confirm")).toBeNull();
  });
});
