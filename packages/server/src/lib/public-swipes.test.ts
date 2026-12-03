import test from "node:test";
import assert from "node:assert/strict";
import { publicSwipes } from "./public-swipes.js";

test("public replay swipes exclude private validation evidence, baseline and saved thinking", () => {
  const swipe = { content: "Story", stateSnapshot: { variables: { hp: 5 } }, stateValidation: { originalRaw: "private", usageLogIds: ["private"] }, generationState: { private: true }, variableAudit: { private: true }, thought: true };
  assert.deepEqual(publicSwipes([swipe]), [{ content: "Story", stateSnapshot: { variables: { hp: 5 } } }]);
  assert.ok(swipe.stateValidation);
});

test("public replay swipes drop the care check's verdict", () => {
  assert.deepEqual(publicSwipes([{ content: "Story", care: "crisis" }]), [{ content: "Story" }]);
});

test("historical swipes and empty collections remain compatible", () => {
  assert.deepEqual(publicSwipes(null), []);
  assert.deepEqual(publicSwipes([{ content: "Old", stateValidation: undefined }]), [{ content: "Old" }]);
});
