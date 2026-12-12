import assert from "node:assert/strict";
import test from "node:test";
import type { OfficialGeneration } from "../ai-gateway/generate.js";
import { GatewayError } from "../ai-gateway/errors.js";
import {
  WorldCallFailed, callWorldAi, listWorldAis, openWorldFor, playWorldTurn, quietWorldTurn, streamWorldTurn, worldAiSchema, worldOpenSchema, worldQuietSchema, worldTurnSchema,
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

/** The saloon with a clock on the wall that speaks up after 45 quiet seconds. */
const QUIET_CARD = {
  ...CARD,
  entries: [...CARD.entries, { content: "You are the old clock on the wall.", worldbookId: "clock" }],
  worldbooks: [...CARD.worldbooks, { id: "clock", name: "The Clock", activation: { mode: "always" }, host: "card", order: 2, station: {
    kind: "worker", trigger: { on: "quiet", seconds: 45 }, task: "When it has been quiet, tick once and add 1 to trust.",
  } }],
};

test("a quiet turn makes no model call until an AI is due; then its answer comes back as events", async () => {
  const first = await playWorldTurn(scripted(["The fire pops.", "Mira: Cocoa."]).host, {
    card: QUIET_CARD, req: worldTurnSchema.parse({ card: { world: QUIET_CARD }, text: "Evening." }), model: "m",
  });
  const said = Date.parse((first.session.history.at(-1) as { at: string }).at);

  // No session yet: nothing to measure silence from.
  const none = scripted(["never"]);
  assert.deepEqual(await quietWorldTurn(none.host, { card: QUIET_CARD, req: worldQuietSchema.parse({ card: { world: QUIET_CARD } }) }),
    { reason: "none", speaker: null, spoke: false, events: [], session: null });
  assert.equal(none.calls.length, 0);

  // Right after a line nobody is due: no call.
  const early = scripted(["never"]);
  const real = Date.now;
  try {
    Date.now = () => said + 10_000;
    const waiting = await quietWorldTurn(early.host, { card: QUIET_CARD, req: worldQuietSchema.parse({ card: { world: QUIET_CARD }, session: first.session }) });
    assert.equal(waiting.reason, "not-due");
    assert.equal(early.calls.length, 0);

    Date.now = () => said + 60_000;
    const due = scripted(["Tick.\n[trust: add 1]"]);
    const spoke = await quietWorldTurn(due.host, { card: QUIET_CARD, req: worldQuietSchema.parse({ card: { world: QUIET_CARD }, session: first.session }) });
    assert.deepEqual(due.calls.map((c) => c.ai), ["clock"]);
    assert.deepEqual([spoke.reason, spoke.spoke, spoke.speaker], [null, true, { id: "clock", name: "The Clock" }]);
    assert.deepEqual(spoke.events.map((e) => e.type), ["line", "state"]);
    assert.equal(spoke.session?.state.variables.trust, 1);
  } finally { Date.now = real; }
});

test("a streamed world turn tells each line as it is written and each AI's events as it finishes, and ends as the plain turn does", async () => {
  const req = worldTurnSchema.parse({ card: { world: CARD }, text: "Evening. Anything warm?", stream: true });
  const answers = ["The fire pops.\n[trust: add 1]", "Mira: Cocoa. Sit."];
  const host: WorldHost = {
    generate: async (call) => {
      const text = answers.shift() ?? "";
      // The model writes in pieces; a streamed turn hears each one.
      for (const piece of text.match(/.{1,6}/gs) ?? []) await call.onText?.(piece);
      return said(text);
    },
  };
  const seen: Array<{ event: string; data: Record<string, unknown> }> = [];
  const streamed = await streamWorldTurn(host, { card: CARD, req, model: "m" }, (m) => { seen.push(m as never); });

  // In order: the narrator's line typed out, what it came to, then Mira's.
  const kinds = seen.map((m) => (m.event === "text" ? `text:${m.data.ai ?? "story"}` : "events"));
  assert.deepEqual([...new Set(kinds)], ["text:story", "events", "text:mira"]);
  assert.equal(kinds.indexOf("events"), kinds.lastIndexOf("text:story") + 1, "its events come right after its line");
  const typed = (who: string | null) => seen.filter((m) => m.event === "text" && m.data.ai === who)
    .reduce((line, m) => ("delta" in m.data ? line + String(m.data.delta) : String(m.data.replace)), "");
  assert.equal(typed(null).trim(), "The fire pops.", "the value directive is never typed out");
  assert.equal(typed("mira").trim(), "Cocoa. Sit.", "an AI's own name in front of its line is left off");
  const sent = seen.filter((m) => m.event === "events").flatMap((m) => m.data.events as Array<{ type: string }>);
  assert.deepEqual(sent, streamed.events);
  assert.deepEqual(streamed.events.map((e) => e.type), ["line", "state", "line"]);

  // The same turn without streaming comes to the same events.
  const plain = await playWorldTurn(scripted(["The fire pops.\n[trust: add 1]", "Mira: Cocoa. Sit."]).host, { card: CARD, req, model: "m" });
  assert.deepEqual(streamed.events, plain.events);
  assert.equal(streamed.session.state.variables.trust, 1);
});

test("a streamed turn whose first AI cannot answer is no turn; a later one that fails is skipped", async () => {
  const req = worldTurnSchema.parse({ card: { world: CARD }, text: "Hello?", stream: true });
  await assert.rejects(streamWorldTurn(scripted([new Error("401 Unauthorized")]).host, { card: CARD, req, model: "m" }, () => {}), WorldCallFailed);
  const seen: string[] = [];
  const played = await streamWorldTurn(scripted(["The room is quiet.", new Error("timeout")]).host, { card: CARD, req, model: "m" }, (m) => { seen.push(m.event); });
  assert.deepEqual(played.events.map((e) => e.type), ["line"]);
  assert.deepEqual(seen, ["events"]);
});

/** A card with a painter the game calls by name, a town crier, and a sketcher that works every turn. */
const MEDIA_CARD = {
  name: "Harbor",
  entries: [{ content: "A small harbor town at dusk." }],
  ais: [
    { id: "story", name: "Story", when: { kind: "player-speaks" }, where: "card", knows: { lore: "play" }, makes: "words", model: { role: "narrator" } },
    { id: "painter", name: "Painter", when: { kind: "called" }, where: "card", job: "Describe the scene as a picture.", knows: { lore: "card" }, makes: "picture", wordsTo: "story", model: { role: "painter" } },
    { id: "crier", name: "Town crier", when: { kind: "called" }, where: "card", job: "Announce the news.", knows: { lore: "card" }, makes: "speech", wordsTo: "story", model: { role: "voice" } },
    { id: "sketcher", name: "Sketcher", when: { kind: "turns", every: 1 }, where: "card", job: "Sketch what just happened.", knows: { lore: "own" }, makes: "picture", model: { role: "painter" } },
  ],
};

test("a called painter: the host that can draw puts its picture right after what was asked for, and waits for it", async () => {
  const { host } = scripted(["A lighthouse at dusk over a calm harbor."]);
  const asked: Array<{ product: string; text: string; wait: boolean }> = [];
  host.make = async (event, options) => {
    asked.push({ product: event.product, text: event.text, wait: options.wait });
    return { type: "made", ai: event.ai, name: event.name, product: event.product, url: "https://example.test/cdn/a1", assetId: "a1", cost: 21.6 };
  };
  const called = await callWorldAi(host, { card: MEDIA_CARD, req: worldAiSchema.parse({ card: { world: MEDIA_CARD }, ai: "painter", input: "the lighthouse" }) });
  assert.deepEqual(asked, [{ product: "picture", text: "A lighthouse at dusk over a calm harbor.", wait: true }]);
  assert.deepEqual(called.events, [
    { type: "make", ai: "painter", name: "Painter", product: "picture", text: "A lighthouse at dusk over a calm harbor." },
    { type: "made", ai: "painter", name: "Painter", product: "picture", url: "https://example.test/cdn/a1", assetId: "a1", cost: 21.6 },
  ]);
  assert.deepEqual(called.answer?.make, { product: "picture", text: "A lighthouse at dusk over a calm harbor." });
});

test("a host that cannot make it, or fails to, leaves what was asked for so the game can", async () => {
  const none = scripted(["A lighthouse at dusk."]);
  const plain = await callWorldAi(none.host, { card: MEDIA_CARD, req: worldAiSchema.parse({ card: { world: MEDIA_CARD }, ai: "painter" }) });
  assert.deepEqual(plain.events.map((e) => e.type), ["make"]);

  const refuses = scripted(["Hear ye! The ferry is late."]);
  refuses.host.make = async () => null;
  const spoken = await callWorldAi(refuses.host, { card: MEDIA_CARD, req: worldAiSchema.parse({ card: { world: MEDIA_CARD }, ai: "crier" }) });
  assert.deepEqual(spoken.events.map((e) => e.type), ["line", "make"]);

  const breaks = scripted(["A lighthouse at dusk."]);
  breaks.host.make = async () => { throw new Error("provider down"); };
  const failed = await callWorldAi(breaks.host, { card: MEDIA_CARD, req: worldAiSchema.parse({ card: { world: MEDIA_CARD }, ai: "painter" }) });
  assert.deepEqual(failed.events.map((e) => e.type), ["make"]);
});

test("a painter that works every turn does not hold the turn up, plain or streamed", async () => {
  const waits: boolean[] = [];
  const make: NonNullable<WorldHost["make"]> = async (event, options) => {
    waits.push(options.wait);
    return { type: "made", ai: event.ai, name: event.name, product: event.product, url: null, id: "pic-1" };
  };
  const plain = scripted(["The boards creak under your boots.", "A lone figure on a wooden pier at dusk."]);
  plain.host.make = make;
  const played = await playWorldTurn(plain.host, { card: MEDIA_CARD, req: worldTurnSchema.parse({ card: { world: MEDIA_CARD }, text: "I walk to the pier." }), model: "m" });
  assert.deepEqual(played.events.filter((e) => e.type === "make" || e.type === "made"), [
    { type: "make", ai: "sketcher", name: "Sketcher", product: "picture", text: "A lone figure on a wooden pier at dusk." },
    { type: "made", ai: "sketcher", name: "Sketcher", product: "picture", url: null, id: "pic-1" },
  ]);

  const streamed = scripted(["The boards creak under your boots.", "A lone figure on a wooden pier at dusk."]);
  streamed.host.make = make;
  const sent: unknown[] = [];
  const told = await streamWorldTurn(streamed.host, { card: MEDIA_CARD, req: worldTurnSchema.parse({ card: { world: MEDIA_CARD }, text: "I walk to the pier.", stream: true }), model: "m" }, (m) => { sent.push(m); });
  assert.deepEqual(told.events.map((e) => e.type), played.events.map((e) => e.type));
  const streamedEvents = (sent as Array<{ event: string; data: { events?: Array<{ type: string }> } }>).filter((m) => m.event === "events").flatMap((m) => m.data.events ?? []);
  assert.deepEqual(streamedEvents.map((e) => e.type), told.events.map((e) => e.type));
  assert.deepEqual(waits, [false, false]);
});

test("the list of a card's AIs says what each one makes", () => {
  assert.deepEqual(listWorldAis(MEDIA_CARD).map((ai) => [ai.id, ai.makes]), [["story", "words"], ["painter", "picture"], ["crier", "speech"], ["sketcher", "picture"]]);
});
