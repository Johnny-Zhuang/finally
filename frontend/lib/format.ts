const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const price = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const quantity = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });

/** Rounds first, so that a value like -0.001 never shows as "-0.00". */
function round2(value: number): number {
  return Math.round(value * 100) / 100 || 0;
}

export const formatMoney = (value: number) => usd.format(round2(value));
export const formatPrice = (value: number) => price.format(round2(value));
export const formatQuantity = (value: number) => quantity.format(value);

export function formatSignedMoney(value: number): string {
  return (round2(value) > 0 ? "+" : "") + formatMoney(value);
}

export function formatSignedPercent(value: number): string {
  return `${round2(value) > 0 ? "+" : ""}${formatPrice(value)}%`;
}

/** Text color for a gain or loss, judged on the value as displayed. */
export function directionClass(value: number): string {
  const rounded = round2(value);
  if (rounded > 0) return "text-up";
  if (rounded < 0) return "text-down";
  return "text-soft";
}

const clock = new Intl.DateTimeFormat("en-US", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

export const formatClock = (date: Date) => clock.format(date);

/** Local time; the date is added only when it is not today. */
export function formatTimestamp(iso: string, now = new Date()): string {
  const date = new Date(iso);
  return date.toDateString() === now.toDateString() ? clock.format(date) : `${day.format(date)} ${clock.format(date)}`;
}
