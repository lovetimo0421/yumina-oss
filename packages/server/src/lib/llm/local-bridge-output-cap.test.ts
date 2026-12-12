import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  DEFAULT_LOCAL_CONTEXT, LOCAL_MAX_OUTPUT_TOKENS, LOCAL_THINKING_ALLOWANCE, LocalBridgeProvider,
  clampLocalMaxTokens, localOutputCap, localTurnMaxTokens,
} from "./local-bridge.js";
import { addConnection, setAdvertisedModels, submitEvent, type BridgeJob } from "../local-bridge/registry.js";
import { clampMaxContextToModel } from "./context-window.js";
import type { GenerateParams } from "./types.js";

/** One turn through a fake tab; returns the job the tab was handed. */
async function turn(userId: string, model: string, params: Partial<GenerateParams>): Promise<BridgeJob> {
  let job: BridgeJob | undefined;
  const stop = addConnection(userId, (j) => {
    job = j;
    queueMicrotask(() => {
      submitEvent({ kind: "chunk", requestId: j.requestId, delta: "Hi." });
      submitEvent({ kind: "done", requestId: j.requestId });
    });
  });
  try {
    const provider = new LocalBridgeProvider(userId);
    for await (const _ of provider.generateStream({ model, messages: [{ role: "user", content: "Hello" }], ...params })) { /* drain */ }
    return job!;
  } finally {
    stop();
  }
}

test("a model's reply length cap is the player's number, bounded by half the window it runs at", () => {
  assert.equal(localOutputCap(undefined), LOCAL_MAX_OUTPUT_TOKENS);
  assert.equal(localOutputCap(8192), 8192);
  assert.equal(localOutputCap(8192, 262_144), 8192);
  // Never more than half of our 32K, whatever the model advertises.
  assert.equal(localOutputCap(30_000, 262_144), DEFAULT_LOCAL_CONTEXT / 2);
  // LM Studio's default 8K window: half of it is the most a reply may reserve.
  assert.equal(localOutputCap(8192, 8192), 4096);
  assert.equal(localOutputCap(100), 256);
  assert.equal(localOutputCap(Number.NaN), LOCAL_MAX_OUTPUT_TOKENS);
});

test("the cap replaces the 2,048 ceiling, and a call that asks for less keeps its own number", () => {
  assert.equal(clampLocalMaxTokens(12_000, undefined, 8192), 8192);
  assert.equal(clampLocalMaxTokens(4096, undefined, 8192), 4096);
  assert.equal(clampLocalMaxTokens(500, undefined, 8192), 500);
  assert.equal(clampLocalMaxTokens(12_000, "low", 8192), 8192 + LOCAL_THINKING_ALLOWANCE.low);
  // A call with no number of its own (background work) stays at the default, or below it when the cap is lower.
  assert.equal(clampLocalMaxTokens(undefined, undefined, 8192), LOCAL_MAX_OUTPUT_TOKENS);
  assert.equal(clampLocalMaxTokens(undefined, undefined, 1024), 1024);
  assert.equal(clampLocalMaxTokens(12_000), LOCAL_MAX_OUTPUT_TOKENS);
});

test("a turn on a model with a cap is sent that many tokens, and its prompt budget keeps the default reserve", async () => {
  const user = `cap-${randomUUID()}`;
  setAdvertisedModels(user, [
    { id: "qwen3.5:9b", maxOutput: 8192 },
    { id: "mistral-7b", contextLength: 8192, maxOutput: 8192 },
    { id: "gemma4:12b" },
  ]);
  const provider = new LocalBridgeProvider(user);

  const raised = await turn(user, "local/qwen3.5:9b", { maxTokens: 12_000 });
  assert.equal(raised.payload.max_tokens, 8192);
  // The player's reply length for this chat is lower than the cap: that is what goes out.
  assert.equal((await turn(user, "local/qwen3.5:9b", { maxTokens: 3000 })).payload.max_tokens, 3000);
  // An 8K model can't give half its window twice over.
  assert.equal((await turn(user, "local/mistral-7b", { maxTokens: 12_000 })).payload.max_tokens, 4096);
  // No cap set: as before.
  assert.equal((await turn(user, "local/gemma4:12b", { maxTokens: 12_000 })).payload.max_tokens, LOCAL_MAX_OUTPUT_TOKENS);

  assert.equal(await provider.getOutputCap("local/qwen3.5:9b"), 8192);
  assert.equal(await provider.getOutputCap("local/mistral-7b"), 4096);
  assert.equal(await provider.getOutputCap("local/gemma4:12b"), undefined);
  assert.equal(await provider.getOutputCap("local/not-advertised"), undefined);

  const budget = async (model: string) => clampMaxContextToModel(
    200_000, model, 12_000, undefined, await provider.getContextWindow(model), await provider.getOutputCap(model));
  // Raising the cap never takes room from chat history: the budget reserves the default reply only.
  assert.equal(await budget("local/qwen3.5:9b"), Math.floor((DEFAULT_LOCAL_CONTEXT - LOCAL_MAX_OUTPUT_TOKENS) * 0.85));
  assert.equal(await budget("local/mistral-7b"), Math.floor((8192 - LOCAL_MAX_OUTPUT_TOKENS) * 0.85));
  assert.equal(await budget("local/gemma4:12b"), Math.floor((DEFAULT_LOCAL_CONTEXT - LOCAL_MAX_OUTPUT_TOKENS) * 0.85));
  // The window the runtime is asked for holds the prompt budget and the reply.
  assert.ok(raised.payload.num_ctx! >= 8192);
});

test("a heavy card keeps its history: the reply takes the room the prompt leaves, never below the default", () => {
  // 2026-12-09: LM Studio at 32K, reply 12,000 + low thinking, a card whose system prompt is ~16K.
  // Reserving 14,048 up front left the trimmer ~15.9K, and every past turn was dropped.
  const budget = clampMaxContextToModel(64_000, "local/qwen3.8-27b", 12_000, "low", 32_768, 16_384);
  const reserved = LOCAL_MAX_OUTPUT_TOKENS + LOCAL_THINKING_ALLOWANCE.low;
  assert.equal(budget, Math.floor((32_768 - reserved) * 0.85));

  const full = { maxTokens: 12_000, effort: "low" as const, cap: 16_384, window: 32_768 };
  // A prompt filled to the budget: the reply gets what is left of the window, and prompt + reply fit in it.
  const atBudget = localTurnMaxTokens({ ...full, promptTokens: budget });
  assert.ok(atBudget >= reserved && atBudget < 12_000 + LOCAL_THINKING_ALLOWANCE.low);
  assert.ok(Math.ceil(budget / 0.85) + atBudget <= 32_768);
  // A short chat on the same card: the full 12,000 + thinking.
  assert.equal(localTurnMaxTokens({ ...full, promptTokens: 8_000 }), 12_000 + LOCAL_THINKING_ALLOWANCE.low);
  // A prompt past its budget never drops the reply under what the budget kept for it.
  assert.equal(localTurnMaxTokens({ ...full, promptTokens: 30_000 }), reserved);
  // No raised cap: exactly as before.
  assert.equal(localTurnMaxTokens({ maxTokens: 12_000, effort: undefined, cap: LOCAL_MAX_OUTPUT_TOKENS, promptTokens: 30_000 }), LOCAL_MAX_OUTPUT_TOKENS);
});
