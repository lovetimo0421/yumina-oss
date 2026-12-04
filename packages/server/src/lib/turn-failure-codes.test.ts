import assert from "node:assert/strict";
import test from "node:test";
import { classifyGenerationFailure, FAILURE_CODE } from "./turn-failure-codes.js";

test("unaffordable Guard correction cannot trigger mixed-model automatic retries", () => {
  const raw = "Not enough mushies for the state update correction. Switch to the free model.";
  assert.deepEqual(classifyGenerationFailure(raw), { code: FAILURE_CODE.STATE_VALIDATION, message: raw });
});

// Every raw string below was copied from a real production log line on
// 2026-07-30. If a provider changes its wording these tests are the tripwire.

test("free-model daily cap is its own code, not a generic rate limit", () => {
  const raw = "OpenRouter error (429): Rate limit exceeded: free-models-per-day-high-balance.";
  const result = classifyGenerationFailure(raw);
  assert.equal(result.code, FAILURE_CODE.FREE_POOL_EXHAUSTED);
  // The whole point: waiting does not fix this, so we must not say "try again
  // in a moment" — the only recovery is switching models.
  assert.match(result.message, /Switch to another model/);
  assert.doesNotMatch(result.message, /in a moment/);
});

test("free-model cap wins over the generic rate-limit branch", () => {
  // The raw text contains BOTH "Rate limit" and "free-models-per-day". Branch
  // order decides which advice the player gets; lock it down.
  const result = classifyGenerationFailure(
    "OpenRouter error (429): Rate limit exceeded: free-models-per-day-high-balance.",
  );
  assert.notEqual(result.code, FAILURE_CODE.UPSTREAM_UNAVAILABLE);
});

test("content-filter blocks are recognized across providers", () => {
  const raws = [
    "Response blocked by safety/content filter. Try regenerating — the filter is non-deterministic and may pass on retry.",
    "OpenRouter error (400): Gemini blocked the request: PROHIBITED_CONTENT",
    "OpenRouter error (502): Upstream error from Alibaba: Output data may contain inappropriate content.",
  ];
  for (const raw of raws) {
    assert.equal(
      classifyGenerationFailure(raw).code,
      FAILURE_CODE.CONTENT_FILTER,
      `expected CONTENT_FILTER for: ${raw}`,
    );
  }
});

test("transient upstream failures map to UPSTREAM_UNAVAILABLE", () => {
  const raws = [
    "OpenRouter error (429): Google AI Studio: google/gemma-4-31b-it:free is temporarily rate-limited upstream. Please retry shortly",
    "Generation stopped unexpectedly (reason: error) — qwen/qwen3-vl-235b-a22b-instruct's provider failed upstream. Try regenerating",
    "OpenRouter error (502): JSON error injected into SSE stream",
  ];
  for (const raw of raws) {
    assert.equal(
      classifyGenerationFailure(raw).code,
      FAILURE_CODE.UPSTREAM_UNAVAILABLE,
      `expected UPSTREAM_UNAVAILABLE for: ${raw}`,
    );
  }
});

test("unrecognized errors keep their original text instead of a friendly lie", () => {
  const raw = "TypeError: Cannot read properties of undefined (reading 'foo')";
  const result = classifyGenerationFailure(raw);
  assert.equal(result.code, null);
  assert.equal(result.message, raw);
});

test("empty input still yields a usable message", () => {
  assert.equal(classifyGenerationFailure("").message, "Generation failed");
});

test("provider balance failures use the resolved key, never the player's Mushies", () => {
  for (const raw of [
    'Custom endpoint error (402): {"error":{"message":"Insufficient Balance"}}',
    "OpenRouter error (402): Insufficient credits. Add more credits to continue.",
    'OpenAI error (429): {"error":{"code":"insufficient_quota","message":"You exceeded your current quota"}}',
  ]) {
    const privateFailure = classifyGenerationFailure(raw, { isByok: true });
    assert.equal(privateFailure.code, "PRIVATE_API_BALANCE", raw);
    assert.equal(privateFailure.message, "Your private API has insufficient balance. Check your provider account.");
    const officialFailure = classifyGenerationFailure(raw, { isByok: false });
    assert.equal(officialFailure.code, "UPSTREAM_BALANCE", raw);
    assert.equal(officialFailure.message, "The model provider reports insufficient balance. Try another model or contact support.");
    assert.equal(classifyGenerationFailure(raw).code, "UPSTREAM_BALANCE");
  }
});

test("provider balance detection does not replace state, rate or free-pool failures", () => {
  assert.equal(classifyGenerationFailure("Not enough mushies for the state update correction.", { isByok: true }).code, "STATE_VALIDATION");
  assert.equal(classifyGenerationFailure("Rate limit exceeded: free-models-per-day-high-balance.", { isByok: true }).code, "FREE_POOL_EXHAUSTED");
  assert.equal(classifyGenerationFailure("Rate limit exceeded (429)", { isByok: true }).code, "UPSTREAM_UNAVAILABLE");
});

test("a busy provider's own words reach only the player whose key it is", () => {
  const raw = "Custom provider error (429): {\"errors\":[{\"message\":\"you have used up your daily free allocation\",\"code\":4006}]}";
  const own = classifyGenerationFailure(raw, { isByok: true });
  assert.equal(own.code, FAILURE_CODE.UPSTREAM_UNAVAILABLE);
  assert.match(own.message, /daily free allocation/);
  const ours = classifyGenerationFailure(raw, { isByok: false });
  assert.equal(ours.code, FAILURE_CODE.UPSTREAM_UNAVAILABLE);
  assert.doesNotMatch(ours.message, /allocation|Custom provider/);
});

test("a provider's words lose keys and bearer tokens before a player sees them", () => {
  // A made-up key, written in two halves so the open-source export's secret scan does not read it as a real one.
  const raw = `Rate limit exceeded (429) for key ${"sk-or-" + "v1-abcdef1234567890"} with header Bearer abc.def.ghi`;
  const own = classifyGenerationFailure(raw, { isByok: true });
  assert.doesNotMatch(own.message, /abcdef1234567890|abc\.def\.ghi/);
  assert.match(own.message, /\[key\]/);
});
