"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatPrice, formatQuantity } from "@/lib/format";
import type { ChatReply, TradeAction, WatchlistAction } from "@/lib/types";

const SUGGESTIONS = ["How is my portfolio doing?", "Where is my risk concentrated?", "Buy 5 shares of NVDA"];

type Message = { role: "user"; text: string } | { role: "assistant"; reply: ChatReply };

interface ChatPanelProps {
  open: boolean;
  onToggle: () => void;
  onActions: () => void;
}

export function ChatPanel({ open, onToggle, onActions }: ChatPanelProps) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "nearest" });
  }, [messages, loading, open]);

  async function send() {
    const text = input.trim();
    if (!text || loading) return;
    setMessages((old) => [...old, { role: "user", text }]);
    setInput("");
    setLoading(true);
    let reply: ChatReply;
    try {
      reply = await api.chat(text);
    } catch (e) {
      reply = { message: errorMessage(e), trades: [], watchlist_changes: [] };
    }
    setMessages((old) => [...old, { role: "assistant", reply }]);
    setLoading(false);
    if (reply.trades.length + reply.watchlist_changes.length > 0) onActions();
  }

  return (
    <aside
      data-testid="chat-panel"
      aria-label="AI assistant"
      className={`fixed inset-y-0 right-0 z-20 flex flex-col border-l border-line bg-panel desk:static desk:z-auto ${
        open ? "w-[min(360px,100vw)] max-desk:shadow-[-16px_0_40px_rgb(0_0_0/0.5)]" : "w-11"
      }`}
    >
      <button
        type="button"
        data-testid="chat-toggle"
        aria-expanded={open}
        aria-label={open ? "Collapse the AI assistant" : "Open the AI assistant"}
        onClick={onToggle}
        className={`flex shrink-0 items-center gap-2 font-semibold text-soft hover:text-ink ${
          open ? "h-9 px-3.5" : "flex-1 flex-col px-0 py-4"
        }`}
      >
        <svg width="8" height="12" viewBox="0 0 8 12" className={open ? "order-last ml-auto rotate-180" : ""} aria-hidden>
          <path d="M6.5 1.5L2 6l4.5 4.5" stroke="currentColor" strokeWidth="1.75" fill="none" strokeLinecap="round" />
        </svg>
        <span className={open ? "" : "[writing-mode:vertical-rl]"}>AI assistant</span>
      </button>

      {open && (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-2" aria-live="polite">
            {messages.length === 0 && !loading && (
              <div className="flex h-full flex-col justify-end gap-2 pb-1">
                <p className="mb-2 text-[14px] text-soft">
                  Ask about your portfolio, or tell me what to trade or watch. Trades run straight away with your virtual
                  cash.
                </p>
                {SUGGESTIONS.map((text) => (
                  <button
                    key={text}
                    type="button"
                    className="rounded-sm border border-line px-3 py-2 text-left text-ink hover:border-action"
                    onClick={() => {
                      setInput(text);
                      inputRef.current?.focus();
                    }}
                  >
                    {text}
                  </button>
                ))}
              </div>
            )}
            <div className="flex flex-col gap-4">
              {messages.map((message, i) =>
                message.role === "user" ? (
                  <p
                    key={i}
                    data-testid="chat-message-user"
                    className="ml-8 self-end rounded-md bg-raised px-3 py-2 text-[14px] break-words whitespace-pre-wrap"
                  >
                    {message.text}
                  </p>
                ) : (
                  <AssistantMessage key={i} reply={message.reply} />
                ),
              )}
              {loading && <Thinking />}
            </div>
            <div ref={endRef} />
          </div>
          <form
            className="flex shrink-0 items-end gap-2 border-t border-line p-2.5"
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              void send();
            }}
          >
            <textarea
              ref={inputRef}
              data-testid="chat-input"
              aria-label="Message to the AI assistant"
              placeholder="Ask or give an order"
              rows={2}
              className="field h-auto resize-none py-1.5 text-[14px]"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void send();
                }
              }}
            />
            <button type="submit" data-testid="chat-send" className="btn-submit" disabled={loading || !input.trim()}>
              Send
            </button>
          </form>
        </>
      )}
    </aside>
  );
}

function Thinking() {
  return (
    <div data-testid="chat-loading" role="status" aria-label="The assistant is thinking" className="flex h-5 items-end gap-1">
      {[0, 150, 300, 450].map((delay) => (
        <span
          key={delay}
          className="thinking-bar h-4 w-1 origin-bottom bg-action"
          style={{ animationDelay: `-${delay * 2}ms` }}
        />
      ))}
    </div>
  );
}

function AssistantMessage({ reply }: { reply: ChatReply }) {
  return (
    <div data-testid="chat-message-assistant" className="text-[14px]">
      <p className="break-words whitespace-pre-wrap">{withBold(reply.message)}</p>
      {reply.watchlist_changes.map((change, i) => (
        <Action key={`w${i}`} action={change} text={describeWatchlistChange(change)} />
      ))}
      {reply.trades.map((trade, i) => (
        <Action key={`t${i}`} action={trade} text={describeTrade(trade)} />
      ))}
    </div>
  );
}

/** Models like to write **bold**; everything else stays plain, escaped text. */
function withBold(text: string) {
  return text.split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part));
}

function describeTrade({ side, quantity, ticker, price, status }: TradeAction): string {
  const amount = `${formatQuantity(quantity)} ${ticker}`;
  if (status === "failed") return `Couldn't ${side} ${amount}`;
  return `${side === "buy" ? "Bought" : "Sold"} ${amount}${price === null ? "" : ` at $${formatPrice(price)}`}`;
}

function describeWatchlistChange({ action, ticker, status }: WatchlistAction): string {
  const add = action === "add";
  if (status === "failed") return add ? `Couldn't add ${ticker} to the watchlist` : `Couldn't remove ${ticker}`;
  return add ? `Added ${ticker} to the watchlist` : `Removed ${ticker} from the watchlist`;
}

function Action({ action, text }: { action: TradeAction | WatchlistAction; text: string }) {
  const failed = action.status === "failed";
  return (
    <div
      data-testid="chat-action"
      data-status={action.status}
      className={`mt-2 flex gap-2.5 rounded-sm border px-3 py-2 text-[13px] ${failed ? "border-down/50" : "border-line bg-canvas"}`}
    >
      <svg width="12" height="12" viewBox="0 0 12 12" className={`mt-[3px] shrink-0 ${failed ? "text-down" : "text-action"}`} aria-hidden>
        <path
          d={failed ? "M2 2l8 8M10 2l-8 8" : "M1.5 6.5l3 3 6-7"}
          stroke="currentColor"
          strokeWidth="2"
          fill="none"
          strokeLinecap="round"
        />
      </svg>
      <div>
        <div className="font-semibold">{text}</div>
        {action.error && <div className="text-down">{action.error}</div>}
      </div>
    </div>
  );
}
