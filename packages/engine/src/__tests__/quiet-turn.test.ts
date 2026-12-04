import { describe, it, expect } from "vitest";
import { continueQuietTurn, runQuietTurn, startQuietTurn } from "../game/quiet-turn.js";
import { runWorldTurn, type WorldSession } from "../game/world-turn.js";

/** A mine whose walls speak up when the player has been still for 45 seconds. */
const card = {
  name: "The Deep Mine",
  entries: [
    { content: "A mine that eats what lingers. The narrator describes what happens." },
    { content: "You are the mine itself. Patient, hungry.", worldbookId: "walls" },
  ],
  variables: [{ id: "corrosion", name: "corrosion", type: "number", defaultValue: 0, min: 0, max: 100 }],
  worldbooks: [
    { id: "walls", name: "The Walls", activation: { mode: "always" }, host: "card", order: 0, station: {
      kind: "worker", trigger: { on: "quiet", seconds: 45 }, task: "While the player lingers, raise corrosion by 5 and describe it in one line.",
    } },
  ],
};
const scene = { scene: { place: "shaft 3" }, events: [{ name: "cave_in", when: "corrosion passes 10" }] };
const T0 = Date.parse("2026-12-04T10:00:00.000Z");

async function entered(): Promise<WorldSession> {
  const played = await runWorldTurn({ card, text: "I step into the shaft.", now: T0, llm: async () => "Dust hangs in the lamplight." });
  return played.session;
}

describe("quiet turn: the world speaks when nothing has happened", () => {
  it("asks nobody on a card with no quiet AI, and nobody before the silence is long enough", async () => {
    const plain = { name: "Plain", entries: [{ content: "A story." }] };
    const session = (await runWorldTurn({ card: plain, text: "Hi", now: T0, llm: async () => "Hello." })).session;
    expect(startQuietTurn({ card: plain, session, now: T0 + 600_000 })).toMatchObject({ done: true, call: null, reason: "none" });

    const early = startQuietTurn({ card, session: await entered(), now: T0 + 20_000 });
    expect(early).toMatchObject({ done: true, call: null, reason: "not-due", events: [] });
  });

  it("asks the AI that has waited long enough, and its answer is a line, a value change and a story event", async () => {
    const session = await entered();
    let step = startQuietTurn({ card, session, scene, now: T0 + 50_000 });
    expect(step).toMatchObject({ done: false, reason: null, speaker: { id: "walls", name: "The Walls" } });
    const prompt = step.call!.messages.map((m) => m.content).join("\n");
    expect(prompt).toContain("You are the mine itself.");
    expect(prompt).toContain("raise corrosion by 5");
    expect(prompt).toMatch(/nothing has happened for 50 seconds/);
    expect(prompt).toContain("Dust hangs in the lamplight.");
    expect(prompt).toContain("[event: cave_in]");

    step = continueQuietTurn(JSON.parse(JSON.stringify(step)), "The timbers tick as they soften.\n[corrosion: add 5]\n[event: cave_in]");
    expect(step.done).toBe(true);
    expect(step.spoke).toBe(true);
    expect(step.events).toEqual([
      { type: "line", speaker: "The Walls", voice: "walls", text: "The timbers tick as they soften." },
      { type: "state", changes: [expect.objectContaining({ variableId: "corrosion", newValue: 5 })] },
      { type: "event", name: "cave_in" },
    ]);
    expect(step.session.state.variables.corrosion).toBe(5);
    expect(step.session.history).toHaveLength(3);
    expect(step.session.history[2]).toMatchObject({ role: "assistant", voice: "walls", content: "The timbers tick as they soften." });

    // It just spoke: its own line resets the clock, so ten seconds later nobody is asked.
    expect(startQuietTurn({ card, session: step.session, scene, now: T0 + 60_000 })).toMatchObject({ done: true, reason: "not-due" });
    // A minute on it is asked again; the same story event within two minutes is not delivered twice.
    const again = continueQuietTurn(startQuietTurn({ card, session: step.session, scene, now: T0 + 110_000 }), "Softer still.\n[corrosion: add 5]\n[event: cave_in]");
    expect(again.events.map((e) => e.type)).toEqual(["line", "state"]);
    expect(again.session.state.variables.corrosion).toBe(10);
  });

  it("values without words is an answer; [silent] is not, and either way the AI waits a full interval before being asked again", async () => {
    const session = await entered();
    const moved = continueQuietTurn(startQuietTurn({ card, session, now: T0 + 50_000 }), "[corrosion: add 5]");
    expect(moved).toMatchObject({ spoke: false, events: [{ type: "state" }] });
    expect(moved.session.history).toHaveLength(2);

    const hushed = continueQuietTurn(startQuietTurn({ card, session, now: T0 + 50_000 }), "[silent]");
    expect(hushed).toMatchObject({ done: true, spoke: false, events: [] });
    expect(hushed.session.state.variables.corrosion).toBe(0);
    expect(startQuietTurn({ card, session: hushed.session, now: T0 + 70_000 })).toMatchObject({ done: true, reason: "not-due" });
    expect(startQuietTurn({ card, session: hushed.session, now: T0 + 96_000 }).done).toBe(false);
  });

  it("runQuietTurn makes the one call, and a call that fails is silence", async () => {
    const session = await entered();
    const calls: Array<string | null> = [];
    const spoke = await runQuietTurn({ card, session, now: T0 + 50_000, llm: async (call) => { calls.push(call.voice); return "The lamp gutters."; } });
    expect(calls).toEqual(["walls"]);
    expect(spoke.events).toEqual([{ type: "line", speaker: "The Walls", voice: "walls", text: "The lamp gutters." }]);

    const failed = await runQuietTurn({ card, session, now: T0 + 50_000, llm: async () => { throw new Error("provider down"); } });
    expect(failed).toMatchObject({ done: true, spoke: false, events: [] });
    const none = await runQuietTurn({ card, session, now: T0 + 5_000, llm: async () => { throw new Error("must not be called"); } });
    expect(none.reason).toBe("not-due");
  });
});
