import { describe, it, expect } from "vitest";
import { continueAiCall, runAiCall, startAiCall, worldAis } from "../game/ai-function.js";
import { startWorldTurn, continueWorldTurn } from "../game/world-turn.js";

const card = {
  name: "Mushroom Tavern",
  entries: [
    { content: "A tavern run by Yumina, a talking mushroom." },
    { content: "You are the Fortune Mushroom. You speak in riddles.", worldbookId: "fortune" },
  ],
  variables: [
    { id: "lucky", name: "Lucky Number", type: "number", defaultValue: 0, min: 0, max: 9 },
    { id: "tipsiness", name: "Tipsiness", type: "number", defaultValue: 2 },
  ],
  worldbooks: [
    { id: "ratking", name: "Rat King", activation: { mode: "always" }, host: "card", order: 0, station: { kind: "narrator", model: "chatty-model" } },
    { id: "fortune", name: "Fortune Mushroom", activation: { mode: "always" }, host: "card", order: 1, station: {
      kind: "worker", trigger: { on: "ui" }, task: "Tell the player's fortune.", takes: "what the player asked",
      sees: { variables: ["tipsiness"], history: 4 },
      output: [
        { name: "fortune", type: "choice", options: ["Great luck", "Good luck", "A little bad luck"], to: { kind: "say" } },
        { name: "number", type: "number", min: 1, max: 9, to: { kind: "variable", variableId: "lucky" } },
        { name: "omen", type: "text", to: { kind: "event", name: "candle_flickers" } },
      ],
      onError: { retries: 1, fallback: ["The mushroom dozes."], randomChoice: true }, cooldownSec: 60,
    } },
    { id: "books", name: "Bookkeeper", activation: { mode: "always" }, host: "card", order: 2, station: { kind: "worker", trigger: { on: "turns", every: 5 }, task: "Keep the ledger." } },
    { id: "judge", name: "Dice judge", activation: { mode: "always" }, host: "unplaced", order: 3, station: { kind: "custom", takes: "the roll" } },
  ],
};
const text = (messages: { content: string }[]) => messages.map((m) => m.content).join("\n");

