import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { LocalBridgeProvider, LOCAL_MAX_OUTPUT_TOKENS, LOCAL_THINKING_ALLOWANCE, clampLocalMaxTokens, localThinkingEffort } from "./local-bridge.js";
import { addConnection, setAdvertisedModels, submitEvent, type BridgeJob } from "../local-bridge/registry.js";
import type { GenerateParams, StreamChunk } from "./types.js";

/** One turn through a fake tab that answers with the given batches. */
async function turn(
  userId: string,
  params: Partial<GenerateParams>,
  batches: Array<{ delta: string; reasoning?: string }> = [{ delta: "Hi." }],
): Promise<{ job: BridgeJob; chunks: StreamChunk[] }> {
  let job: BridgeJob | undefined;
  const stop = addConnection(userId, (j) => {
    job = j;
    queueMicrotask(() => {
      for (const b of batches) submitEvent({ kind: "chunk", requestId: j.requestId, ...b });
      submitEvent({ kind: "done", requestId: j.requestId });
    });
  });
  try {
    const chunks: StreamChunk[] = [];
    const provider = new LocalBridgeProvider(userId);
    for await (const c of provider.generateStream({ model: "local/qwen3.5:9b", messages: [{ role: "user", content: "Hello" }], ...params })) chunks.push(c);
    return { job: job!, chunks };
  } finally {
    stop();
  }
}

test("a local turn thinks only when the player chose a level and the tab says the model can", async () => {
  const thinker = `thinker-${randomUUID()}`;
  setAdvertisedModels(thinker, [{ id: "qwen3.5:9b", thinks: true }]);
  const on = await turn(thinker, { reasoningEffort: "medium", maxTokens: 4096 });
  assert.equal(on.job.payload.think, true);
  assert.equal(on.job.payload.reasoning_effort, "medium");
  assert.equal(on.job.payload.max_tokens, LOCAL_MAX_OUTPUT_TOKENS + LOCAL_THINKING_ALLOWANCE.medium);

  // Off, and background calls that pass no level at all, stay off.
  for (const params of [{ reasoningEffort: "none" }, {}, { reasoningEffort: "high", disableReasoning: true }]) {
    const off = await turn(thinker, params);
    assert.equal(off.job.payload.think, false);
    assert.equal(off.job.payload.reasoning_effort, undefined);
    assert.equal(off.job.payload.max_tokens, LOCAL_MAX_OUTPUT_TOKENS);
  }

  // An older tab never says `thinks`, and sends the account-wide "low" on
  // local turns: it must keep running them without thinking.
  const oldTab = `old-${randomUUID()}`;
  setAdvertisedModels(oldTab, [{ id: "qwen3.5:9b" }]);
  const legacy = await turn(oldTab, { reasoningEffort: "low" });
  assert.equal(legacy.job.payload.think, false);
  assert.equal(legacy.job.payload.reasoning_effort, undefined);
});

test("thinking from the tab comes out as reasoning chunks, never as story text", async () => {
  const user = `split-${randomUUID()}`;
  setAdvertisedModels(user, [{ id: "qwen3.5:9b", thinks: true }]);
  const { chunks } = await turn(user, { reasoningEffort: "low" }, [
    { delta: "", reasoning: "The player greets me. " },
    { delta: "Hello", reasoning: "I should greet back." },
    { delta: " there." },
  ]);
  const of = (type: StreamChunk["type"]) => chunks.filter((c) => c.type === type).map((c) => c.content).join("");
  assert.equal(of("reasoning"), "The player greets me. I should greet back.");
  assert.equal(of("text"), "Hello there.");
  // Within a batch the thinking comes before the words it led to.
  const kinds = chunks.map((c) => c.type);
  assert.ok(kinds.indexOf("reasoning") < kinds.indexOf("text"));
  assert.ok(chunks.every((c) => c.type !== "text" || c.content.length > 0));
});

test("levels map to the thinking budget, and anything else means no thinking", () => {
  assert.equal(localThinkingEffort("minimal"), "low");
  assert.equal(localThinkingEffort("high"), "high");
  assert.equal(localThinkingEffort("none"), undefined);
  assert.equal(localThinkingEffort(undefined), undefined);
  assert.equal(localThinkingEffort("xhigh"), undefined);
  assert.equal(clampLocalMaxTokens(12_000), LOCAL_MAX_OUTPUT_TOKENS);
  assert.equal(clampLocalMaxTokens(800, "high"), 800 + LOCAL_THINKING_ALLOWANCE.high);
});
