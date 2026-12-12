import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { addConnection, dispatchJob, NO_OUTPUT_TIMEOUT_MS, submitEvent, takeRemoteJob, type BridgeEvent, type BridgeJob } from "./registry.js";

const PAYLOAD = { model: "qwen3.5:9b", messages: [{ role: "user", content: "Hi" }] };

/** A fake tab: records the jobs it got and the cancels it was told about. */
function tab(userId: string) {
  const jobs: BridgeJob[] = [];
  const cancels: string[] = [];
  const stop = addConnection(userId, (job) => jobs.push(job), (requestId) => cancels.push(requestId));
  return { jobs, cancels, stop };
}

test("a turn the player stops tells the tab to cancel it, and its late tokens are refused", async () => {
  const userId = `u-${randomUUID()}`;
  const t = tab(userId);
  const ctrl = new AbortController();
  const seen: BridgeEvent[] = [];
  try {
    const run = (async () => {
      for await (const e of dispatchJob(userId, PAYLOAD, ctrl.signal)) seen.push(e);
    })();
    await new Promise((r) => setImmediate(r));
    const requestId = t.jobs[0]!.requestId;
    assert.equal(submitEvent({ kind: "chunk", requestId, delta: "Once" }), "ok");
    await new Promise((r) => setImmediate(r));
    ctrl.abort();
    await run;

    assert.deepEqual(t.cancels, [requestId]);
    assert.deepEqual(seen.map((e) => e.kind), ["chunk"]);
    // The model kept writing for a moment: those reports are dropped and say so.
    assert.equal(submitEvent({ kind: "chunk", requestId, delta: " upon" }), "cancelled");
    assert.equal(submitEvent({ kind: "done", requestId }), "cancelled");
  } finally {
    t.stop();
  }
});

test("a caller that stops reading early cancels the job too", async () => {
  const userId = `u-${randomUUID()}`;
  const t = tab(userId);
  try {
    const stream = dispatchJob(userId, PAYLOAD);
    const first = stream.next();
    await new Promise((r) => setImmediate(r));
    const requestId = t.jobs[0]!.requestId;
    submitEvent({ kind: "chunk", requestId, delta: "Hi" });
    assert.equal((await first).value?.kind, "chunk");
    await stream.return(undefined);
    assert.deepEqual(t.cancels, [requestId]);
  } finally {
    t.stop();
  }
});

test("a finished or failed turn is not cancelled", async () => {
  const userId = `u-${randomUUID()}`;
  for (const last of ["done", "error"] as const) {
    const t = tab(userId);
    try {
      const run = (async () => {
        const kinds: string[] = [];
        for await (const e of dispatchJob(userId, PAYLOAD)) kinds.push(e.kind);
        return kinds;
      })();
      await new Promise((r) => setImmediate(r));
      const requestId = t.jobs[0]!.requestId;
      submitEvent({ kind: "chunk", requestId, delta: "Hi" });
      submitEvent(last === "done" ? { kind: "done", requestId } : { kind: "error", requestId, message: "boom" });
      assert.deepEqual(await run, ["chunk", last]);
      assert.deepEqual(t.cancels, []);
    } finally {
      t.stop();
    }
  }
});

test("a tab that goes quiet past the timeout is told to stop, and the player hears why", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const userId = `u-${randomUUID()}`;
  const fake = tab(userId);
  try {
    const run = (async () => {
      const events: BridgeEvent[] = [];
      for await (const e of dispatchJob(userId, PAYLOAD)) events.push(e);
      return events;
    })();
    await Promise.resolve();
    const requestId = fake.jobs[0]!.requestId;
    t.mock.timers.tick(180_000);
    const events = await run;
    assert.equal(events.at(-1)?.kind, "error");
    assert.deepEqual(fake.cancels, [requestId]);
    assert.equal(submitEvent({ kind: "chunk", requestId, delta: "late" }), "cancelled");
  } finally {
    fake.stop();
    t.mock.timers.reset();
  }
});

/** Advance mocked time a step at a time, letting the waiting loop run between steps. */
async function advance(t: { mock: { timers: { tick(ms: number): void } } }, ms: number, step = 10_000) {
  for (let left = ms; left > 0; left -= step) {
    t.mock.timers.tick(Math.min(step, left));
    for (let i = 0; i < 5; i++) await Promise.resolve();
  }
}

