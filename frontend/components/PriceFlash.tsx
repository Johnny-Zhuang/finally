import { formatPrice } from "@/lib/format";
import type { PriceUpdate } from "@/lib/types";

/** A price that flashes on every tick; the timestamp key replays the animation. */
export function PriceFlash({ update }: { update: PriceUpdate }) {
  return (
    <span className="relative inline-block">
      {update.direction !== "flat" && (
        <span key={update.timestamp} className={`flash flash-${update.direction}`} aria-hidden />
      )}
      <span className="relative">{formatPrice(update.price)}</span>
    </span>
  );
}
