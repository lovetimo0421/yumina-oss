import "../test/database-fixture.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { migrateWorldDefinition, type WorldDefinition } from "@yumina/engine";
import { db } from "../db/index.js";
import { user, worlds, playSessions, messages, creditWallets, modelPrices } from "../db/schema.js";
import { messageRoutes } from "./messages.js";
import { muteCare } from "../lib/care-check.js";
import { normalizeGameState } from "../lib/game-state.js";
import { OpenRouterProvider } from "../lib/llm/openrouter.js";
import { env } from "../lib/env.js";
import type { AppEnv } from "../lib/types.js";

// 极乐教育 (2026-12-10): the player filled in the card's profile form, then
// rerolled the opening (the first try was refused). The opening re-ran from the
// world's defaults and the form came back, empty. Switching openings already
// kept setup-scoped variables; regenerating the opening now does too.
test("regenerating the opening keeps what the setup screen wrote", async t => {
  const priorKey = env.YUMINA_OPENROUTER_KEY;
  env.YUMINA_OPENROUTER_KEY = "synthetic-test-key";
  t.after(() => { env.YUMINA_OPENROUTER_KEY = priorKey; });
  const model = "google/gemini-3.5-flash-lite";
  await db.insert(modelPrices).values({ modelId: model, inputPricePerM: 1, outputPricePerM: 1 });
  t.mock.method(globalThis, "fetch", async () => Response.json({ data: [
    { id: model, context_length: 1048576, architecture: { input_modalities: ["text"] } },
  ] }));
  t.mock.method(OpenRouterProvider.prototype, "generateStream", async function* () {
    yield { type: "text" as const, content: "A new opening. [mood: set calm]" };
    yield { type: "done" as const, content: "", stopReason: "end_turn", usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 } };
  });
  const uid = crypto.randomUUID(); const worldId = crypto.randomUUID();
  await db.insert(user).values({ id: uid, name: "Setup kept", email: `${uid}@test.local`, preferences: { preferredProvider: "official" } });
  await db.insert(creditWallets).values({ userId: uid, plan: "internal", balance: 100, periodStart: new Date(), periodEnd: new Date(Date.now() + 86400000) });
  const world = migrateWorldDefinition({ id: worldId, version: "19.0.0", name: "Setup kept", description: "", author: "test",
    entries: [], variables: [
      { id: "player_name", name: "player_name", type: "string", defaultValue: "", scope: "setup", aiAccess: "none" },
      { id: "profile_submitted", name: "profile_submitted", type: "boolean", defaultValue: false, scope: "setup", aiAccess: "none" },
      { id: "mood", name: "mood", type: "string", defaultValue: "tense", aiWritable: true },
    ], rules: [], reactions: [], components: [], audioTracks: [], customUI: [], settings: { maxTokens: 4000, temperature: 1, playerName: "User" },
  } as unknown as WorldDefinition);
  await db.insert(worlds).values({ id: worldId, creatorId: uid, name: world.name, status: "draft", schema: world as unknown as Record<string, unknown> });
  const defaults = normalizeGameState(world, { turnCount: 0 });
  const [session] = await db.insert(playSessions).values({ userId: uid, worldId, state: defaults as unknown as Record<string, unknown> }).returning();
  await muteCare(session!.id);
  const [opening] = await db.insert(messages).values({
    sessionId: session!.id, role: "assistant", content: "The opening.",
    stateSnapshot: defaults as unknown as Record<string, unknown>,
    swipes: [{ content: "The opening.", createdAt: new Date().toISOString() }],
  }).returning();

  // The setup screen writes after the opening is on screen, and play moves on.
  const filled = structuredClone(defaults);
  filled.variables = { ...filled.variables, player_name: "楚子航", profile_submitted: true, mood: "angry" };
  await db.update(playSessions).set({ state: filled as unknown as Record<string, unknown> }).where(eq(playSessions.id, session!.id));

  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => { c.set("user", { id: uid } as AppEnv["Variables"]["user"]); await next(); });
  for (const route of messageRoutes.routes.filter(r => r.method === "POST" && r.path === "/messages/:id/regenerate")) app.post(route.path, route.handler);
  const response = await app.request(`/messages/${opening!.id}/regenerate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model }) });
  const text = await response.text();
  assert.equal(response.status, 200, text);
  assert.doesNotMatch(text, /event: error/);

  const [row] = await db.select().from(playSessions).where(eq(playSessions.id, session!.id));
  const vars = row!.state.variables as Record<string, unknown>;
  assert.equal(vars.player_name, "楚子航", "the name the player typed stays");
  assert.equal(vars.profile_submitted, true, "the form does not come back");
  assert.equal(vars.mood, "calm", "story state re-runs from the opening's start");
});
