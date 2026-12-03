import test from "node:test";
import assert from "node:assert/strict";
import { localTurnEffort, reasoningEffortForModel, resolveLocalThinking, thinkingFromName, useLocalThinkingStore } from "./thinking";
import { ThinkSplitter, lmStudioReasoningEffort, ollamaThink } from "./thinking-wire";

const kind = (id: string, extra: Record<string, unknown> = {}) => {
  const r = resolveLocalThinking({ id, ...extra });
  return `${r.kind}${r.levels ? "+levels" : ""} (${r.source})`;
};

test("what the runtime reports decides first", () => {
  // LM Studio: "off" listed means it can be switched off; several levels mean levels.
  assert.equal(kind("google/gemma-4-26b", { reasoningOptions: ["off", "on"] }), "toggle (runtime)");
  assert.equal(kind("deepseek-r1-distill", { reasoningOptions: ["on"] }), "always (runtime)");
  assert.equal(kind("openai/gpt-oss-20b", { reasoningOptions: ["low", "medium", "high"] }), "always+levels (runtime)");
  assert.equal(kind("qwen3", { reasoningOptions: ["off", "low", "medium", "high"] }), "toggle+levels (runtime)");
  // Ollama: the capability says whether, the name says how.
  assert.equal(kind("qwen3.5:9b", { thinks: true }), "toggle (runtime)");
  assert.equal(kind("gpt-oss:20b", { thinks: true }), "always+levels (runtime)");
  assert.equal(kind("my-finetune:7b", { thinks: true }), "toggle (runtime)");
  // Ollama said no: even a thinking-sounding name doesn't override it.
  assert.equal(kind("qwen3-instruct:4b", { thinks: false }), "never (runtime)");
});

test("without runtime info, the name gives it away or it doesn't think", () => {
  assert.deepEqual(thinkingFromName("qwen3.5:9b"), { kind: "toggle", levels: false });
  assert.deepEqual(thinkingFromName("deepseek-r1:14b"), { kind: "toggle", levels: false });
  assert.deepEqual(thinkingFromName("qwen/qwen3-30b-a3b-thinking-2507"), { kind: "always", levels: false });
  assert.deepEqual(thinkingFromName("gpt-oss-120b"), { kind: "always", levels: true });
  assert.deepEqual(thinkingFromName("magistral-small"), { kind: "always", levels: false });
  assert.equal(thinkingFromName("qwen3-4b-instruct-2507"), null);
  assert.equal(thinkingFromName("llama3.1:8b"), null);
  assert.equal(thinkingFromName("mistral-nemo"), null);
  assert.equal(kind("llama3.1:8b"), "never (none)");
});

test("a reply that thought while asked not to marks an unknown model as always thinking", () => {
  const r = resolveLocalThinking({ id: "llama3.1:8b" }, { thoughtWhileOff: true });
  assert.deepEqual(r, { kind: "always", levels: false, source: "reply" });
  // It doesn't override a runtime that said it can switch.
  assert.equal(resolveLocalThinking({ id: "x", reasoningOptions: ["off", "on"] }, { thoughtWhileOff: true }).kind, "toggle");
});

test("the player's setting beats detection", () => {
  assert.deepEqual(resolveLocalThinking({ id: "llama3.1:8b" }, { mode: "toggle", levels: true }), { kind: "toggle", levels: true, source: "manual" });
  assert.deepEqual(resolveLocalThinking({ id: "qwen3.5:9b", thinks: true }, { mode: "never", levels: true }), { kind: "never", levels: false, source: "manual" });
  // Levels unset keep what detection found.
  assert.equal(resolveLocalThinking({ id: "gpt-oss:20b", thinks: true }, { mode: "always" }).levels, true);
  assert.equal(resolveLocalThinking({ id: "qwen3.5:9b" }, { mode: "auto" }).source, "name");
});

