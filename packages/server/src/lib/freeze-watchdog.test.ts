import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startFreezeWatchdog } from "./freeze-watchdog.js";

const child = fileURLToPath(new URL("./__fixtures__/freeze-child.ts", import.meta.url));

test("a main thread stuck in one call is reported with its stack, then the process is killed", async () => {
  const run = spawn(process.execPath, [...process.execArgv.filter((a) => !a.startsWith("--test")), child], {
    env: { ...process.env, FREEZE_LIMIT_MS: "1500" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  run.stdout.on("data", (chunk) => { out += chunk; });
  const started = Date.now();
  const exit = await new Promise<{ code: number | null; signal: string | null }>((resolve) => {
    const guard = setTimeout(() => { run.kill("SIGKILL"); resolve({ code: null, signal: "test-timeout" }); }, 30_000);
    run.on("exit", (code, signal) => { clearTimeout(guard); resolve({ code, signal }); });
  });
  assert.notEqual(exit.signal, "test-timeout", "the stuck child was never killed");
  assert.ok(exit.code !== 0, "a killed process must not look like a clean exit");
  const line = out.split("\n").find((l) => l.startsWith("[FREEZE] "));
  assert.ok(line, `no [FREEZE] line in: ${out}`);
  const report = JSON.parse(line!.slice("[FREEZE] ".length));
  assert.equal(report.replica_id, "child");
  assert.ok(report.stuck_ms >= 1500);
  assert.equal(report.frames[0].function, "hangForever");
  assert.ok(Date.now() - started < 20_000);
});

test("off when the limit is 0, and stops cleanly", () => {
  const stop = startFreezeWatchdog({ limitMs: 0 });
  stop();
  const stop2 = startFreezeWatchdog({ limitMs: 60_000 });
  stop2();
});

test("the watcher counts time without a beat, on its own clock", async () => {
  const { watchCheck } = await import("./freeze-watchdog.js");
  const state = { beat: 0, changedAt: 0, checkedAt: 0 };
  let now = 0;
  // Beats every second: never stuck.
  for (let b = 1; b <= 60; b++) { now += 1_000; assert.equal(watchCheck(state, now, b, 30_000), null); }
  // No beat for 30 checks of one second each: stuck.
  let verdict: number | null = null;
  for (let i = 0; i < 30 && verdict === null; i++) { now += 1_000; verdict = watchCheck(state, now, 60, 30_000); }
  assert.equal(verdict, 30_000);
});

test("a pause of the whole process (the watcher did not run either) is not a freeze", async () => {
  const { watchCheck } = await import("./freeze-watchdog.js");
  const state = { beat: 5, changedAt: 0, checkedAt: 0 };
  // The host paused the process for 2 minutes: the first check after it sees an old beat.
  assert.equal(watchCheck(state, 120_000, 5, 30_000), null);
  // The main thread resumes and beats again: fine.
  assert.equal(watchCheck(state, 121_000, 6, 30_000), null);
  // But if it then stays silent for 30 s of the watcher's own running time, it is stuck.
  let verdict: number | null = null;
  let now = 121_000;
  for (let i = 0; i < 30 && verdict === null; i++) { now += 1_000; verdict = watchCheck(state, now, 6, 30_000); }
  assert.equal(verdict, 30_000);
});
