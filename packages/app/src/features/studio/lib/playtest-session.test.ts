import assert from "node:assert/strict";
import test from "node:test";
import { sessionDigest } from "./playtest-session";
import type { RuntimeRecord } from "./runtime-records";

const rec = (over: Partial<RuntimeRecord>): RuntimeRecord => ({
  id: crypto.randomUUID(), sessionId: "s", kind: "turn", at: "", turnCount: null, firedIds: [], injectedEntryIds: null,
  changes: [], trace: null, prompt: null, storyEvents: [], repaired: false, state: null, ...over,
});

test("sessionDigest: fired behaviors newest first, each with what it moved", () => {
  const r1 = rec({
    id: "a", turnCount: 1, firedIds: ["greet"],
    changes: [{ variableId: "aff", oldValue: 10, newValue: 12 }],
    trace: { sources: [{ kind: "ai" }], dropped: [], rejected: [], aiWrote: ["aff"], judge: [] },
  });
  const r2 = rec({
    id: "b", turnCount: 2, firedIds: ["bond", "bell"],
    changes: [{ variableId: "aff", oldValue: 12, newValue: 17 }, { variableId: "bag.coins", oldValue: 1, newValue: 0 }],
    trace: { sources: [{ kind: "rule", ids: ["bond"] }, { kind: "ai" }], dropped: [], rejected: [], aiWrote: ["bag"], judge: [] },
  });
  const out = sessionDigest([r1, r2]);
  assert.deepEqual(out.fired.map((f) => [f.turn, f.ruleId, f.changes.map((c) => c.rootId + c.subPath)]), [
    [2, "bond", ["aff"]],
    [2, "bell", []],
    [1, "greet", []],
  ]);
  assert.deepEqual(out.log.map((l) => [l.recordId, l.changes.length]), [["b", 2], ["a", 1]]);
  assert.equal(out.log[0]!.changes[0]!.delta, 5);
});

test("sessionDigest: an older server's trace still names the behavior; restores are not turns", () => {
  const old = rec({
    firedIds: null,
    changes: [{ variableId: "hp", oldValue: 5, newValue: 4 }],
    trace: { sources: [{ kind: "rule", ids: ["poison"] }], dropped: [], rejected: [], aiWrote: [], judge: [] },
  });
  const out = sessionDigest([rec({ kind: "restore" }), old]);
  assert.deepEqual(out.fired.map((f) => [f.turn, f.ruleId]), [[2, "poison"]]);
  assert.equal(out.log.length, 1);
});
