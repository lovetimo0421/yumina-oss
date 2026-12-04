import assert from "node:assert/strict";
import test from "node:test";
import type { OfficialGeneration } from "../ai-gateway/generate.js";
import { GatewayError } from "../ai-gateway/errors.js";
import {
  WorldCallFailed, callWorldAi, listWorldAis, openWorldFor, playWorldTurn, worldAiSchema, worldOpenSchema, worldTurnSchema,
  type WorldHost, type WorldModelCall,
} from "./world.js";

/** A tavern: the card's own narrator, Mira on her own model, and a fortune teller the game calls by name. */
const CARD = {
  name: "The Stardrop Saloon",
  entries: [
    { content: "A tavern at the edge of the valley. The narrator describes what happens." },
    { role: "greeting", content: "Rain on the windows." },
    { content: "You are Mira, who runs the bar. Dry, kind underneath.", worldbookId: "mira" },
    { content: "You are the Fortune Mushroom. You speak in riddles.", worldbookId: "fortune" },
  ],
  variables: [
    { id: "trust", name: "trust", type: "number", defaultValue: 0, min: 0, max: 10 },
    { id: "lucky", name: "Lucky Number", type: "number", defaultValue: 0, min: 0, max: 9 },
  ],
  worldbooks: [
    { id: "mira", name: "Mira", activation: { mode: "always" }, host: "card", order: 0, station: { kind: "narrator", model: "big-model" } },
    { id: "fortune", name: "Fortune Mushroom", activation: { mode: "always" }, host: "card", order: 1, station: {
      kind: "worker", trigger: { on: "ui" }, task: "Tell the player's fortune.",
      output: [
        { name: "fortune", type: "choice", options: ["Great luck", "A little bad luck"], to: { kind: "say" } },
        { name: "number", type: "number", min: 1, max: 9, to: { kind: "variable", variableId: "lucky" } },
      ],
      onError: { retries: 0, fallback: ["The mushroom dozes."] },
    } },
  ],
};

const said = (text: string, providerError: string | null = null): OfficialGeneration => ({ text, usage: undefined, stopReason: "stop", providerError, apiKeyTier: "byok" });

function scripted(answers: Array<string | Error>): { host: WorldHost; calls: WorldModelCall[] } {
  const calls: WorldModelCall[] = [];
  return {
    calls,
    host: {
      generate: async (call) => {
        calls.push(call);
        const next = answers.shift() ?? "";
        return next instanceof Error ? said("", next.message) : said(next);
      },
    },
  };
}

test("a world opens with its greeting and lists the AIs it declares", () => {
  const req = worldOpenSchema.parse({ card: { world: CARD } });
  const { session, events } = openWorldFor(CARD, req);
  assert.deepEqual(events, [{ type: "line", speaker: null, voice: null, text: "Rain on the windows." }]);
  assert.equal(session.history.length, 1);
  assert.deepEqual(listWorldAis(CARD).map((a) => a.name), ["Story", "Mira", "Fortune Mushroom"]);
});

test("a world turn: every AI in the room answers in turn, each on the model its card gave it, and the game gets events in order", async () => {
  const { session } = openWorldFor(CARD, worldOpenSchema.parse({ card: { world: CARD } }));
  const req = worldTurnSchema.parse({ card: { world: CARD }, text: "Evening. Anything warm?", session });
  const { host, calls } = scripted(["The fire pops.\n[trust: add 1]", "Mira: Cocoa. Sit."]);
  const played = await playWorldTurn(host, { card: CARD, req, model: "turn-model" });

  assert.deepEqual(calls.map((c) => [c.ai, c.model]), [[null, null], ["mira", "big-model"]]);
  assert.match(calls[1]!.messages.map((m) => m.content).join("\n"), /The fire pops\./, "the second AI reads what the first said");
  assert.deepEqual(played.events.map((e) => e.type), ["line", "state", "line"]);
  assert.deepEqual(played.events[2], { type: "line", speaker: "Mira", voice: "mira", text: "Cocoa. Sit." });
  assert.equal(played.session.state.variables.trust, 1);
  assert.equal(played.session.history.length, 4, "the greeting, the player, and two lines");
});

test("the first AI failing is no turn; a later one failing is skipped", async () => {
  const req = worldTurnSchema.parse({ card: { world: CARD }, text: "Hello?" });
  await assert.rejects(playWorldTurn(scripted([new Error("401 Unauthorized")]).host, { card: CARD, req, model: "m" }), WorldCallFailed);
  const played = await playWorldTurn(scripted(["The room is quiet.", new Error("timeout")]).host, { card: CARD, req, model: "m" });
  assert.deepEqual(played.events.map((e) => e.type), ["line"]);
});

test("an AI the card declares is called by name: its answer is checked, its fields go where the card says", async () => {
  const req = worldAiSchema.parse({ card: { world: CARD }, ai: "Fortune Mushroom", input: "Will it rain?" });
  const { host, calls } = scripted(['{"fortune":"Great luck","number":7}']);
  const called = await callWorldAi(host, { card: CARD, req });
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.messages.map((m) => m.content).join("\n"), /Tell the player's fortune/);
  assert.deepEqual(called.answer, { text: "Great luck", fields: { fortune: "Great luck", number: 7 }, fallback: false });
  assert.equal(called.session.state.variables.lucky, 7);
  assert.ok(called.events.some((e) => e.type === "line" && e.text === "Great luck"));

  // A model that fails every try: the card's own fallback line, marked as one.
  const dozing = await callWorldAi(scripted([new Error("down")]).host, { card: CARD, req });
  assert.deepEqual([dozing.answer?.text, dozing.answer?.fallback], ["The mushroom dozes.", true]);
});

test("the engine's refusals come back in the API's shape", async () => {
  const req = worldAiSchema.parse({ card: { world: CARD }, ai: "Nobody" });
  await assert.rejects(callWorldAi(scripted([]).host, { card: CARD, req }), (e: unknown) => e instanceof GatewayError && e.status === 400 && e.code === "invalid_request");
  assert.equal(worldTurnSchema.safeParse({ card: { world: CARD }, text: "" }).success, false);
  assert.equal(worldTurnSchema.safeParse({ card: { world: CARD }, text: "hi", session: { version: 2 } }).success, false);
});
