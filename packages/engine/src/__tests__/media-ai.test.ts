import { describe, it, expect } from "vitest";
import { runAiCall } from "../game/ai-function.js";
import { runWorldTurn } from "../game/world-turn.js";
import { makeEventFor, mediaProductOf } from "../game/media-ai.js";

/** A card whose AIs make more than words: a painter and a voice called by name, and a painter that works every turn. */
const card = {
  name: "Harbor",
  entries: [{ content: "A small harbor town at dusk." }, { content: "You paint what the scene looks like, in one sentence.", worldbookId: "painter" }],
  variables: [{ id: "mood", name: "Mood", type: "string", defaultValue: "calm" }],
  ais: [
    { id: "story", name: "Story", when: { kind: "player-speaks" }, where: "card", knows: { lore: "play" }, makes: "words", model: { role: "narrator" } },
    { id: "painter", name: "Painter", when: { kind: "called" }, where: "card", job: "Describe the scene as a picture.", knows: { lore: "card" }, makes: "picture", wordsTo: "story",
      onFail: { retries: 0, lines: ["The painter has stepped out."] }, model: { role: "painter" } },
    { id: "crier", name: "Town crier", when: { kind: "called" }, where: "card", job: "Announce the news in one line.", knows: { lore: "card" }, makes: "speech", wordsTo: "story", model: { role: "voice" } },
    { id: "sketcher", name: "Sketcher", when: { kind: "turns", every: 1 }, where: "card", job: "Sketch what just happened, in one sentence.", knows: { lore: "own" }, makes: "picture", model: { role: "painter" } },
  ],
};

describe("AIs that make a picture or speech", () => {
  it("a painter called by name writes a description, and the engine asks the host to draw it instead of saying it", async () => {
    const step = await runAiCall({ card, ai: "painter", input: "the lighthouse", llm: async () => "A lighthouse at dusk over a calm harbor, oil painting." });
    expect(step.answer).toMatchObject({ text: "A lighthouse at dusk over a calm harbor, oil painting.", fallback: false, make: { product: "picture", text: "A lighthouse at dusk over a calm harbor, oil painting." } });
    expect(step.events).toEqual([{ type: "make", ai: "painter", name: "Painter", product: "picture", text: "A lighthouse at dusk over a calm harbor, oil painting." }]);
    // The description is not a line of the story.
    expect(step.session.history).toEqual([]);
  });

  it("a voice's line is said in the story and also asked to be spoken", async () => {
    const step = await runAiCall({ card, ai: "crier", input: "", llm: async () => "Hear ye! The ferry is late again." });
    expect(step.events).toEqual([
      { type: "line", speaker: "Town crier", voice: "crier", text: "Hear ye! The ferry is late again." },
      { type: "make", ai: "crier", name: "Town crier", product: "speech", text: "Hear ye! The ferry is late again." },
    ]);
    expect(step.session.history).toHaveLength(1);
  });

  it("a painter whose call fails falls back to its line as words: nothing is asked to be drawn", async () => {
    const step = await runAiCall({ card, ai: "painter", input: "", llm: async () => "" });
    expect(step.answer).toMatchObject({ text: "The painter has stepped out.", fallback: true });
    expect(step.answer?.make).toBeUndefined();
    expect(step.events.filter((e) => e.type === "make")).toEqual([]);
  });

  it("a painter that works behind the scenes every turn asks for a picture, not a note for the other AIs", async () => {
    const played = await runWorldTurn({
      card, text: "I walk down to the pier.",
      llm: async (call) => call.behind ? "A lone figure on a wooden pier at dusk." : "The boards creak under your boots.",
    });
    expect(played.events.filter((e) => e.type === "make")).toEqual([{ type: "make", ai: "sketcher", name: "Sketcher", product: "picture", text: "A lone figure on a wooden pier at dusk." }]);
    expect(played.events.filter((e) => e.type === "written")).toEqual([]);
    expect(played.events.find((e) => e.type === "line")).toMatchObject({ text: "The boards creak under your boots." });
  });

  it("only pictures, speech and video are made; words, fields and anything unknown are not", () => {
    expect(["picture", "speech", "video", "words", "fields", "song", undefined].map((makes) => mediaProductOf({ makes }))).toEqual(["picture", "speech", "video", null, null, null, null]);
    expect(makeEventFor({ makes: "picture" }, "a", "A", "   ")).toBeNull();
    expect(makeEventFor({ makes: "words" }, "a", "A", "hello")).toBeNull();
  });
});
