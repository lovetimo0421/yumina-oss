/** How long the balance lasts at this week's pace; "drop" when it reaches the next refill. */
export function ledgerForecast(balance: number, avgDaily: number, nextDropAt: string | null | undefined, now = Date.now()):
  { kind: "none" } | { kind: "drop" } | { kind: "days"; days: number; short: boolean } {
  if (!(avgDaily > 0)) return { kind: "none" };
  const days = Math.max(0, balance) / avgDaily;
  const untilDrop = nextDropAt ? (Date.parse(nextDropAt) - now) / 86_400_000 : NaN;
  if (Number.isFinite(untilDrop) && days >= untilDrop) return { kind: "drop" };
  return { kind: "days", days: Math.floor(days), short: Number.isFinite(untilDrop) };
}

/** A preset (days back, 0 = all time) or the viewer's own dates, both inclusive. */
export type LedgerRange = 7 | 30 | 90 | 0 | { from: string; to: string };

/** YYYY-MM-DD of a moment in the viewer's own zone. */
export function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** The query the ledger endpoints read (server lib/ledger-summary.ts ledgerWindow). */
export function ledgerRangeQuery(range: LedgerRange, tzOffset = new Date().getTimezoneOffset()): string {
  const span = typeof range === "number" ? `days=${range}` : `from=${range.from}&to=${range.to}`;
  return `${span}&tz=${tzOffset}`;
}
