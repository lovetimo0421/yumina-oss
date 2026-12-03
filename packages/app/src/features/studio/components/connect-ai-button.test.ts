import assert from "node:assert/strict";
import test from "node:test";
import { barMarks } from "./connect-ai-button";

test("the bar shows makers' marks: connected ones first, then the usual three", () => {
  assert.deepEqual(barMarks([]), ["claude", "chatgpt", "cursor"]);
  assert.deepEqual(barMarks(["Claude Code (yumina)"]), ["claude", "chatgpt", "cursor"], "Claude Code shows Anthropic's mark, not its mascot");
  assert.deepEqual(barMarks(["Codex"]), ["chatgpt", "claude", "cursor"]);
  assert.deepEqual(barMarks(["DeepSeek", "Cursor"]), ["deepseek", "cursor", "claude"]);
  assert.deepEqual(barMarks(["OpenCode", "my token"]), ["claude", "chatgpt", "cursor"], "an AI it cannot name never turns the bar into a robot");
  assert.deepEqual(barMarks(["Grok", "Google Antigravity"]), ["grok", "antigravity", "claude"]);
});
