/**
 * The numbers above the mushie ledger: what today cost, the average day this
 * week, and what came in and went out over 30 days. Spending counts AI use
 * net of refunds; expiry and gifts sent count as money out but not as use.
 */
export interface LedgerSummary {
  todaySpent: number;
  avgDailySpent7: number;
  income30: number;
  expense30: number;
}

export interface LedgerSums {
  usageToday: number;
  refundToday: number;
  usage7: number;
  refund7: number;
  income30: number;
  expense30: number;
}

const spent = (usage: number, refund: number) => Math.max(0, -usage - refund);

export function ledgerSummary(s: LedgerSums): LedgerSummary {
  return {
    todaySpent: Math.round(spent(s.usageToday, s.refundToday)),
    avgDailySpent7: Math.round(spent(s.usage7, s.refund7) / 7),
    income30: Math.round(s.income30),
    expense30: Math.round(-s.expense30),
  };
}

/** Start of the viewer's day, from the browser's getTimezoneOffset() minutes. */
export function startOfViewerDay(now: Date, tzOffsetMinutes: number): Date {
  const offset = Number.isFinite(tzOffsetMinutes) && Math.abs(tzOffsetMinutes) <= 14 * 60 ? tzOffsetMinutes : 0;
  const local = new Date(now.getTime() - offset * 60_000);
  local.setUTCHours(0, 0, 0, 0);
  return new Date(local.getTime() + offset * 60_000);
}

/** The ledger's time ranges, in days; 0 = all time. */
export const LEDGER_RANGES = [7, 30, 90, 0] as const;

/**
 * Start of a picked range as a UTC wall-time string (credit_transactions.created_at
 * has no zone), or null for all time / anything not offered.
 */
export function ledgerRangeStart(days: string | undefined, now: Date): string | null {
  const n = Number(days);
  if (!LEDGER_RANGES.includes(n as (typeof LEDGER_RANGES)[number]) || n === 0) return null;
  return new Date(now.getTime() - n * 86_400_000).toISOString().replace("Z", "");
}

export interface LedgerWindow { start: string | null; end: string | null }

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The window the ledger shows: either a preset (`days`) or the viewer's own
 * dates (`from`/`to`, YYYY-MM-DD, both inclusive, in the viewer's zone from
 * `tz` = getTimezoneOffset minutes). Bounds are UTC wall-time strings; null
 * means open. Bad custom dates fall back to the preset.
 */
export function ledgerWindow(q: { days?: string; from?: string; to?: string; tz?: string }, now: Date): LedgerWindow {
  if (q.from && q.to && DAY.test(q.from) && DAY.test(q.to)) {
    const offset = Number(q.tz);
    const shift = (Number.isFinite(offset) && Math.abs(offset) <= 14 * 60 ? offset : 0) * 60_000;
    const [a, b] = q.from <= q.to ? [q.from, q.to] : [q.to, q.from];
    const start = Date.parse(`${a}T00:00:00Z`) + shift;
    const end = Date.parse(`${b}T00:00:00Z`) + 86_400_000 + shift;
    if (Number.isFinite(start) && Number.isFinite(end)) {
      const wall = (ms: number) => new Date(ms).toISOString().replace("Z", "");
      return { start: wall(start), end: wall(end) };
    }
  }
  return { start: ledgerRangeStart(q.days, now), end: null };
}
