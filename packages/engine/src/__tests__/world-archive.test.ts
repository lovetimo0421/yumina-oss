import { describe, it, expect } from "vitest";
import { continueWorldTurn, startWorldTurn, runWorldTurn, type WorldCall, type WorldSession } from "../game/world-turn.js";

/**
 * A town with a cellar. The cellar is a scenario that archives its runs: while `place` is "cellar"
 * it is open, and when the player leaves, what happened down there becomes one memory. A chronicler
 * wakes when the cellar closes and reads that memory.
 */
const card = {
  name: "Rat Cellar",
  entries: [
    { content: "A quiet town with a cellar under the inn. The narrator describes what happens." },
    { content: "Down here it is dark and wet.", worldbookId: "cellar" },
    { content: "You keep the town's chronicle.", worldbookId: "chron" },
  ],
  variables: [{ id: "place", name: "place", type: "string", defaultValue: "town" }],
  worldbooks: [
    { id: "cellar", name: "The Cellar", order: 0,
      activation: { mode: "conditions", conditions: [{ variableId: "place", operator: "eq", value: "cellar" }], conditionLogic: "all" },
      station: { kind: "narrator", onClose: "archive", archivePrompt: "Always say whether the rat lived." } },
    { id: "chron", name: "Chronicler", activation: { mode: "always" }, host: "card", order: 1, station: {
      kind: "worker", trigger: { on: "module-closed", from: "cellar" }, task: "Write one line for the chronicle.", inputs: [{ kind: "memory", from: "cellar" }],
    } },
  ],
};
const text = (call: WorldCall) => call.messages.map((m) => m.content).join("\n");

function play(session: WorldSession | null, said: string, answers: string[], now: number) {
  const calls: WorldCall[] = [];
  let step = startWorldTurn({ card, session, text: said, now });
  while (!step.done && step.call) {
    calls.push(step.call);
    step = continueWorldTurn(JSON.parse(JSON.stringify(step)), answers.shift() ?? "");
  }
  return { step, calls };
}

describe("world turn: a finished scenario becomes a memory", () => {
  it("writes the memory when the scenario closes, hands it to the AI its ending wakes, and folds the run's lines out of later prompts", () => {
    const one = play(null, "Hello.", ["A quiet morning in town."], 1_000);
    const two = play(one.step.session, "I go down to the cellar.", ['Down you go.\n[place: set "cellar"]'], 2_000);
    const three = play(two.step.session, "I fight the rat.", ["The rat bites your boot."], 3_000);
    expect(three.calls).toHaveLength(1);
    expect(three.step.session.runs?.open?.cellar).toBeTruthy();

    const four = play(three.step.session, "I climb back out.", [
      'Daylight again.\n[place: set "town"]',
      "Went down, fought a rat, climbed out. The rat lived.",
      "The innkeeper's guest braved the cellar.",
    ], 4_000);
    // After the reply: the cellar's memory is written, then the chronicler its ending woke.
    expect(four.calls.map((c) => [c.voice, !!c.behind])).toEqual([["cellar", false], ["cellar", true], ["chron", true]]);
    const archive = text(four.calls[1]!);
    expect(archive).toContain("ARCHIVED MEMORY");
    expect(archive).toContain("The Cellar");
    expect(archive).toContain("The rat bites your boot.");
    expect(archive).toContain("Always say whether the rat lived.");
    expect(archive).not.toContain("A quiet morning in town.");
    // The chronicler reads the memory, not a placeholder.
    expect(text(four.calls[2]!)).toContain("The rat lived.");

    expect(four.step.events.filter((e) => e.type === "archived")).toEqual([
      { type: "archived", scenario: "cellar", name: "The Cellar", run: 1, text: "Went down, fought a rat, climbed out. The rat lived." },
    ]);
    expect(four.step.session.runs?.closed).toMatchObject([{ bookId: "cellar", runIndex: 1, summaryStatus: "ready", summary: "Went down, fought a rat, climbed out. The rat lived." }]);

    // Next turn: the run's lines are out of the prompt and its memory stands in. The session keeps every line.
    const five = play(four.step.session, "What now?", ["The town yawns."], 5_000);
    const prompt = text(five.calls[0]!);
    expect(prompt).toContain("The rat lived.");
    expect(prompt).not.toContain("The rat bites your boot.");
    expect(prompt).toContain("A quiet morning in town.");
    expect(five.step.session.history.map((l) => l.content)).toContain("The rat bites your boot.");
  });

  it("a memory call that fails marks the run failed, keeps its lines in the prompt, and the turn still ends", async () => {
    const one = play(null, "I go down.", ['Down.\n[place: set "cellar"]'], 1_000);
    const two = play(one.step.session, "I fight the rat.", ["The rat bites your boot."], 2_000);
    const seen: Array<[string | null, boolean]> = [];
    const left = await runWorldTurn({
      card, session: two.step.session, text: "I leave.", now: 3_000,
      llm: async (call) => {
        seen.push([call.voice, !!call.behind]);
        if (call.behind && text(call).includes("ARCHIVED MEMORY")) throw new Error("provider down");
        return call.behind ? "A note." : 'Out.\n[place: set "town"]';
      },
    });
    expect(seen[1]).toEqual(["cellar", true]);
    expect(left.events.some((e) => e.type === "archived")).toBe(false);
    expect(left.session.runs?.closed).toMatchObject([{ bookId: "cellar", summaryStatus: "failed" }]);
    const next = play(left.session, "And now?", ["Quiet."], 4_000);
    expect(text(next.calls[0]!)).toContain("The rat bites your boot.");
  });
});
