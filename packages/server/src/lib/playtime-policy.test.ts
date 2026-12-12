import test from "node:test";
import assert from "node:assert/strict";
import { playtimeCounts, playtimeDecision } from "./playtime-policy.js";
test("lease ownership, repeated heartbeat, stale requests and suspended tabs", () => {
  const at = new Date("2026-04-01T23:59:55Z"),
    next = new Date(+at + 15000);
  const lease = { leaseId: "a", seenAt: at, syncedAt: at };
  assert.equal(playtimeDecision(lease, "tick", "b", next).accepted, false);
  assert.equal(playtimeDecision(lease, "resume", "b", next).accepted, false);
  assert.equal(playtimeDecision(lease, "tick", "a", next).deltaSeconds, 15);
  assert.equal(
    playtimeDecision(
      { ...lease, seenAt: next, syncedAt: next },
      "tick",
      "a",
      next,
    ).deltaSeconds,
    0,
  );
  assert.equal(
    playtimeDecision(
      { ...lease, seenAt: next, syncedAt: next },
      "tick",
      "a",
      at,
    ).accepted,
    false,
  );
  assert.equal(
    playtimeDecision(lease, "tick", "a", new Date(+at + 91_000)).deltaSeconds,
    0,
  );
  assert.equal(
    playtimeDecision(lease, "resume", "b", new Date(+at + 76_000)).accepted,
    true,
  );
});

test("reacquiring the same lease after a failed tick preserves elapsed playtime", () => {
  const at = new Date("2026-09-16T00:00:00Z");
  const lease = { leaseId: "a", seenAt: at, syncedAt: at };
  assert.equal(playtimeDecision(lease, "resume", "a", new Date(+at + 20_000), true).deltaSeconds, 20);
  assert.equal(playtimeDecision(lease, "resume", "b", new Date(+at + 76_000)).deltaSeconds, 0);
  assert.equal(playtimeDecision(lease, "resume", "a", new Date(+at + 91_000)).deltaSeconds, 0);
});

test("resuming after suspension cannot credit hidden time when pause was lost", () => {
  const at = new Date("2026-09-16T00:00:00Z");
  const lease = { leaseId: "a", seenAt: at, syncedAt: at };
  const resume = playtimeDecision(lease, "resume", "a", new Date(+at + 65_000));
  assert.equal(resume.accepted, true);
  assert.equal(resume.deltaSeconds, 0);
  assert.equal(resume.syncedAt?.getTime(), +at + 65_000);
});

test("pause reports the awarded boundary even though the route releases its lease", () => {
  const at = new Date("2026-09-16T00:00:00Z");
  const pause = playtimeDecision({leaseId:"a",seenAt:new Date(+at+15_900),syncedAt:new Date(+at+15_000)},"pause","a",new Date(+at+16_500));
  assert.equal(pause.active,false);
  assert.equal(pause.deltaSeconds,1);
  assert.equal(pause.syncedAt?.getTime(),+at+16_000);
});

test("heartbeat rounding carries fractional seconds into the next tick", () => {
  const at = new Date("2026-09-16T00:00:00Z");
  const first = playtimeDecision({ leaseId: "a", seenAt: at, syncedAt: at }, "tick", "a", new Date(+at + 15_900));
  assert.equal(first.deltaSeconds, 15);
  assert.equal(first.syncedAt?.getTime(), +at + 15_000);
  const second = playtimeDecision({ leaseId: "a", seenAt: new Date(+at + 15_900), syncedAt: first.syncedAt! }, "tick", "a", new Date(+at + 31_800));
  assert.equal(second.deltaSeconds, 16);
  assert.equal(second.syncedAt?.getTime(), +at + 31_000);
});

test("several sessions open at once: only the one last played in counts", () => {
  const t = (iso: string) => new Date(iso);
  const a = { id: "a", lastTurnAt: t("2026-12-04T10:00:00Z") };
  const b = { id: "b", lastTurnAt: t("2026-12-04T10:05:00Z") };
  const c = { id: "c", lastTurnAt: null };
  // Alone, a session counts.
  assert.equal(playtimeCounts(a, []), true);
  // Of two, the one with the later turn counts and the other does not.
  assert.equal(playtimeCounts(a, [b]), false);
  assert.equal(playtimeCounts(b, [a]), true);
  // A session nobody has taken a turn in gives way to one that has.
  assert.equal(playtimeCounts(c, [a]), false);
  assert.equal(playtimeCounts(a, [c]), true);
  // Exactly one of any set counts, a tie included.
  const tie = { id: "d", lastTurnAt: a.lastTurnAt };
  const all = [a, b, c, tie];
  assert.equal(all.filter((x) => playtimeCounts(x, all.filter((y) => y !== x))).length, 1);
  assert.equal([a, tie].filter((x) => playtimeCounts(x, [a, tie].filter((y) => y !== x))).length, 1);
});

test("a 30 second heartbeat credits the same time as a 15 second one, and survives one lost beat", () => {
  const at = new Date("2026-12-07T00:00:00.000Z");
  const run = (stepMs: number, beats: number, skip = -1) => {
    let lease = { leaseId: "a", seenAt: at, syncedAt: at }, total = 0;
    for (let i = 1; i <= beats; i++) {
      if (i === skip) continue;
      const now = new Date(+at + i * stepMs);
      const d = playtimeDecision(lease, "tick", "a", now);
      assert.equal(d.accepted, true);
      total += d.deltaSeconds;
      lease = { leaseId: "a", seenAt: now, syncedAt: d.syncedAt! };
    }
    return total;
  };
  assert.equal(run(15_000, 20), 300);
  assert.equal(run(30_000, 10), 300);
  assert.equal(run(30_000, 10, 4), 300, "the beat after a lost one carries its seconds");
  // One late beat (60 s since the last) does not hand the session to another tab.
  const held = playtimeDecision({ leaseId: "a", seenAt: at, syncedAt: at }, "resume", "b", new Date(+at + 60_000));
  assert.equal(held.reason, "lease-held");
});
