import assert from "node:assert/strict";
import test from "node:test";
import { reassertRuleWrites } from "./messages.js";

test("a reply rule's set lands after a behavior that cleared the same variable this turn", () => {
  const applied: unknown[] = [];
  const stateManager = { applyEffects: (effects: never[]) => { applied.push(...effects); return effects.map((e: { variableId: string; value: unknown }) => ({ variableId: e.variableId, oldValue: "", newValue: e.value })); } };
  const ruleWrites = [
    { variableId: "choices", operation: "set", value: "A|B|C" },
    { variableId: "log", operation: "push", value: "line" },
    { variableId: "mood", operation: "set", value: "calm" },
  ] as never[];
  // A "clear on player message" behavior emptied choices and appended to log; mood was untouched.
  const out = reassertRuleWrites(stateManager as never, ruleWrites, [{ variableId: "choices" }, { variableId: "log" }]);
  assert.deepEqual(out.map((c) => c.variableId), ["choices"], "only the cleared set comes back; a push is never applied twice");
  assert.equal(applied.length, 1);
  assert.deepEqual(reassertRuleWrites(stateManager as never, ruleWrites, []), [], "no behavior touched them: nothing to do");
});
