import assert from "node:assert/strict";
import test from "node:test";
import { classifyRuntimeSample, measureHostSpeed, startRuntimeMonitor } from "./runtime-monitor.js";

test("a severe individual freeze is reported even when the percentile looks healthy", () => {
  assert.equal(classifyRuntimeSample({ p95_ms: 32, max_ms: 1201, timer_drift_ms: 0 }), "event_loop_lag");
});
test("a timer delayed by a host pause is reported even before the histogram records it", () => {
  assert.equal(classifyRuntimeSample({ p95_ms: 20, max_ms: 30, timer_drift_ms: 120_000 }), "event_loop_lag");
});
test("sustained lag remains visible, while a healthy sample is a heartbeat", () => {
  assert.equal(classifyRuntimeSample({ p95_ms: 75, max_ms: 90, timer_drift_ms: 20 }), "event_loop_lag");
  assert.equal(classifyRuntimeSample({ p95_ms: 20, max_ms: 50, timer_drift_ms: 1 }), "server_runtime");
});

test("runtime samples identify their process and continue if a telemetry send throws", async () => {
  let count = 0;
  let finish!: (properties: Record<string, unknown>) => void;
  const next = new Promise<Record<string, unknown>>((resolve) => { finish = resolve; });
  const keepAlive = setTimeout(() => {}, 2000);
  const stop = startRuntimeMonitor((_event, properties) => {
    if (++count === 1) throw new Error("telemetry offline");
    finish(properties);
  }, 20);
  try {
    const properties = await next;
    assert.equal(properties.process_id, process.pid);
    assert.equal(typeof properties.replica_id, "string");
    assert.equal(typeof properties.boot_id, "string");
    assert.ok(Number.isFinite(properties.cpu_cores));
    assert.ok((properties.host_speed as number) > 0);
    assert.equal(typeof properties.cpu_model, "string");
    assert.ok((properties.cpu_count as number) >= 1);
    assert.ok(Number.isFinite(properties.event_loop_utilization));
    assert.ok(Number(properties.rss_bytes) > 0);
  } finally { stop(); clearTimeout(keepAlive); }
});

test("host speed keeps the fastest of its runs, so an interrupted run cannot make a machine look slow", () => {
  // Five runs taking 4, 2, 9, 2.5 and 40 ms: the 2 ms run is the machine's speed.
  const times = [0, 4, 10, 12, 20, 29, 30, 32.5, 40, 80];
  let i = 0;
  assert.equal(measureHostSpeed(5, () => times[i++]!), 500);
  // A clock too coarse to see the work reports nothing instead of infinity.
  assert.equal(measureHostSpeed(3, () => 7), 0);
  const real = measureHostSpeed();
  assert.ok(real > 0 && Number.isFinite(real));
});
