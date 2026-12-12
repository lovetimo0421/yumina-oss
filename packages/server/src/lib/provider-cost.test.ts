import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeProviderCostUsd,
  openRouterUsageCostUsd,
  providerCostUsdToCredits,
} from "./provider-cost.js";

test("accepts finite non-negative OpenRouter usage costs", () => {
  assert.equal(normalizeProviderCostUsd(0), 0);
  assert.equal(normalizeProviderCostUsd(0.001234), 0.001234);
});

test("rejects missing or invalid OpenRouter usage costs", () => {
  assert.equal(normalizeProviderCostUsd(undefined), undefined);
  assert.equal(normalizeProviderCostUsd("0.001"), undefined);
  assert.equal(normalizeProviderCostUsd(-0.001), undefined);
  assert.equal(normalizeProviderCostUsd(Number.NaN), undefined);
  assert.equal(normalizeProviderCostUsd(Number.POSITIVE_INFINITY), undefined);
});

test("converts provider dollars to Yumina credits with markup and safe rounding", () => {
  assert.equal(providerCostUsdToCredits(0.001234, 1.1), 1.4);
  assert.equal(providerCostUsdToCredits(0, 1.25), 0);
});

test("a BYOK generation is billed what the provider charged, not OpenRouter's waived fee", () => {
  // Gemini 4 on our own Google AI Studio key, 2026-12-06: OpenRouter cost 0, Google billed $0.0555.
  assert.equal(openRouterUsageCostUsd({ cost: 0, is_byok: true, cost_details: { upstream_inference_cost: 0.0555 } }), 0.0555);
  assert.equal(openRouterUsageCostUsd({ cost: 0.002, is_byok: true, cost_details: { upstream_inference_cost: 0.04 } }), 0.042);
  // The flag missing on a zero-cost reply still counts the upstream charge.
  assert.equal(openRouterUsageCostUsd({ cost: 0, cost_details: { upstream_inference_cost: 0.01 } }), 0.01);
});

test("an ordinary generation keeps OpenRouter's cost and is never counted twice", () => {
  assert.equal(openRouterUsageCostUsd({ cost: 0.03, is_byok: false, cost_details: { upstream_inference_cost: 0.03 } }), 0.03);
  assert.equal(openRouterUsageCostUsd({ cost: 0.03, cost_details: { upstream_inference_cost: 0.03 } }), 0.03);
  assert.equal(openRouterUsageCostUsd({ cost: 0.03 }), 0.03);
  assert.equal(openRouterUsageCostUsd({ cost: 0, is_byok: true }), 0);
  assert.equal(openRouterUsageCostUsd(undefined), undefined);
  assert.equal(openRouterUsageCostUsd({}), undefined);
});
