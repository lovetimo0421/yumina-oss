import { test } from "node:test";
import assert from "node:assert/strict";
import { PlayOpenTrace } from "./play-open-trace";

test("a quick open is not reported", () => {
  const trace = new PlayOpenTrace(1000);
  for (let t = 1016; t <= 2200; t += 16) trace.frame(t);
  trace.step("session-response", 1400);
  assert.equal(trace.report(2200, "ready"), null);
});

test("a freeze is reported with the step it began after", () => {
  const trace = new PlayOpenTrace(0);
  trace.frame(16);
  trace.step("session-response", 500);
  trace.frame(516);
  trace.step("state-set", 520);
  // Nothing is drawn for 9.6 seconds: the px_ recording of 2026-12-05 14:34.
  trace.frame(10_120);
  trace.step("renderer-mounted", 10_130);
  trace.frame(10_146);
  const report = trace.report(10_900, "ready");
  assert.ok(report);
  assert.equal(report.longest_stall_ms, 9604);
  assert.equal(report.stall_after, "session-response");
  assert.equal(report.stall_at_ms, 516);
  assert.equal(report.total_ms, 10_900);
  assert.equal(report.steps, "start:0,session-response:500,state-set:520,renderer-mounted:10130");
  assert.equal(report.was_hidden, false);
});

test("the stretch still running when the open ends counts", () => {
  const trace = new PlayOpenTrace(0);
  trace.frame(16);
  const report = trace.report(5000, "timeout");
  assert.ok(report);
  assert.equal(report.longest_stall_ms, 4984);
  assert.equal(report.stall_after, "start");
  assert.equal(report.outcome, "timeout");
});

test("time spent with the page hidden is not a stall", () => {
  const trace = new PlayOpenTrace(0);
  trace.frame(16);
  trace.visibility(true);
  trace.visibility(false);
  // The first frame back, 20 seconds later, closes a gap the player caused.
  trace.frame(20_016);
  trace.frame(20_032);
  const report = trace.report(20_100, "ready");
  assert.ok(report);
  assert.equal(report.was_hidden, true);
  assert.ok(report.longest_stall_ms < 100);
});

test("a step is recorded once, at its first time", () => {
  const trace = new PlayOpenTrace(0);
  trace.step("renderer-mounted", 100);
  trace.step("renderer-mounted", 9000);
  const report = trace.report(9500, "ready");
  assert.ok(report);
  assert.equal(report.steps, "start:0,renderer-mounted:100");
});