test("a local turn is off until the player picks a level; one that can't be switched off runs at low", () => {
  const toggle = resolveLocalThinking({ id: "qwen3.5:9b" });
  assert.equal(localTurnEffort(toggle), "none");
  assert.equal(localTurnEffort(toggle, { effort: "high" }), "high");
  const always = resolveLocalThinking({ id: "deepseek-r1", reasoningOptions: ["on"] });
  assert.equal(localTurnEffort(always), "low");
  assert.equal(localTurnEffort(always, { effort: "medium" }), "medium");
  const never = resolveLocalThinking({ id: "llama3.1:8b" });
  assert.equal(localTurnEffort(never, { effort: "high" }), "none");
});

test("a local model's turns carry its own level, never the account-wide one", () => {
  useLocalThinkingStore.getState().setModels([{ id: "qwen3.5:9b", thinks: true }]);
  // Account default is "low"; the local model hasn't been asked to think.
  assert.equal(reasoningEffortForModel("local/qwen3.5:9b", "low"), "none");
  useLocalThinkingStore.getState().update("local/qwen3.5:9b", { effort: "medium" });
  assert.equal(reasoningEffortForModel("local/qwen3.5:9b", "none"), "medium");
  // Hosted models are untouched.
  assert.equal(reasoningEffortForModel("deepseek/deepseek-v4-flash", "high"), "high");
});

test("LM Studio gets the reasoning_effort its model accepts", () => {
  const onOff = { reasoningOptions: ["off", "on"], reasoningDefault: "on" };
  assert.equal(lmStudioReasoningEffort(onOff, undefined), "none");
  assert.equal(lmStudioReasoningEffort(onOff, "high"), undefined); // already thinks by default
  assert.equal(lmStudioReasoningEffort({ reasoningOptions: ["off", "on"], reasoningDefault: "off" }, "low"), "low");
  const levels = { reasoningOptions: ["low", "medium", "high"] };
  assert.equal(lmStudioReasoningEffort(levels, undefined), "low"); // as low as it goes
  assert.equal(lmStudioReasoningEffort(levels, "medium"), "medium");
  assert.equal(lmStudioReasoningEffort({ reasoningOptions: ["low", "high"] }, "medium"), "low");
  assert.equal(lmStudioReasoningEffort({ reasoningOptions: ["high"] }, "low"), "high");
  // LM Studio said nothing: leave the model at its own default.
  assert.equal(lmStudioReasoningEffort(undefined, "high"), undefined);
  assert.equal(lmStudioReasoningEffort(undefined, undefined), undefined);
});

test("Ollama's think follows the turn, with a level for models that only take levels", () => {
  const toggle = resolveLocalThinking({ id: "qwen3.5:9b", thinks: true });
  const levelled = resolveLocalThinking({ id: "gpt-oss:20b", thinks: true });
  assert.equal(ollamaThink({ think: true, reasoning_effort: "high" }, toggle), true);
  assert.equal(ollamaThink({ think: false }, toggle), false);
  assert.equal(ollamaThink({ think: true, reasoning_effort: "high" }, levelled), "high");
  assert.equal(ollamaThink({ think: false }, levelled), "low");
});

test("inline <think> splits into thinking and story however the stream is cut", () => {
  const whole = "<think>\nThe player waves.\nWave back.\n</think>\n\nShe waves back. [mood: set happy]";
  for (let size = 1; size <= whole.length; size++) {
    const split = new ThinkSplitter();
    let text = "";
    let thought = "";
    for (let i = 0; i < whole.length; i += size) {
      const part = split.push(whole.slice(i, i + size));
      text += part.text;
      thought += part.thought;
    }
    const rest = split.flush();
    text += rest.text;
    thought += rest.thought;
    assert.equal(text, "She waves back. [mood: set happy]", `cut every ${size}`);
    assert.equal(thought, "The player waves.\nWave back.", `cut every ${size}`);
  }
  // No tag: everything is story, including a "<" that isn't one.
  const plain = new ThinkSplitter();
  assert.deepEqual(plain.push("<b>Hi</b>"), { text: "<b>Hi</b>", thought: "" });
  // Cut off mid-thought: what was thought is still thinking, never story.
  const cut = new ThinkSplitter();
  const first = cut.push("<think>still going");
  const last = cut.flush();
  assert.equal(first.text + last.text, "");
  assert.equal(first.thought + last.thought, "still going");
});
