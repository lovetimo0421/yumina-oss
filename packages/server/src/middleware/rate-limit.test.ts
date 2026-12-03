import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { RATE_LIMITS, type RateLimitTier } from "@yumina/shared";
import { effectiveRateLimit } from "./rate-limit.js";

// History: on 2026-08-25 a whitelisted (skip_review) creator bulk-updating her
// catalog hit the publishing cap. On 11/07 the trusted tier was retired (every
// submission gets the AI first look) and the base window was widened instead.

test("everyone gets the same, wider publishing window; skip_review no longer changes it", () => {
  assert.ok(RATE_LIMITS.publishing.max >= 100);
  assert.deepEqual(effectiveRateLimit("publishing", true), RATE_LIMITS.publishing);
  assert.deepEqual(effectiveRateLimit("publishing", false), RATE_LIMITS.publishing);
  assert.deepEqual(effectiveRateLimit("publishing", undefined), RATE_LIMITS.publishing);
});

test("skip_review does not widen any other tier", () => {
  for (const tier of Object.keys(RATE_LIMITS) as RateLimitTier[]) {
    assert.deepEqual(effectiveRateLimit(tier, true), RATE_LIMITS[tier]);
  }
});

test("admins skip the hourly media submit limit, and only that one", async () => {
  // 2026-11-11: recording demo footage on the official account, a retry loop against the active-job cap used up
  // the 30-an-hour media window and locked the account for an hour.
  const { rateLimitMiddleware } = await import("./rate-limit.js");
  const run = async (tier: RateLimitTier, role: string) => {
    let passed = 0, refused = 0;
    const mw = rateLimitMiddleware(tier);
    const id = `test-${tier}-${role}-${Date.now()}`;
    for (let i = 0; i < RATE_LIMITS[tier].max + 5; i++) {
      const c = { get: () => ({ id, role }), req: { header: () => undefined }, header: () => {}, json: () => { refused++; return null; } } as never;
      await mw(c, async () => { passed++; });
    }
    return { passed, refused };
  };
  assert.deepEqual(await run("media-generation", "admin"), { passed: RATE_LIMITS["media-generation"].max + 5, refused: 0 });
  assert.equal((await run("media-generation", "user")).refused > 0, true);
  assert.equal((await run("ai-generation", "admin")).refused > 0, true);
  const authSource = readFileSync(new URL("./auth.ts", import.meta.url), "utf8");
  assert.match(authSource, /role: userTable\.role/);
});

test("past the Atelier's hourly allowance a creator may open one more block, only by choosing to", async () => {
  // 2026-11-26: a creator building LoRA datasets ran into the hourly cap and then waited before every render.
  const { rateLimitMiddleware } = await import("./rate-limit.js");
  const max = RATE_LIMITS["media-generation"].max;
  const mw = rateLimitMiddleware("media-generation");
  const id = `test-media-continue-${Date.now()}`;
  const call = async (continuePastLimit: boolean) => {
    let body: Record<string, unknown> | null = null, passed = false;
    const c = {
      get: () => ({ id, role: "user" }),
      req: { header: (name: string) => (continuePastLimit && name === "x-yumina-continue-limit" ? "1" : undefined) },
      header: () => {},
      json: (b: Record<string, unknown>) => { body = b; return null; },
    } as never;
    await mw(c, async () => { passed = true; });
    return { passed, body: body as Record<string, unknown> | null };
  };
  for (let i = 0; i < max; i++) assert.equal((await call(false)).passed, true);
  const refused = await call(false);
  assert.equal(refused.passed, false);
  assert.equal(refused.body?.extendable, true, "the refusal offers more");
  // Without the creator's yes, still refused; with it, a whole new block of the same size.
  assert.equal((await call(false)).passed, false);
  for (let i = 0; i < max; i++) assert.equal((await call(true)).passed, true);
  assert.equal((await call(false)).passed, false, "the next block also ends with a question");
  assert.equal((await call(true)).passed, true);
});

test("only the Atelier's limit can be opened further", async () => {
  const { tierRateLimit } = await import("./rate-limit.js");
  const user = { id: `test-ai-${Date.now()}`, role: "user" };
  let refused = null;
  for (let i = 0; i <= RATE_LIMITS["ai-generation"].max; i++) refused = await tierRateLimit("ai-generation", user, { continuePastLimit: true });
  assert.ok(refused);
  assert.equal((refused as { extendable?: boolean }).extendable, undefined);
});
