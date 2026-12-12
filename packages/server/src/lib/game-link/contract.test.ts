import assert from "node:assert/strict";
import test from "node:test";
import { GatewayError, errorBody } from "../ai-gateway/errors.js";
import type { OfficialGeneration } from "../ai-gateway/generate.js";
import { GAME_API_FEATURES, GAME_API_PROTOCOL, gameApiCapabilities } from "./capabilities.js";
import { turnRequestSchema } from "./turn.js";
import { callWorldAi, openWorldFor, playWorldTurn, quietWorldTurn, worldAiSchema, worldOpenSchema, worldQuietSchema, worldTurnSchema, type WorldHost } from "./world.js";

/**
 * What games already built rely on. These tests are the compatibility promise in code
 * (capabilities.ts, docs/developers/compatibility.md): a request an old game sends must still be
 * accepted, and every field it reads must still be there with the same meaning.
 *
 * Adding a field, an event or a feature never fails here. Removing or renaming one does. If one
 * of these fails, do not edit the list to make it pass: the change breaks shipped games.
 */

const has = (value: object, keys: string[], what: string) => {
  for (const key of keys) assert.ok(key in value, `${what} lost "${key}"`);
};

test("the features a v1 game may ask about are all still named, on both kinds of host", () => {
  const V1 = ["turns", "turnStream", "memory", "cards", "worlds", "worldStream", "worldCallAi", "worldQuiet", "ownKey", "playerAccount", "chatCompletions", "models", "speech", "quests"];
  for (const name of V1) assert.ok((GAME_API_FEATURES as readonly string[]).includes(name), `feature "${name}" was removed or renamed`);
  assert.equal(GAME_API_PROTOCOL, 1);
  for (const host of ["yumina", "self-hosted"] as const) {
    const caps = gameApiCapabilities(host);
    has(caps, ["protocol", "host", "pays", "signIn", "features"], "capabilities");
    for (const name of V1) assert.equal(typeof caps.features[name as keyof typeof caps.features], "boolean", `${host} does not answer for "${name}"`);
  }
  // What each host offers today. A host may gain a feature; one it has must not quietly go.
  const yumina = gameApiCapabilities("yumina");
  assert.deepEqual([yumina.pays, yumina.signIn], ["player", true]);
  for (const name of V1) assert.equal(yumina.features[name as keyof typeof yumina.features], true, `yumina.io lost "${name}"`);
  const own = gameApiCapabilities("self-hosted");
  assert.deepEqual([own.pays, own.signIn], ["server", false]);
  for (const name of ["turns", "turnStream", "memory", "cards", "worlds", "worldStream", "worldCallAi", "worldQuiet", "ownKey"]) {
    assert.equal(own.features[name as keyof typeof own.features], true, `a self-hosted server lost "${name}"`);
  }
});

test("a character turn as a v1 game sends it is still accepted", () => {
  const smallest = { character: "mira", card: { id: "abc" }, text: "Morning!" };
  const fullest = {
    character: "npc:mira.1", card: { world: { name: "Mira", entries: [{ content: "You are Mira." }] } },
    manifest: { version: 1, game: { id: "my-game", name: "My Game" } },
    text: "Morning!", inputs: { hearts: 3, weather: "foggy" },
    allow: ["give_item", { id: "give_money", params: { amount: { min: 1, max: 50 } } }],
    blocked: { invite: "it is too late" },
    memory: { head: "0b0e5a9e-3f0e-4c56-9f0f-2a1d3c4b5e6f" }, conversation: "0b0e5a9e-3f0e-4c56-9f0f-2a1d3c4b5e6f", period: "spring-3",
    results: [{ turnId: "0b0e5a9e-3f0e-4c56-9f0f-2a1d3c4b5e6f", action: "give_item", applied: true, note: "the player got it" }],
    language: "en", model: "some/model", ownKey: { url: "https://api.example.com/v1", model: "some-model" }, stream: true,
  };
  for (const request of [smallest, fullest]) {
    const parsed = turnRequestSchema.safeParse(request);
    assert.ok(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues[0]));
  }
});

