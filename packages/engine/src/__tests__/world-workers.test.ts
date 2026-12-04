import { describe, it, expect } from "vitest";
import { continueWorldTurn, runWorldTurn, startWorldTurn, type WorldCall, type WorldSession } from "../game/world-turn.js";

/**
 * A tavern with two AIs behind the scenes: a bookkeeper who writes the ledger every second turn,
 * and an auditor who wakes when trust reaches 2 and reads what the bookkeeper wrote.
 */
const card = {
  name: "The Stardrop Saloon",
  entries: [
    { content: "A tavern at the edge of the valley. The narrator describes what happens." },
    { content: "You keep the tavern's books. Terse.", worldbookId: "books" },
  ],
  variables: [{ id: "trust", name: "trust", type: "number", defaultValue: 0, min: 0, max: 10 }],
  worldbooks: [
    { id: "books", name: "Bookkeeper", activation: { mode: "always" }, host: "card", order: 0, station: {
      kind: "worker", trigger: { on: "turns", every: 2 }, task: "Write one line for the ledger.", inputs: [{ kind: "transcript", from: "core", limit: 20 }],
    } },
    { id: "audit", name: "Auditor", activation: { mode: "always" }, host: "card", order: 1, station: {
      kind: "worker", trigger: { on: "conditions", conditions: [{ variableId: "trust", operator: "gte", value: 2 }] }, task: "Say whether the ledger looks honest.",
      inputs: [{ kind: "worker", from: "books" }], model: "careful-model",
    } },
    { id: "idle", name: "Idler", activation: { mode: "always" }, host: "card", order: 2, station: { kind: "worker", trigger: { on: "turns", every: 1 } } },
  ],
};
const text = (call: WorldCall) => call.messages.map((m) => m.content).join("\n");

/** Plays one turn, answering each call from a script keyed by which AI it is for. */
function play(session: WorldSession | null, said: string, answers: Record<string, string>, now: number) {
  const calls: WorldCall[] = [];
  let step = startWorldTurn({ card, session, text: said, now });
  while (!step.done && step.call) {
    calls.push(step.call);
    // Plain JSON between calls, as a host embedding the engine passes it.
    step = continueWorldTurn(JSON.parse(JSON.stringify(step)), answers[step.call.voice ?? "story"] ?? "");
  }
  return { step, calls };
}

describe("world turn: the AIs behind the scenes", () => {
  it("wakes each on its own trigger after the voices, hands it what it is wired to read, and keeps what it wrote", () => {
    const one = play(null, "An ale, please.", { story: "She pours one.\n[trust: add 1]" }, 1_000);
    // Turn 1: not the bookkeeper's turn, trust is 1. An AI with no task is never asked.
    expect(one.calls.map((c) => c.voice)).toEqual([null]);
    expect(one.step.session.runs?.workers ?? []).toEqual([]);

    const two = play(one.step.session, "Another.", {
      story: "She pours another.\n[trust: add 1]", books: "Two ales sold.", audit: "The ledger is honest.",
    }, 2_000);
    expect(two.calls.map((c) => [c.voice, !!c.behind, c.model])).toEqual([[null, false, null], ["books", true, null], ["audit", true, "careful-model"]]);
    // The bookkeeper is who its entries say, has its task, and reads the conversation it is wired to.
    expect(text(two.calls[1]!)).toContain("You keep the tavern's books.");
    expect(text(two.calls[1]!)).toContain("Write one line for the ledger.");
    expect(text(two.calls[1]!)).toContain("She pours another.");
    // The auditor woke on trust reaching 2, and reads what the bookkeeper just wrote.
    expect(text(two.calls[2]!)).toContain("Two ales sold.");
    expect(text(two.calls[2]!)).not.toContain("She pours another.");

    expect(two.step.events.filter((e) => e.type === "written")).toEqual([
      { type: "written", ai: "books", name: "Bookkeeper", text: "Two ales sold." },
      { type: "written", ai: "audit", name: "Auditor", text: "The ledger is honest." },
    ]);
    // Never a line for the player, and never part of what was said.
    expect(two.step.events.filter((e) => e.type === "line")).toHaveLength(1);
    expect(two.step.session.history).toHaveLength(4);
    expect(two.step.session.runs?.workers).toMatchObject([
      { bookId: "books", index: 1, status: "ready", text: "Two ales sold.", cause: "turns:2" },
      { bookId: "audit", index: 1, status: "ready", text: "The ledger is honest.", cause: "conditions" },
    ]);

    // Turn 3: trust stays at or above 2, which is not a new event; the bookkeeper sleeps until turn 4.
    const three = play(two.step.session, "Thanks.", { story: "She nods." }, 3_000);
    expect(three.calls.map((c) => c.voice)).toEqual([null]);
    const four = play(three.step.session, "One for the road.", { story: "Last one.", books: "Three ales sold." }, 4_000);
    expect(four.calls.map((c) => c.voice)).toEqual([null, "books"]);
    expect(four.step.session.runs?.workers?.filter((o) => o.bookId === "books").map((o) => o.index)).toEqual([1, 2]);
  });

  it("a worker whose call fails is recorded as failed, says nothing, and the turn still ends", async () => {
    const first = play(null, "An ale.", { story: "Poured." }, 1_000);
    const seen: Array<string | null> = [];
    const played = await runWorldTurn({
      card, session: first.step.session, text: "Another.", now: 2_000,
      llm: async (call) => {
        seen.push(call.voice);
        if (call.behind) throw new Error("provider down");
        return "Poured again.";
      },
    });
    expect(seen).toEqual([null, "books"]);
    expect(played.events.filter((e) => e.type === "written")).toEqual([]);
    expect(played.session.runs?.workers).toMatchObject([{ bookId: "books", status: "failed", cause: "turns:2" }]);
    expect(played.events.filter((e) => e.type === "line")).toHaveLength(1);
  });

  it("lines carry the time they were said, never running backwards on a clock that does", () => {
    const one = play(null, "Hello.", { story: "Hello yourself." }, 5_000);
    const two = play(one.step.session, "Again.", { story: "Again." }, 1_000);
    const times = two.step.session.history.map((l) => Date.parse(l.at ?? ""));
    expect(times.every((t) => Number.isFinite(t))).toBe(true);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(new Set(times.slice(1, 3)).size).toBe(2);
  });
});
