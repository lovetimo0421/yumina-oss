import { Worker } from "node:worker_threads";

/**
 * A process whose main thread is stuck in one synchronous call is alive to the
 * platform but serves nobody: on 2026-12-08 every replica sat 20-40 minutes in
 * one regex exec, refusing connections, logging nothing, never restarted.
 *
 * The main thread bumps a shared counter every second. A worker thread (its
 * own event loop, unaffected by the main one) checks the counter; once it has
 * not moved for `limitMs`, the worker pauses the main thread through the
 * in-process inspector, writes the stuck stack straight to stdout (console.log
 * in a worker goes through the main thread, which is the one that is stuck),
 * and kills the process so Railway starts a fresh one.
 */
/** What the watcher remembers between its once-a-second checks. */
export interface WatchState {
  /** The main thread's last beat count, when it changed, and when the watcher last ran (monotonic ms). */
  beat: number;
  changedAt: number;
  checkedAt: number;
}

/**
 * One check: how long the main thread has gone without a beat, or null when it
 * has not been long enough. Monotonic time, never the wall clock (a clock step
 * is not a freeze). The beat is a count, not a time. When the watcher itself
 * did not run for a while, the whole process was paused (the host, a
 * migration): the main thread gets a fresh start instead of being killed for
 * the pause.
 */
// Self-contained: its source is copied into the watcher thread.
export function watchCheck(state: WatchState, now: number, beat: number, limitMs: number, pausedAfterMs = 5_000): number | null {
  // A watcher that did not run for pausedAfterMs was paused with the whole process.
  if (now - state.checkedAt > pausedAfterMs) state.changedAt = now;
  state.checkedAt = now;
  if (beat !== state.beat) {
    state.beat = beat;
    state.changedAt = now;
  }
  const stuckMs = now - state.changedAt;
  return stuckMs >= limitMs ? Math.round(stuckMs) : null;
}

export function startFreezeWatchdog(options: { limitMs: number; identity?: Record<string, unknown> }): () => void {
  if (!(options.limitMs > 0)) return () => {};
  const beat = new Int32Array(new SharedArrayBuffer(4));
  const timer = setInterval(() => Atomics.add(beat, 0, 1), 1_000);
  timer.unref();
  const worker = new Worker(WATCHER, {
    eval: true,
    workerData: { beat, limitMs: options.limitMs, identity: options.identity ?? {} },
  });
  worker.unref();
  worker.on("error", (error) => console.error("[FREEZE] watchdog thread failed:", error));
  return () => { clearInterval(timer); void worker.terminate(); };
}

const WATCHER = String.raw`
const { workerData } = require("node:worker_threads");
const { Session } = require("node:inspector");
const { writeSync } = require("node:fs");
const { beat, limitMs, identity } = workerData;
const watchCheck = ${watchCheck.toString()};
const state = { beat: Atomics.load(beat, 0), changedAt: performance.now(), checkedAt: performance.now() };
let fired = false;
const check = setInterval(() => {
  if (fired) return;
  const stuckMs = watchCheck(state, performance.now(), Atomics.load(beat, 0), limitMs);
  if (stuckMs === null) return;
  fired = true;
  clearInterval(check);
  const report = { ...identity, stuck_ms: stuckMs, frames: [] };
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    try { writeSync(1, "[FREEZE] " + JSON.stringify(report) + "\n"); } catch {}
    process.kill(process.pid, "SIGKILL");
  };
  try {
    const session = new Session();
    session.connectToMainThread();
    session.on("Debugger.paused", (message) => {
      report.frames = message.params.callFrames.slice(0, 15).map((f) => ({
        function: f.functionName || "(anonymous)",
        source: (f.url || "").split(/[?#]/)[0].slice(-160),
        line: f.location.lineNumber + 1,
        column: (f.location.columnNumber || 0) + 1,
      }));
      finish();
    });
    session.post("Debugger.enable", () => session.post("Debugger.pause"));
  } catch (error) {
    report.error = String(error && error.message || error);
    finish();
  }
  // The pause needs the main thread to reach an interrupt check; do not wait on it forever.
  setTimeout(finish, 5000);
}, 1000);
`;
