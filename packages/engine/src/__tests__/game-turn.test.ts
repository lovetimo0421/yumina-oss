import { describe, it, expect } from "vitest";
import {
  GameTurnError, applyGameRecap, characterMemory, finishGameTurn, prepareGameTurn, runGameTurn,
  type GameSaveMemory, type GameTurnInput,
} from "../game/turn.js";
import { GAME_RECAP_FILL, GAME_RECAP_KEEP_NEWEST, buildGameRecapPrompt, readGameRecap } from "../game/recap.js";
import { withStoryMergeBudget } from "../memory/story-summary-prompts.js";
import { buildSummaryLanguageInstruction } from "../memory/summary-language.js";
import { STORY_SUMMARY_MAX_CHARS, normalizeStorySummaryText } from "../memory/session-compaction-core.js";

const manifest = {
  version: 1,
  game: { id: "steam:413150", name: "Stardew Valley" },
  rules: "Villagers speak in one or two short sentences.",
  inputs: [{ id: "hearts", type: "number", description: "Friendship hearts, 0 to 14.", example: 3 }],
  outputs: [{ id: "friendship_delta", type: "number", min: -20, max: 20, description: "Friendship this line earns or costs." }],
  actions: [{
    id: "give_item", description: "Hand the player something.",
    params: { item: { type: "string", enum: ["coffee", "a daffodil"] } },
    limits: { perPeriod: 1 }, when: [{ input: "hearts", min: 2, reason: "you barely know the player" }],
  }],
  choices: 3,
};
const card = { name: "Mira", entries: [
  { content: "You are Mira, who runs the saloon. Dry, kind underneath." },
  { name: "secret", content: "Mira once sailed with the Crimson Fleet.", keywords: ["Crimson Fleet"] },
] };
const base: GameTurnInput = { character: "mira", card, manifest, text: "Morning! Anything warm?", inputs: { hearts: 3 }, period: "day-1" };
const GIVES = 'Up since four? You look it.\n[friendship_delta: set 50]\n[choices: set ["Thanks.","Extra strong.","What do I owe you?"]]\n[action: set {"id":"give_item","params":{"item":"coffee"}}]';
const text = (prep: { messages: { content: string }[] }) => prep.messages.map((m) => m.content).join("\n");