describe("AI functions: every AI in a work, in one shape", () => {
  it("lists the card's own AI first, then each declared AI with when it acts, what it answers and how code calls it", () => {
    const ais = worldAis(card);
    expect(ais.map((a) => [a.id, a.when.kind, a.where])).toEqual([
      ["story", "player-speaks", "card"],
      ["ratking", "player-speaks", "card"],
      ["fortune", "called", "card"],
      ["books", "turns", "card"],
      ["judge", "called", null],
    ]);
    const fortune = ais.find((a) => a.id === "fortune")!;
    expect(fortune.call).toBe('callAi("Fortune Mushroom", input)');
    expect(fortune.does).toBe("Tell the player's fortune.");
    expect(fortune.returns).toEqual([
      { name: "fortune", type: "choice", options: ["Great luck", "Good luck", "A little bad luck"], to: "say" },
      { name: "number", type: "number", min: 1, max: 9, to: "variable" },
      { name: "omen", type: "text", to: "event" },
    ]);
    expect(ais.find((a) => a.id === "ratking")!.model).toBe("chatty-model");
    expect(ais.find((a) => a.id === "books")!.when).toEqual({ kind: "turns", every: 5 });
    // Each also says what it makes, the role its model is chosen by, and carries the whole definition.
    expect(ais.map((a) => [a.id, a.makes, a.role])).toEqual([
      ["story", "words", "narrator"], ["ratking", "words", "narrator"], ["fortune", "fields", "decider"], ["books", "words", "decider"], ["judge", "words", "decider"],
    ]);
    expect(fortune.definition).toMatchObject({
      knows: { lore: "card", values: ["tipsiness"], recent: 4 }, cooldownSec: 60,
      onFail: { retries: 1, lines: ["The mushroom dozes."], anyAllowed: true }, model: { role: "decider" },
    });
    expect(ais.find((a) => a.id === "ratking")!.definition.model).toEqual({ role: "narrator", pin: "chatty-model" });
  });

  it("calls an AI by name: its job, what it sees and the fields it must answer with are in the prompt", () => {
    const step = startAiCall({ card, ai: "Fortune Mushroom", input: "Will I find the key?", now: 1_000_000 });
    expect(step.call).toMatchObject({ json: true, model: null, timeoutSec: 25 });
    const prompt = text(step.call!.messages);
    expect(prompt).toContain("Tell the player's fortune.");
    expect(prompt).toContain("You are the Fortune Mushroom");
    expect(prompt).toContain("Tipsiness: 2");
    expect(prompt).toContain('"fortune": one of: "Great luck", "Good luck", "A little bad luck"');
    expect(prompt).toContain("Will I find the key?");
  });

  it("checks the answer, sends each field where the card says, and gives the game events to play", () => {
    const step = continueAiCall(startAiCall({ card, ai: "fortune", input: "?", now: 1_000_000 }),
      '```json\n{ "fortune": "Good luck", "number": 42, "omen": "a moth" }\n```');
    expect(step.done).toBe(true);
    expect(step.answer).toEqual({ text: "Good luck", fields: { fortune: "Good luck", number: 9, omen: "a moth" }, fallback: false });
    expect(step.session.state.variables.lucky).toBe(9);                       // clamped to the field's range
    expect(step.events).toEqual([
      { type: "line", speaker: "Fortune Mushroom", voice: "fortune", text: "Good luck" },
      { type: "state", changes: [expect.objectContaining({ variableId: "lucky", newValue: 9 })] },
      { type: "event", name: "candle_flickers" },
    ]);
    expect(step.session.history.at(-1)).toEqual({ role: "assistant", content: "Good luck", voice: "fortune" });
  });

  it("asks again with the reason when the answer is not usable, then falls back to the card's own line", () => {
    let step = startAiCall({ card, ai: "fortune", input: "?", now: 1_000_000 });
    step = continueAiCall(step, '{ "fortune": "Terrible luck", "number": 3, "omen": "x" }');
    expect(step.done).toBe(false);
    expect(text(step.call!.messages)).toContain('"fortune" must be one of');
    step = continueAiCall(step, "");                                          // the retry timed out
    expect(step.done).toBe(true);
    expect(step.answer!.fallback).toBe(true);
    expect(["Great luck", "Good luck", "A little bad luck"]).toContain(step.answer!.fields.fortune);
    expect(step.answer!.fields.number).toBe(1);
  });

  it("respects the card's cooldown, from the session the game saved", () => {
    const first = continueAiCall(startAiCall({ card, ai: "fortune", now: 1_000_000 }), '{ "fortune": "Great luck", "number": 5, "omen": "o" }');
    const saved = JSON.parse(JSON.stringify(first.session));
    const soon = startAiCall({ card, ai: "fortune", session: saved, now: 1_000_000 + 30_000 });
    expect(soon).toMatchObject({ done: true, skipped: "cooldown", answer: null });
    expect(startAiCall({ card, ai: "fortune", session: saved, now: 1_000_000 + 61_000 }).done).toBe(false);
  });

  it("shares one session with the world turn: a called AI reads what was just said", () => {
    let turn = startWorldTurn({ card, text: "I slam the door." });
    turn = continueWorldTurn(turn, "Dust falls from the rafters.");
    turn = continueWorldTurn(turn, "Mind the hinges!");
    const step = startAiCall({ card, ai: "fortune", session: turn.session, now: 2_000_000 });
    expect(text(step.call!.messages)).toContain("Dust falls from the rafters.");
    expect(text(step.call!.messages)).toContain("Player: I slam the door.");
  });

  it("runAiCall makes the calls itself, and an unknown or parked AI is an error the caller can read", async () => {
    let calls = 0;
    const done = await runAiCall({ card, ai: "fortune", now: 3_000_000, llm: async () => { calls++; if (calls === 1) throw new Error("down"); return '{ "fortune": "Great luck", "number": 7, "omen": "o" }'; } });
    expect(calls).toBe(2);
    expect(done.answer).toMatchObject({ text: "Great luck", fallback: false });
    expect(() => startAiCall({ card, ai: "Nobody" })).toThrow(/No AI named "Nobody"/);
    expect(() => startAiCall({ card, ai: "Dice judge" })).toThrow(/No AI named/);   // not placed: off
  });

  it("hands back the rest of the session untouched: what the AIs behind the scenes wrote survives a call", () => {
    const runs = { workers: [{ bookId: "books", index: 1, at: "2026-12-03T00:00:00.000Z", status: "ready" as const, text: "Two ales sold." }] };
    const opened = startAiCall({ card, ai: "Fortune Mushroom", input: "Will it rain?", now: 1_000 });
    const step = continueAiCall(startAiCall({ card, ai: "Fortune Mushroom", input: "Will it rain?", session: { ...opened.session, runs }, now: 1_000 }), '{"fortune":"Great luck","number":7,"omen":"x"}');
    expect(step.session.runs).toEqual(runs);
  });
});
