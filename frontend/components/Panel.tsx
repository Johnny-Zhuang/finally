import type { ReactNode } from "react";

interface PanelProps {
  area: string;
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}

export function Panel({ area, title, aside, children }: PanelProps) {
  return (
    <section className={`area-${area} flex min-h-0 min-w-0 flex-col bg-panel`} aria-label={title}>
      <header className="flex h-9 shrink-0 items-center justify-between gap-3 px-3.5">
        <h2 className="shrink-0 font-semibold text-soft">{title}</h2>
        <div className="min-w-0 truncate text-[12px] text-mute">{aside}</div>
      </header>
      {children}
    </section>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return (
    <p className="flex flex-1 items-center justify-center px-6 pb-6 text-center text-balance text-mute">{children}</p>
  );
}