describe("game turn: a whole turn with no server", () => {
  it("puts the game's rules, the card and this turn's actions in the prompt, and nothing the game did not send", () => {
    const prep = prepareGameTurn(base);
    const prompt = text(prep);
    expect(prompt).toContain("You are a character inside the game Stardew Valley");
    expect(prompt).toContain("Villagers speak in one or two short sentences.");
    expect(prompt).toContain("You are Mira");
    expect(prompt).toContain("give_item");
    expect(prompt).not.toContain("Crimson Fleet");
    expect(prep.matchedEntryIds).not.toContain("entry_2");
    expect(prep.offered.map((a) => a.id)).toEqual(["give_item"]);
  });

  it("returns the clean line, the suggested replies, clamped outputs and the checked action", () => {
    const { turn, memory } = finishGameTurn(prepareGameTurn(base), GIVES, "turn-1");
    expect(turn.text).toBe("Up since four? You look it.");
    expect(turn.choices).toEqual(["Thanks.", "Extra strong.", "What do I owe you?"]);
    expect(turn.outputs).toEqual({ friendship_delta: 20 });
    expect(turn.action).toEqual({ id: "give_item", params: { item: "coffee" }, status: "accepted" });
    expect(turn.memory.head).toBe("turn-1");
    expect(memory.turns).toHaveLength(1);
  });

  it("counts limits from the save's memory, and an older save gets them back", () => {
    const first = finishGameTurn(prepareGameTurn(base), GIVES, "turn-1");
    const again = prepareGameTurn({ ...base, text: "One more?", memory: first.memory, conversation: first.turn.conversation });
    expect(again.offered).toEqual([]);
    expect(again.unavailable[0]).toMatchObject({ id: "give_item", code: "limit" });
    const refused = finishGameTurn(again, GIVES, "turn-2");
    expect(refused.turn.action).toMatchObject({ id: "give_item", status: "rejected", code: "limit" });
    expect(refused.turn.choices).toEqual([]);
    // The save from before the first turn: nothing was given in that timeline.
    expect(prepareGameTurn({ ...base, text: "One more?", memory: null }).offered.map((a) => a.id)).toEqual(["give_item"]);
    // A new period gives it back too.
    expect(prepareGameTurn({ ...base, memory: first.memory, period: "day-2" }).offered.map((a) => a.id)).toEqual(["give_item"]);
  });

  it("an action the game reports as not applied does not spend the limit, and the character is told", () => {
    const first = finishGameTurn(prepareGameTurn(base), GIVES, "turn-1");
    const next = prepareGameTurn({
      ...base, text: "Did I get it?", memory: first.memory,
      results: [{ turnId: "turn-1", action: "give_item", applied: false, note: "bag full" }],
    });
    expect(next.offered.map((a) => a.id)).toEqual(["give_item"]);
    expect(next.userText).toContain("give_item did NOT happen: bag full");
  });

  it("refuses what the game's rules rule out this turn: a failed condition, the allow list, a narrowed value", () => {
    const stranger = prepareGameTurn({ ...base, inputs: { hearts: 0 } });
    expect(stranger.unavailable[0]).toMatchObject({ id: "give_item", code: "not_allowed", reason: "you barely know the player" });
    expect(finishGameTurn(stranger, GIVES).turn.action).toMatchObject({ status: "rejected", code: "not_allowed" });

    expect(finishGameTurn(prepareGameTurn({ ...base, allow: [] }), GIVES).turn.action).toMatchObject({ status: "rejected", code: "not_allowed" });

    const onlyDaffodil = prepareGameTurn({ ...base, allow: [{ id: "give_item", params: { item: { enum: ["a daffodil"] } } }] });
    expect(finishGameTurn(onlyDaffodil, GIVES).turn.action).toMatchObject({ status: "rejected", code: "invalid_params", params: { item: "coffee" } });
  });

  it("keeps one memory per character, and remembers earlier conversations as earlier", () => {
    const one = finishGameTurn(prepareGameTurn(base), GIVES, "turn-1");
    const other = finishGameTurn(prepareGameTurn({ ...base, character: "gus", memory: one.memory, text: "Hi Gus" }), "Hello.", "turn-2");
    expect(characterMemory(other.memory, "mira").map((t) => t.id)).toEqual(["turn-1"]);
    expect(characterMemory(other.memory, "gus").map((t) => t.id)).toEqual(["turn-2"]);
    const later = prepareGameTurn({ ...base, memory: other.memory, text: "Back again." });
    expect(text(later)).toContain("[An earlier conversation (day-1).] Morning! Anything warm?");
    expect(text(later)).not.toContain("Hi Gus");
  });

  it("is plain JSON between its halves, for hosts that pass text across", () => {
    const prep = JSON.parse(JSON.stringify(prepareGameTurn(base)));
    const { turn, memory } = finishGameTurn(prep, GIVES, "turn-1");
    expect(turn.action?.status).toBe("accepted");
    const again = prepareGameTurn({ ...base, memory: JSON.parse(JSON.stringify(memory)) as GameSaveMemory });
    expect(again.offered).toEqual([]);
  });

  it("works with a card and nothing else: free conversation with three suggested replies", async () => {
    const { turn } = await runGameTurn({
      character: "huang", card: { name: "Old Huang", entries: [{ content: "You are Old Huang." }] }, text: "Hello",
      llm: async () => 'Hm.\n[choices: set ["A","B","C"]]\n[action: set {"id":"give_gold"}]',
    });
    expect(turn.text).toBe("Hm.");
    expect(turn.choices).toEqual([]);
    expect(turn.action).toMatchObject({ id: "give_gold", status: "rejected", code: "unknown_action" });
  });

  it("says what is wrong with a bad card, manifest or request", () => {
    const code = (fn: () => unknown) => { try { fn(); } catch (e) { return e instanceof GameTurnError ? e.code : "other"; } return "none"; };
    expect(code(() => prepareGameTurn({ ...base, card: { entries: [] } }))).toBe("invalid_card");
    expect(code(() => prepareGameTurn({ ...base, card: { name: "X", entries: [{ name: "no content" }] } }))).toBe("invalid_card");
    expect(code(() => prepareGameTurn({ ...base, card: { name: "X", entries: [{ content: "x".repeat(300 * 1024) }] } }))).toBe("card_too_large");
    expect(code(() => prepareGameTurn({ ...base, manifest: { version: 2 } }))).toBe("invalid_manifest");
    expect(code(() => prepareGameTurn({ ...base, character: "has space" }))).toBe("invalid_request");
    expect(code(() => prepareGameTurn({ ...base, text: "" }))).toBe("invalid_request");
  });
});