test("world calls as a v1 game sends them are still accepted", () => {
  const card = { world: { name: "Saloon", entries: [{ content: "A tavern." }] } };
  const session = { version: 1, state: { variables: {} }, history: [] };
  const cases: Array<[{ safeParse(v: unknown): { success: boolean } }, unknown]> = [
    [worldOpenSchema, { card }], [worldOpenSchema, { card: { id: "abc" }, variables: { gold: 5 }, greeting: 0 }],
    [worldTurnSchema, { card, text: "Evening." }],
    [worldTurnSchema, { card, text: "Evening.", session, scene: { scene: "the bar", events: [{ name: "lock_door", when: "closing time" }] }, variables: { gold: 5 }, language: "en", model: "some/model", stream: true }],
    [worldAiSchema, { card, ai: "Shopkeeper" }], [worldAiSchema, { card, ai: "Shopkeeper", input: "a lantern", session, scene: {}, model: "some/model" }],
    [worldQuietSchema, { card }], [worldQuietSchema, { card, session, scene: {}, model: "some/model" }],
  ];
  for (const [schema, request] of cases) assert.ok(schema.safeParse(request).success, JSON.stringify(request).slice(0, 80));
});

test("an error is still told in the shape a v1 game reads", () => {
  const body = errorBody(new GatewayError(402, "insufficient_balance", "Not enough mushies."));
  assert.deepEqual(Object.keys(body), ["error"]);
  has(body.error, ["message", "type", "code"], "an error");
  assert.equal(body.error.code, "insufficient_balance");
});

const CARD = {
  name: "Saloon",
  entries: [{ content: "A tavern. The narrator describes what happens." }, { role: "greeting", content: "Rain on the windows." }, { content: "You tell fortunes.", worldbookId: "fortune" }],
  variables: [{ id: "trust", name: "trust", type: "number", defaultValue: 0 }],
  worldbooks: [{ id: "fortune", name: "Fortune", activation: { mode: "always" }, host: "card", order: 0, station: { kind: "worker", trigger: { on: "ui" }, task: "Tell a fortune." } }],
};
const host = (text: string): WorldHost => ({
  generate: async (): Promise<OfficialGeneration> => ({ text, usage: undefined, stopReason: "stop", providerError: null, apiKeyTier: "byok" }),
});

test("a world's answers still carry every field a v1 game reads", async () => {
  const opened = openWorldFor(CARD, worldOpenSchema.parse({ card: { world: CARD } }));
  has(opened, ["session", "events"], "opening a world");
  has(opened.session, ["version", "state", "history"], "a session");
  has(opened.session.state, ["variables"], "a session's state");

  const turn = await playWorldTurn(host("The fire pops.\n[trust: add 1]"), { card: CARD, req: worldTurnSchema.parse({ card: { world: CARD }, text: "Evening.", session: opened.session }), model: "m" });
  has(turn, ["events", "session"], "a world turn");
  const line = turn.events.find((e) => e.type === "line");
  const state = turn.events.find((e) => e.type === "state");
  assert.ok(line && state, "a turn that speaks and changes a value tells both");
  has(line, ["type", "speaker", "voice", "text"], "a line event");
  has(state, ["type", "changes"], "a state event");
  has((state as { changes: object[] }).changes[0]!, ["variableId", "oldValue", "newValue"], "a value change");

  const called = await callWorldAi(host("Great luck."), { card: CARD, req: worldAiSchema.parse({ card: { world: CARD }, ai: "Fortune", session: turn.session }) });
  has(called, ["answer", "skipped", "say", "events", "session"], "a named AI call");
  has(called.answer!, ["text", "fields", "fallback"], "an AI's answer");

  const quiet = await quietWorldTurn(host("never"), { card: CARD, req: worldQuietSchema.parse({ card: { world: CARD }, session: turn.session }) });
  has(quiet, ["reason", "speaker", "spoke", "events", "session"], "a quiet turn");
});
