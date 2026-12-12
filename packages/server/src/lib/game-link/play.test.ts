import "../../test/database-fixture.js";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { gameCard } from "@yumina/engine";
import { db } from "../../db/index.js";
import { user, worlds } from "../../db/schema.js";
import type { OfficialGeneration } from "../ai-gateway/generate.js";
import { gameManifestSchema } from "./manifest.js";
import { completeTurn, lineStreamer, memoryList, type SideCallKind, type TurnHost } from "./play.js";
import { prepareTurn, turnRequestSchema, type TurnCaller } from "./turn.js";

const OWNER: TurnCaller = { building: true, approvedVersion: null, reviewed: true, team: [] };
const VALLEY = gameManifestSchema.parse({
  version: 1,
  game: { id: "steam:413150", name: "Stardew Valley" },
  actions: [{ id: "give_item", description: "Give the player an item.", params: { item: { type: "string", enum: ["parsnip", "coffee"] } } }],
});
const CARD = {
  name: "Abigail",
  entries: [{
    id: "persona", name: "Abigail", content: "You are Abigail, adventurous and a bit moody.", role: "character", position: 0,
    alwaysSend: true, keywords: [], conditions: [], conditionLogic: "all", enabled: true, section: "system-presets",
  }],
};

async function player(): Promise<string> {
  const id = randomUUID();
  await db.insert(user).values({ id, name: "P", email: `${id}@play.test`, emailVerified: true });
  return id;
}

const answer = (text: string): OfficialGeneration => ({ text, usage: undefined, stopReason: "stop", providerError: null, apiKeyTier: "byok" });

/** A host that answers the small calls from a script and records what it was asked to account for. */
function scriptedHost(userId: string, clientId: string, sideAnswers: string[], cost = 0) {
  const calls: { model: string; system: string }[] = [];
  const settled: { kind: SideCallKind | "turn"; charge?: boolean }[] = [];
  const host: TurnHost = {
    userId, clientId, sideModel: "small-model", modelName: "Test model", ownKey: cost === 0,
    generate: async (call) => {
      calls.push({ model: call.model, system: call.messages[0]?.content ?? "" });
      return answer(sideAnswers.shift() ?? "");
    },
    settleTurn: async () => { settled.push({ kind: "turn" }); return cost ? { cost, balance: 100 } : null; },
    settleSide: async (kind, call) => { settled.push({ kind, charge: call.charge }); return cost && call.charge ? { cost: 0.5, balance: 99 } : null; },
  };
  return { host, calls, settled };
}

test("a delivered reply becomes the game's turn and is kept in the save's memory", async () => {
  const userId = await player();
  const req = turnRequestSchema.parse({ character: "abigail", card: { world: CARD }, manifest: VALLEY, text: "Got anything for me?", language: "en" });
  const prep = await prepareTurn({ userId, clientId: "valley", appName: "Valley", caller: OWNER, req, model: "test-model", ownKey: true });
  const { host, calls, settled } = scriptedHost(userId, "valley", []);
  const raw = 'Here, take this.\n[action: set {"id":"give_item","params":{"item":"coffee"}}]';
  const lines: string[] = [];
  const turn = await completeTurn(host, { prep, req, model: "test-model", rawText: raw, onLine: async (l) => { lines.push(l); } });

  assert.equal(turn.text, "Here, take this.");
  assert.deepEqual(lines, ["Here, take this."]);
  assert.deepEqual(turn.action, { id: "give_item", params: { item: "coffee" }, status: "accepted" });
  // The line already carries an action: no "said, not done" check is made.
  assert.equal(calls.length, 0);
  assert.deepEqual(settled, [{ kind: "turn" }]);
  assert.deepEqual(turn.yumina, { cost: 0, balance: null, modelName: "Test model", ownKey: true });
  assert.equal(turn.memory.head, turn.id);
  // Compatibility: every field a v1 game reads from a turn is still there (see contract.test.ts).
  for (const key of ["id", "character", "conversation", "text", "choices", "outputs", "action", "memory", "model", "yumina"]) assert.ok(key in turn, `a turn lost "${key}"`);
  for (const key of ["cost", "balance", "modelName", "ownKey"]) assert.ok(key in turn.yumina, `turn.yumina lost "${key}"`);
  for (const key of ["id", "params", "status"]) assert.ok(key in turn.action!, `an action lost "${key}"`);

  const kept = await memoryList(userId, "valley", "abigail", turn.memory.head, 10);
  assert.equal(kept.data.length, 1);
  assert.equal(kept.data[0]!.user, "Got anything for me?");
  assert.equal(kept.data[0]!.text, "Here, take this.");
});

