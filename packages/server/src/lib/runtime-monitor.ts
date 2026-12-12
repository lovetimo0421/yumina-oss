import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { cpus } from "node:os";
import { runtimeIdentity } from "./runtime-identity.js";

/** A fixed piece of integer work, the same on every replica and every sample. */
function fixedWork(): number {
  let x = 0x9e3779b9 | 0;
  for (let i = 0; i < 200_000; i++) {
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    x = Math.imul(x, 0x85ebca6b) + i | 0;
  }
  return x;
}

/** How fast this machine runs the fixed work, in runs per second of one core.
 *  Replicas of one deploy serve equal traffic yet differed 3x in CPU use
 *  (2026-12-06, 2026-12-07) and the logs could not say whether the machine was
 *  slower or the process was doing more. Equal scores mean more work; a low
 *  score means a slow or crowded host. The best of several short runs is kept:
 *  a run interrupted by other work only ever looks slower, never faster.
 *  About a millisecond per sample. */
export function measureHostSpeed(runs = 5, clock: () => number = () => performance.now()): number {
  let best = Infinity, sink = 0;
  for (let i = 0; i < runs; i++) {
    const start = clock();
    sink ^= fixedWork();
    const elapsed = clock() - start;
    if (elapsed > 0 && elapsed < best) best = elapsed;
  }
  void sink;
  return Number.isFinite(best) ? Math.round(1000 / best) : 0;
}

type DelaySample = { p95_ms: number; max_ms: number; timer_drift_ms: number };
export function classifyRuntimeSample(sample: DelaySample): "event_loop_lag" | "server_runtime" {
  return sample.p95_ms >= 50 || sample.max_ms >= 1000 || sample.timer_drift_ms >= 1000
    ? "event_loop_lag" : "server_runtime";
}

/** Low-volume per-process heartbeat, including healthy periods. A p95-only
 * alert misses individual long freezes; timer drift also catches pauses before
 * the histogram's delayed sample runs. A stalled process reports on recovery. */
export function startRuntimeMonitor(
  report: (event: "event_loop_lag" | "server_runtime", properties: Record<string, unknown>) => void,
  intervalMs = 30_000,
): () => void {
  // Compile the fixed work before the first measured sample.
  for (let i = 0; i < 20; i++) fixedWork();
  const cpu0 = cpus()[0];
  const host = { cpu_model: cpu0?.model.trim().slice(0, 80) ?? "unknown", cpu_count: cpus().length };
  const histogram = monitorEventLoopDelay({ resolution: 20 });
  histogram.enable();
  let lastTime = performance.now();
  let lastCpu = process.cpuUsage();
  let lastUtilization = performance.eventLoopUtilization();
  const timer = setInterval(() => {
    const now = performance.now(), windowMs = now - lastTime;
    const cpu = process.cpuUsage(), utilization = performance.eventLoopUtilization();
    const deltaUtilization = performance.eventLoopUtilization(utilization, lastUtilization);
    const memory = process.memoryUsage();
    const delay = {
      p95_ms: Math.round(histogram.percentile(95) / 1e6),
      max_ms: Math.round(histogram.max / 1e6),
      timer_drift_ms: Math.max(0, Math.round(windowMs - intervalMs)),
    };
    const properties = {
      ...runtimeIdentity, ...delay,
      window_ms: Math.round(windowMs),
      cpu_cores: (cpu.user + cpu.system - lastCpu.user - lastCpu.system) / (windowMs * 1000),
      event_loop_utilization: deltaUtilization.utilization,
      rss_bytes: memory.rss, heap_used_bytes: memory.heapUsed,
      uptime_seconds: Math.round(process.uptime()),
      host_speed: measureHostSpeed(), ...host,
    };
    histogram.reset();
    lastTime = now; lastCpu = cpu; lastUtilization = utilization;
    try { report(classifyRuntimeSample(delay), properties); } catch { /* diagnostics cannot crash a server */ }
  }, intervalMs);
  timer.unref();
  return () => { clearInterval(timer); histogram.disable(); };
}
