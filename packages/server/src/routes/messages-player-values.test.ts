import "../test/database-fixture.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { and, eq } from "drizzle-orm";
import { migrateWorldDefinition, type WorldDefinition } from "@yumina/engine";
import { db } from "../db/index.js";
import { user, worlds, playSessions, messages, creditWallets, modelPrices, playerWorldState } from "../db/schema.js";
import { messageRoutes } from "./messages.js";
import { muteCare } from "../lib/care-check.js";
import { normalizeGameState } from "../lib/game-state.js";
import { OpenRouterProvider } from "../lib/llm/openrouter.js";
import { env } from "../lib/env.js";
import type { AppEnv } from "../lib/types.js";

// 跨存档保留: regenerating or swiping a reply re-runs it from its stored
// starting state, but a variable marked persist: "player" (an unlocked ending,
// a clear count) must keep the player's current value, never roll back.
test("regenerate and swipe keep persist:player values current", async t => {
  const priorKey = env.YUMINA_OPENROUTER_KEY;
  env.YUMINA_OPENROUTER_KEY = "synthetic-test-key";
  t.after(() => { env.YUMINA_OPENROUTER_KEY = priorKey; });
  const model = "google/gemini-3.5-flash-lite";
  await db.insert(modelPrices).values({ modelId: model, inputPricePerM: 1, outputPricePerM: 1 });
  t.mock.method(globalThis, "fetch", async () => Response.json({ data: [
    { id: model, context_length: 1048576, architecture: { input_modalities: ["text"] } },
  ] }));
  const directives = ["[affection: add 3]", "[affection: add 1]", "[affection: add 2]"];
  let attempt = 0;
  t.mock.method(OpenRouterProvider.prototype, "generateStream", async function* () {
    yield { type: "text" as const, content: `Another outcome. ${directives[attempt++] ?? ""}` };
    yield { type: "done" as const, content: "", stopReason: "end_turn", usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 } };
  });
  const uid = crypto.randomUUID(); const worldId = crypto.randomUUID();
  await db.insert(user).values({ id: uid, name: "Kept values", email: `${uid}@test.local`, preferences: { preferredProvider: "official" } });
  await db.insert(creditWallets).values({ userId: uid, plan: "internal", balance: 100, periodStart: new Date(), periodEnd: new Date(Date.now() + 86400000) });
  const world = migrateWorldDefinition({ id: worldId, version: "19.0.0", name: "Kept values", description: "", author: "test",
    entries: [], variables: [
      { id: "affection", name: "affection", type: "number", defaultValue: 10, aiWritable: true },
      { id: "clears", name: "clears", type: "number", defaultValue: 0, persist: "player" },
    ], rules: [], reactions: [], components: [], audioTracks: [], customUI: [], settings: { maxTokens: 4000, temperature: 1, playerName: "User" },
  } as unknown as WorldDefinition);
  await db.insert(worlds).values({ id: worldId, creatorId: uid, name: world.name, status: "draft", schema: world as unknown as Record<string, unknown> });
  const before = normalizeGameState(world, { turnCount: 0 });
  const [session] = await db.insert(playSessions).values({ userId: uid, worldId, state: before as unknown as Record<string, unknown> }).returning();
  await muteCare(session!.id);
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => { c.set("user", { id: uid } as AppEnv["Variables"]["user"]); await next(); });
  for (const pattern of ["/sessions/:sessionId/messages", "/messages/:id/regenerate", "/messages/:id/swipe"]) {
    for (const route of messageRoutes.routes.filter(r => r.method === "POST" && r.path === pattern)) app.post(pattern, route.handler);
  }
  const post = async (path: string, body: unknown) => {
    const response = await app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const text = await response.text();
    assert.equal(response.status, 200, text);
    assert.doesNotMatch(text, /event: error/);
    return text;
  };
  const live = async () => {
    const [row] = await db.select().from(playSessions).where(eq(playSessions.id, session!.id));
    return row!.state.variables as Record<string, unknown>;
  };
  const keep = (values: Record<string, unknown>) => db.insert(playerWorldState).values({ userId: uid, worldId, values })
    .onConflictDoUpdate({ target: [playerWorldState.userId, playerWorldState.worldId], set: { values } });

  await post(`/sessions/${session!.id}/messages`, { content: "Hello.", model });
  const reply = (await db.select().from(messages).where(eq(messages.sessionId, session!.id))).find(m => m.role === "assistant")!;
  assert.deepEqual([(await live()).affection, (await live()).clears], [13, 0]);

  // The player clears the game in another chat; this reply's snapshots still say 0.
  await keep({ clears: 3 });
  await post(`/messages/${reply.id}/regenerate`, { model });
  assert.deepEqual([(await live()).affection, (await live()).clears], [11, 3], "the reply re-runs from its start, the clear stays");

  // A value the game had not saved yet comes along with the request and wins.
  await post(`/messages/${reply.id}/regenerate`, { model, playerValues: { clears: 4, affection: 99 } });
  assert.deepEqual([(await live()).affection, (await live()).clears], [12, 4], "only persist:player variables are taken from the game");
  const [kept] = await db.select().from(playerWorldState).where(and(eq(playerWorldState.userId, uid), eq(playerWorldState.worldId, worldId)));
  assert.deepEqual(kept!.values, { clears: 4 });

  // Swiping back to the first reply (snapshot clears: 0) keeps the clear too.
  const swiped = JSON.parse(await post(`/messages/${reply.id}/swipe`, { index: 0 })) as { data: { state: { variables: Record<string, unknown> } } };
  assert.deepEqual([swiped.data.state.variables.affection, swiped.data.state.variables.clears], [13, 4]);
  assert.deepEqual([(await live()).affection, (await live()).clears], [13, 4]);
  const left = JSON.parse(await post(`/messages/${reply.id}/swipe`, { direction: "right", playerValues: { clears: 5 } })) as { data: { state: { variables: Record<string, unknown> } } };
  assert.deepEqual([left.data.state.variables.affection, left.data.state.variables.clears], [11, 5]);
});
