import test from "node:test";
import assert from "node:assert/strict";
import { ledgerRangeStart, ledgerSummary, ledgerWindow, startOfViewerDay } from "./ledger-summary.js";

test("spending is AI use net of refunds; totals are positive numbers", () => {
  assert.deepEqual(ledgerSummary({ usageToday: -120.4, refundToday: 20, usage7: -700, refund7: 0, income30: 3000, expense30: -2500 }),
    { todaySpent: 100, avgDailySpent7: 100, income30: 3000, expense30: 2500 });
});

test("a refund larger than the day's use never shows negative spending", () => {
  assert.equal(ledgerSummary({ usageToday: -5, refundToday: 50, usage7: 0, refund7: 0, income30: 0, expense30: 0 }).todaySpent, 0);
});

test("the viewer's day starts at their own midnight", () => {
  // 2026-11-23 02:00 UTC is 10:00 in GMT+8 (offset -480) and 18:00 the day before in PST (offset 480).
  const now = new Date("2026-11-23T02:00:00Z");
  assert.equal(startOfViewerDay(now, -480).toISOString(), "2026-11-22T16:00:00.000Z");
  assert.equal(startOfViewerDay(now, 480).toISOString(), "2026-11-22T08:00:00.000Z");
  assert.equal(startOfViewerDay(now, NaN).toISOString(), "2026-11-23T00:00:00.000Z");
});

test("ranges are 7, 30 or 90 days back; all time and unknown values mean no limit", () => {
  const now = new Date("2026-11-23T00:00:00Z");
  assert.equal(ledgerRangeStart("7", now), "2026-11-16T00:00:00.000");
  assert.equal(ledgerRangeStart("90", now), "2026-08-25T00:00:00.000");
  assert.equal(ledgerRangeStart("0", now), null);
  assert.equal(ledgerRangeStart("5000", now), null);
  assert.equal(ledgerRangeStart(undefined, now), null);
});

test("custom dates cover whole days in the viewer's zone, in either order", () => {
  const now = new Date("2026-11-23T00:00:00Z");
  // GMT+8 (offset -480): Nov 1 00:00 local = Oct 31 16:00 UTC; end is Nov 24 00:00 local.
  assert.deepEqual(ledgerWindow({ from: "2026-11-01", to: "2026-11-23", tz: "-480" }, now),
    { start: "2026-10-31T16:00:00.000", end: "2026-11-23T16:00:00.000" });
  assert.deepEqual(ledgerWindow({ from: "2026-11-23", to: "2026-11-01", tz: "-480" }, now),
    { start: "2026-10-31T16:00:00.000", end: "2026-11-23T16:00:00.000" });
});

test("broken custom dates fall back to the preset", () => {
  const now = new Date("2026-11-23T00:00:00Z");
  assert.deepEqual(ledgerWindow({ from: "11/01", to: "2026-11-23", days: "7" }, now), { start: "2026-11-16T00:00:00.000", end: null });
});