describe("game turn: memory size and long-term memory", () => {
  const RECAP = "## Story So Far\nThe player told Mira about the lighthouse key in their first talk.\n## Major Open Threads\n- The key is still missing.\n## Important Past Events\n- None.";
  const SMALL = { storyMemory: 160 };
  /** Plays `n` turns and returns the save's memory, with any recap call it asked for left undone. */
  function play(n: number, memory: GameSaveMemory | null = null, size: { storyMemory?: number; maxContext?: number } = {}) {
    let due = null as ReturnType<typeof finishGameTurn>["recapDue"];
    let mem = memory;
    const from = mem?.turns.length ?? 0;
    for (let i = from; i < from + n; i++) {
      const done = finishGameTurn(prepareGameTurn({ ...base, ...size, text: `player line ${i}`, memory: mem }), `mira line ${i}`, `turn-${i}`);
      mem = done.memory; due = done.recapDue;
      if (due) break;
    }
    return { memory: mem!, due };
  }

  it("sends the whole conversation word for word while it fits the memory size: there is no fixed number of turns", () => {
    const { memory, due } = play(60);
    expect(due).toBeNull();
    const prep = prepareGameTurn({ ...base, text: "And now?", memory });
    expect(text(prep)).toContain("player line 0");
    expect(text(prep)).toContain("player line 59");
    expect(prep.droppedTurns).toBe(0);
    expect(prep.fill).toBeLessThan(GAME_RECAP_FILL);
  });

  it("asks for a recap when the memory size is nearly full, before anything is left out", () => {
    const { memory, due } = play(200, null, SMALL);
    expect(due).not.toBeNull();
    const own = memory.turns.length;
    expect(own).toBeLessThan(200);
    // It takes in the oldest third and leaves the newest turns word for word.
    expect(due!.turns[0]!.id).toBe("turn-0");
    expect(due!.turns.length).toBe(Math.ceil(own / 3));
    expect(due!.turns.length).toBeLessThanOrEqual(own - GAME_RECAP_KEEP_NEWEST);
    const prompt = buildGameRecapPrompt(due!, { gameName: "Stardew Valley", characterName: "Mira" }).map((m) => m.content).join("\n");
    expect(prompt).toContain("player line 0");
    expect(prompt).toContain("## Story So Far");
    expect(prompt).not.toContain(`player line ${own - 1}`);
  });

  it("carries the recap in the prompt, with every turn it does not cover still word for word", () => {
    const { memory, due } = play(200, null, SMALL);
    const kept = applyGameRecap(memory, due!, RECAP);
    const folded = due!.turns.length;
    const after = text(prepareGameTurn({ ...base, ...SMALL, text: "And now?", memory: kept }));
    expect(after).toContain("lighthouse key");
    expect(after).not.toContain("player line 0\n");
    expect(after).toContain(`player line ${folded}`);
    expect(after).toContain(`player line ${memory.turns.length - 1}`);
    // The next call is several turns away, and starts where this one ended.
    const next = play(200, kept, SMALL);
    expect(next.memory.turns.length - memory.turns.length).toBeGreaterThan(2);
    expect(next.due?.previous).toContain("lighthouse key");
    expect(next.due?.turns[0]?.id).toBe(`turn-${folded}`);
  });

  it("a bigger memory size keeps more of the conversation before the first recap", () => {
    const small = play(400, null, { storyMemory: 160 }).memory.turns.length;
    const large = play(400, null, { storyMemory: 640 }).memory.turns.length;
    expect(large).toBeGreaterThan(small * 2);
  });

  it("an unusable answer changes nothing, and an older save has its own older memory", () => {
    const { memory, due } = play(200, null, SMALL);
    expect(applyGameRecap(memory, due!, "")).toBe(memory);
    expect(applyGameRecap(memory, due!, "<think>hmm</think>")).toBe(memory);
    const kept = applyGameRecap(memory, due!, `<think>plan</think>${RECAP}`);
    expect(kept.recaps?.mira?.text.startsWith("## Story So Far")).toBe(true);
    // A save from before those turns existed: the recap's turns are not in it, so it is not used.
    const older: GameSaveMemory = { version: 1, turns: [], recaps: kept.recaps };
    expect(text(prepareGameTurn({ ...base, memory: older }))).not.toContain("lighthouse key");
  });

  it("writes the recap call from the Story Summary's own instruction, language rule and clean-up", () => {
    const due = { character: "mira", previous: "", turns: [], through: "turn-x", covered: 1 };
    const standard = buildGameRecapPrompt(due)[0]!.content;
    expect(standard).toContain(withStoryMergeBudget([], false)[0]!.content);
    expect(standard).toContain(buildSummaryLanguageInstruction("auto", { keepEnglishHeadings: true, autoSourceLabel: "the turns" }));
    // A host with a small output limit names a smaller target; a known reply language is named to the model.
    const hosted = buildGameRecapPrompt(due, { targetTokens: 600, language: "ja" })[0]!.content;
    expect(hosted).toContain("Aim for about 600 tokens TOTAL");
    expect(hosted).toContain(buildSummaryLanguageInstruction("ja", { keepEnglishHeadings: true, autoSourceLabel: "the turns" }));
    expect(readGameRecap(due, "```markdown\n" + RECAP + "\n```")?.text).toBe(normalizeStorySummaryText(RECAP));
    expect(readGameRecap(due, RECAP + "\n" + Array.from({ length: 3000 }, (_, i) => `- Event ${i}.`).join("\n"))?.text.length).toBeLessThanOrEqual(STORY_SUMMARY_MAX_CHARS);
    // One line over and over is not a memory.
    expect(readGameRecap(due, RECAP + "\n" + "- The key is still missing.\n".repeat(200))).toBeNull();
  });

  it("records what the game refused as not having happened", () => {
    const refused = finishGameTurn(prepareGameTurn({ ...base, inputs: { hearts: 0 }, memory: null }), GIVES, "turn-x");
    const prompt = buildGameRecapPrompt({ character: "mira", previous: "", turns: refused.memory.turns, through: "turn-x", covered: 1 }).map((m) => m.content).join("\n");
    expect(prompt).toContain("the game refused");
    expect(prompt).toContain("It did not happen.");
  });

  it("runGameTurn makes the recap call itself, and a failed one leaves the turn standing", async () => {
    const isRecap = (messages: { content: string }[]) => messages[0]!.content.startsWith("You keep the memory");
    const run = async (recapAnswer: () => string) => {
      let mem: GameSaveMemory | null = null, recapCalls = 0, last = "";
      for (let i = 0; i < 200 && !recapCalls; i++) {
        const done = await runGameTurn({
          ...base, ...SMALL, text: `player line ${i}`, memory: mem,
          llm: async (messages) => { if (isRecap(messages)) { recapCalls++; return recapAnswer(); } return `mira line ${i}`; },
        });
        mem = done.memory; last = done.turn.text;
      }
      return { mem: mem!, recapCalls, last };
    };
    const ok = await run(() => RECAP);
    expect(ok.recapCalls).toBe(1);
    expect(ok.mem.recaps?.mira?.text).toContain("lighthouse key");
    const failed = await run(() => { throw new Error("down"); });
    expect(failed.recapCalls).toBe(1);
    expect(failed.last).toMatch(/^mira line/);
    expect(failed.mem.recaps).toBeUndefined();
  });
});
