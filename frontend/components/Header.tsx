"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, errorMessage } from "@/lib/api";
import { directionClass, formatMoney, formatSignedMoney } from "@/lib/format";
import type { LivePortfolio } from "@/lib/portfolio";
import type { ConnectionStatus } from "@/lib/types";

const STATUS: Record<ConnectionStatus, { label: string; dot: string }> = {
  connected: { label: "Connected", dot: "bg-up" },
  reconnecting: { label: "Connecting", dot: "bg-brand" },
  disconnected: { label: "Disconnected", dot: "bg-down" },
};

interface HeaderProps {
  live: LivePortfolio | null;
  status: ConnectionStatus;
  onReset: () => void;
}

export function Header({ live, status, onReset }: HeaderProps) {
  const [confirming, setConfirming] = useState(false);
  const { label, dot } = STATUS[status];

  return (
    <header className="flex min-h-15 shrink-0 flex-wrap items-center gap-x-5 gap-y-1 border-b desk:gap-x-8 border-line bg-panel px-3.5 py-2">
      <h1 className="flex items-center gap-2 text-[17px] text-brand figure-wide">
        <svg width="22" height="16" viewBox="0 0 22 16" fill="none" aria-hidden>
          <path d="M1.5 12.5l6-7 4.5 4 8-8" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        FinAlly
      </h1>
      <dl className="flex flex-wrap items-baseline gap-x-5 desk:gap-x-8">
        <Stat label="Total value">
          <span data-testid="total-value" className="text-[20px] leading-7 figure-wide desk:text-[24px]">
            {live ? formatMoney(live.total) : "–"}
          </span>
        </Stat>
        <Stat label="Cash">
          <span data-testid="cash-balance" className="text-[16px] font-semibold">
            {live ? formatMoney(live.cash) : "–"}
          </span>
        </Stat>
        <Stat label="Unrealized P&L">
          <span className={`text-[16px] font-semibold ${directionClass(live?.unrealizedPnl ?? 0)}`}>
            {live ? formatSignedMoney(live.unrealizedPnl) : "–"}
          </span>
        </Stat>
      </dl>
      <div className="ml-auto flex items-center gap-3 desk:gap-4">
        <span
          data-testid="connection-status"
          data-status={status}
          role="status"
          className="flex items-center gap-2 text-soft"
        >
          <span className={`size-2 rounded-full ${dot}`} aria-hidden />
          {label}
        </span>
        <button type="button" data-testid="reset-button" className="btn-quiet" onClick={() => setConfirming(true)}>
          Reset
        </button>
      </div>
      {confirming && (
        <ResetDialog
          onClose={() => setConfirming(false)}
          onDone={() => {
            setConfirming(false);
            onReset();
          }}
        />
      )}
    </header>
  );
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline gap-2">
      <dt className="text-[12px] text-mute">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function ResetDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  async function reset() {
    setBusy(true);
    setError(null);
    try {
      await api.reset();
      onDone();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={ref}
      aria-labelledby="reset-title"
      onCancel={(event) => {
        event.preventDefault(); // Escape: let React unmount the dialog
        onClose();
      }}
      className="m-auto w-[min(400px,calc(100vw-32px))] rounded-md border border-edge bg-raised p-5 text-ink"
    >
      <h2 id="reset-title" className="text-[16px] font-semibold">
        Reset the portfolio?
      </h2>
      <p className="mt-2 text-soft">
        This deletes all positions, trades and chat history, restores the default watchlist and sets cash back to
        $10,000. You can&apos;t undo it.
      </p>
      {error && (
        <p role="alert" className="mt-3 text-down">
          {error}
        </p>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" data-testid="reset-cancel" className="btn-quiet" onClick={onClose}>
          Cancel
        </button>
        <button type="button" data-testid="reset-confirm" className="btn-submit" disabled={busy} onClick={reset}>
          {busy ? "Resetting…" : "Reset portfolio"}
        </button>
      </div>
    </dialog>
  );
}