test("a tab that keeps saying it is working outlives the inactivity timeout, and the turn sees nothing of it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const userId = `u-${randomUUID()}`;
  const fake = tab(userId);
  try {
    const run = (async () => {
      const events: BridgeEvent[] = [];
      for await (const e of dispatchJob(userId, PAYLOAD)) events.push(e);
      return events;
    })();
    await Promise.resolve();
    const requestId = fake.jobs[0]!.requestId;
    // Six minutes of loading and prefill, the tab checking in every 30s.
    for (let s = 0; s < 12; s++) {
      await advance(t, 30_000);
      assert.equal(submitEvent({ kind: "working", requestId }), "ok");
    }
    assert.deepEqual(fake.cancels, [], "still waiting after twice the inactivity timeout");
    submitEvent({ kind: "chunk", requestId, delta: "At last" });
    submitEvent({ kind: "done", requestId });
    const events = await run;
    assert.deepEqual(events.map((e) => e.kind), ["chunk", "done"], "working never reaches the turn");
    assert.deepEqual(fake.cancels, []);
  } finally {
    fake.stop();
    t.mock.timers.reset();
  }
});

test("a runtime that never writes while the tab stays alive ends at the no-output cap and is cancelled", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const userId = `u-${randomUUID()}`;
  const fake = tab(userId);
  try {
    let finished = false;
    const run = (async () => {
      const events: BridgeEvent[] = [];
      for await (const e of dispatchJob(userId, PAYLOAD)) events.push(e);
      finished = true;
      return events;
    })();
    await Promise.resolve();
    const requestId = fake.jobs[0]!.requestId;
    for (let s = 0; s < NO_OUTPUT_TIMEOUT_MS / 30_000 - 1; s++) {
      await advance(t, 30_000);
      submitEvent({ kind: "working", requestId });
    }
    assert.equal(finished, false, "not before the cap");
    await advance(t, 30_000);
    const events = await run;
    assert.equal(events.length, 1);
    assert.equal(events[0]!.kind, "error");
    assert.match((events[0] as { message: string }).message, /wrote nothing for 15 minutes/);
    assert.deepEqual(fake.cancels, [requestId]);
    assert.equal(submitEvent({ kind: "working", requestId }), "cancelled", "a late working report hears the turn is over");
  } finally {
    fake.stop();
    t.mock.timers.reset();
  }
});

test("a model that keeps writing is never cut off by the no-output cap", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const userId = `u-${randomUUID()}`;
  const fake = tab(userId);
  try {
    const run = (async () => {
      const kinds: string[] = [];
      for await (const e of dispatchJob(userId, PAYLOAD)) kinds.push(e.kind);
      return kinds;
    })();
    await Promise.resolve();
    const requestId = fake.jobs[0]!.requestId;
    // Twice the cap of slow but steady writing, one batch a minute.
    const minutes = (2 * NO_OUTPUT_TIMEOUT_MS) / 60_000;
    for (let m = 0; m < minutes; m++) {
      await advance(t, 60_000);
      assert.equal(submitEvent({ kind: "chunk", requestId, delta: "." }), "ok");
    }
    submitEvent({ kind: "done", requestId });
    const kinds = await run;
    assert.equal(kinds.length, minutes + 1);
    assert.equal(kinds.at(-1), "done");
    assert.deepEqual(fake.cancels, []);
  } finally {
    fake.stop();
    t.mock.timers.reset();
  }
});

// A published job is heard by every instance holding a connection for the
// player. Before the claim, each one delivered it: two tabs ran the same turn
// and their tokens were saved interleaved ("w1w1 w2 w2 ..."), seen on prod
// 2026-12-06 during a deploy.
test("a published job reaches a tab only on the instance that claims it", async () => {
  const userId = `u-${randomUUID()}`;
  const t = tab(userId);
  try {
    const job: BridgeJob = { requestId: randomUUID(), payload: PAYLOAD };
    const claimed = new Set<string>();
    const claim = async (id: string) => (claimed.has(id) ? false : Boolean(claimed.add(id)));
    assert.equal(await takeRemoteJob(userId, job, claim), true, "the first instance to claim delivers");
    assert.equal(await takeRemoteJob(userId, job, claim), false, "a second instance hearing it stands down");
    assert.equal(t.jobs.length, 1);
  } finally {
    t.stop();
  }
});

test("an instance without the player's tab never claims the job away from one that has it", async () => {
  let asked = 0;
  const job: BridgeJob = { requestId: randomUUID(), payload: PAYLOAD };
  assert.equal(await takeRemoteJob(`u-${randomUUID()}`, job, async () => { asked += 1; return true; }), false);
  assert.equal(asked, 0);
});
