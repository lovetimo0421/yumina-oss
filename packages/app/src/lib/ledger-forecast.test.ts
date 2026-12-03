import test from "node:test";
import assert from "node:assert/strict";
import { ledgerForecast, ledgerRangeQuery } from "./ledger-forecast";

const now = Date.parse("2026-11-23T00:00:00Z");

test("no spending this week has nothing to forecast", () => {
  assert.deepEqual(ledgerForecast(500, 0, null, now), { kind: "none" });
});

test("a balance that outlasts the next drop says so", () => {
  assert.deepEqual(ledgerForecast(1000, 100, "2026-11-29T00:00:00Z", now), { kind: "drop" });
});

test("a balance that runs out before the drop counts the days and warns", () => {
  assert.deepEqual(ledgerForecast(250, 100, "2026-11-29T00:00:00Z", now), { kind: "days", days: 2, short: true });
});

test("without a scheduled drop it just counts the days", () => {
  assert.deepEqual(ledgerForecast(250, 100, null, now), { kind: "days", days: 2, short: false });
});

test("the range becomes the endpoints' query, with the viewer's zone", () => {
  assert.equal(ledgerRangeQuery(30, -480), "days=30&tz=-480");
  assert.equal(ledgerRangeQuery({ from: "2026-11-01", to: "2026-11-23" }, -480), "from=2026-11-01&to=2026-11-23&tz=-480");
});