test("a line that hands something over without an action is checked on the host's small model, and the cost adds up", async () => {
  const userId = await player();
  const req = turnRequestSchema.parse({ character: "abigail", card: { world: CARD }, manifest: VALLEY, text: "Got anything for me?", language: "en" });
  const prep = await prepareTurn({ userId, clientId: "valley2", appName: "Valley", caller: OWNER, req, model: "test-model" });
  const { host, calls, settled } = scriptedHost(userId, "valley2", ['{"promised":"give_item","what":"a coffee"}'], 2);
  const turn = await completeTurn(host, { prep, req, model: "test-model", rawText: "Here, have a coffee. It's yours." });

  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.model, "small-model");
  assert.match(calls[0]!.system, /give_item/);
  assert.deepEqual(settled, [{ kind: "turn" }, { kind: "check", charge: true }]);
  // The game was never asked to give the coffee: the action comes back refused, and no replies are suggested.
  assert.equal(turn.action?.status, "rejected");
  assert.deepEqual(turn.choices, []);
  assert.deepEqual(turn.yumina, { cost: 2.5, balance: 99, modelName: "Test model", ownKey: false });
});

test("a check that fails is skipped: the turn still completes", async () => {
  const userId = await player();
  const req = turnRequestSchema.parse({ character: "abigail", card: { world: CARD }, manifest: VALLEY, text: "Hi", language: "en" });
  const prep = await prepareTurn({ userId, clientId: "valley3", appName: "Valley", caller: OWNER, req, model: "test-model", ownKey: true });
  const { host } = scriptedHost(userId, "valley3", []);
  host.generate = async () => { throw new Error("provider down"); };
  const turn = await completeTurn(host, { prep, req, model: "test-model", rawText: "Morning." });
  assert.equal(turn.text, "Morning.");
  assert.equal(turn.action, null);
});

test("on an install that serves its owner's games, a card id names one of the owner's own cards", async () => {
  const userId = await player();
  const other = await player();
  const cardId = randomUUID();
  await db.insert(worlds).values({ id: cardId, creatorId: userId, name: "Abigail", description: "", schema: gameCard(CARD) as unknown as Record<string, unknown> });
  const req = turnRequestSchema.parse({ character: "abigail", card: { id: cardId }, manifest: VALLEY, text: "Hi" });
  const prep = await prepareTurn({ userId, clientId: "valley4", appName: "Valley", caller: OWNER, req, model: "test-model", ownKey: true, ownCards: true });
  assert.match(prep.messages.map((m) => m.content).join("\n"), /You are Abigail/);
  // The manifest sent with the turn applies: the card is the owner's own.
  assert.equal(prep.manifest.game.id, "steam:413150");
  assert.match(prep.cardKey, /^own:/);
  await assert.rejects(
    prepareTurn({ userId: other, clientId: "valley4", appName: "Valley", caller: OWNER, req, model: "test-model", ownKey: true, ownCards: true }),
    (e: { code?: string }) => e.code === "card_not_found",
  );
});

test("streamed text is the clean line: bookkeeping never reaches the game", async () => {
  const events: unknown[] = [];
  const onText = lineStreamer(["action"], async (_event, data) => { events.push(data); });
  for (const piece of ["Here, ", "take this.", "\n[action: set ", '{"id":"give_item"}]']) await onText(piece);
  const shown = events.reduce<string>((line, e) => ("delta" in (e as object) ? line + (e as { delta: string }).delta : (e as { replace: string }).replace), "");
  assert.equal(shown.trim(), "Here, take this.");
});
