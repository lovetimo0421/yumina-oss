import test from "node:test";
import assert from "node:assert/strict";
import { addThought, MAX_REASONING_CHARS } from "./message-reasoning.js";

test("streamed thinking pieces join in order", () => {
  assert.equal(addThought(addThought("", "Let me "), "think."), "Let me think.");
});

test("a runaway think keeps its start and stops growing", () => {
  const full = addThought("", "a".repeat(MAX_REASONING_CHARS + 50));
  assert.equal(full.length, MAX_REASONING_CHARS);
  assert.equal(addThought(full, "more"), full);
});
