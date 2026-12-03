import { describe, it, expect } from "vitest";
import { continueWorldTurn, openWorld, runWorldTurn, startWorldTurn, type WorldCall, type WorldSession } from "../game/world-turn.js";

/** A tavern: a narrator, and two AIs that live on the card (Mira, on her own model, and Gus). */
const card = {
  name: "The Stardrop Saloon",
  entries: [
    { content: "A tavern at the edge of the valley. The narrator describes what happens." },
    { role: "greeting", content: "Rain on the windows. Two people look up as you come in." },
    { content: "You are Mira, who runs the bar. Dry, kind underneath.", worldbookId: "mira" },
    { content: "You are Gus, the cook. Loud and warm.", worldbookId: "gus" },
  ],
  variables: [
    { id: "trust", name: "trust", type: "number", defaultValue: 0, min: 0, max: 10 },
    { id: "weather", name: "weather", type: "string", defaultValue: "rain", aiAccess: "read" },
  ],
  worldbooks: [
    { id: "mira", name: "Mira", activation: { mode: "always" }, host: "card", order: 0, station: { kind: "narrator", model: "big-model" } },
    { id: "gus", name: "Gus", activation: { mode: "always" }, host: "card", order: 1, station: { kind: "narrator" } },
  ],
};
const scene = { scene: { place: "the bar", doorLocked: false }, events: [{ name: "lock_door", when: "someone wants the tavern closed for the night" }] };
const text = (call: WorldCall) => call.messages.map((m) => m.content).join("\n");

describe("world turn: a whole card as the brain of a game", () => {
  it("opens with the card's greeting as the first line", () => {
    const { session, events } = openWorld({ card });
    expect(events).toEqual([{ type: "line", speaker: null, voice: null, text: "Rain on the windows. Two people look up as you come in." }]);
    expect(session.history).toHaveLength(1);
    expect(session.state.variables.trust).toBe(0);
  });

  it("every AI in the room answers in turn, each reading what the earlier ones said, and the game gets events to play", () => {
    const { session } = openWorld({ card });
    let step = startWorldTurn({ card, session, text: "Evening. Is the kitchen still open?", scene });
    // The narrator speaks first, and sees the scene and the event the game offers.
    expect(step.call).toMatchObject({ voice: null, speaker: null, model: null });
    expect(text(step.call!)).toContain("doorLocked");
    expect(text(step.call!)).toContain("[event: lock_door]");

    step = continueWorldTurn(step, "The fire pops. Mira sets down a glass.\n[trust: add 1]");
    expect(step.done).toBe(false);
    // Then Mira, on the model her card names, reading the narrator's line.
    expect(step.call).toMatchObject({ voice: "mira", speaker: "Mira", model: "big-model" });
    expect(text(step.call!)).toContain("You are Mira");
    expect(text(step.call!)).toContain("The fire pops.");
    expect(text(step.call!)).not.toContain("You are Gus, the cook");

    step = continueWorldTurn(step, "Mira: Kitchen's Gus's business. Ask him.\n[trust: add 2]");
    expect(step.call).toMatchObject({ voice: "gus", speaker: "Gus" });
    expect(text(step.call!)).toContain("Ask him.");

    step = continueWorldTurn(step, "Open for you! Then we close up.\n[event: lock_door]\n[event: burn_it_down]");
    expect(step.done).toBe(true);
    expect(step.call).toBeNull();
    expect(step.events).toEqual([
      { type: "line", speaker: null, voice: null, text: "The fire pops. Mira sets down a glass." },
      { type: "state", changes: [expect.objectContaining({ variableId: "trust", newValue: 1 })] },
      { type: "line", speaker: "Mira", voice: "mira", text: "Kitchen's Gus's business. Ask him." },
      { type: "state", changes: [expect.objectContaining({ variableId: "trust", newValue: 3 })] },
      { type: "line", speaker: "Gus", voice: "gus", text: "Open for you! Then we close up." },
      { type: "event", name: "lock_door" },          // offered by the game: fired
    ]);                                              // burn_it_down was never offered: dropped
    expect(step.session.state.variables.trust).toBe(3);
    expect(step.session.history.map((l) => l.voice ?? (l.role === "user" ? "player" : "narrator")))
      .toEqual(["narrator", "player", "narrator", "mira", "gus"]);
  });

  it("is plain JSON between calls, and the saved session carries the next turn", () => {
    let step = JSON.parse(JSON.stringify(startWorldTurn({ card, text: "Hello" })));
    step = JSON.parse(JSON.stringify(continueWorldTurn(step, "Heads turn.")));
    step = JSON.parse(JSON.stringify(continueWorldTurn(step, "Evening.")));
    step = continueWorldTurn(step, "Welcome, welcome!");
    expect(step.done).toBe(true);
    const saved = JSON.parse(JSON.stringify(step.session)) as WorldSession;
    const next = startWorldTurn({ card, session: saved, text: "What's good tonight?" });
    expect(text(next.call!)).toContain("Mira: Evening.");
    expect(text(next.call!)).toContain("Gus: Welcome, welcome!");
  });

  it("a card with no AIs of its own is one voice and one call", () => {
    const solo = { name: "Old Huang", entries: [{ content: "You are Old Huang." }] };
    const step = continueWorldTurn(startWorldTurn({ card: solo, text: "Hello" }), "Hm.");
    expect(step.done).toBe(true);
    expect(step.events).toEqual([{ type: "line", speaker: null, voice: null, text: "Hm." }]);
  });

  it("the game's own values reach every voice, and no voice may write what the card keeps read-only", () => {
    let step = startWorldTurn({ card, text: "Hello", variables: { weather: "snow" } });
    expect(step.session.state.variables.weather).toBe("snow");
    step = continueWorldTurn(step, "Snow at the door.\n[weather: set sun]");
    step = continueWorldTurn(step, "Cold out.\n[weather: set sun]");
    step = continueWorldTurn(step, "Soup's on.");
    expect(step.session.state.variables.weather).toBe("snow");
    expect(step.events.filter((e) => e.type === "state")).toEqual([]);
  });

  it("runWorldTurn makes each call, tells the host which AI and model it is for, and skips a later voice that fails", async () => {
    const seen: Array<[string | null, string | null]> = [];
    const { events, session } = await runWorldTurn({
      card, text: "Hello",
      llm: async (call) => {
        seen.push([call.voice, call.model]);
        if (call.voice === "mira") throw new Error("model down");
        return call.voice === "gus" ? "Welcome!" : "The door creaks.";
      },
    });
    expect(seen).toEqual([[null, null], ["mira", "big-model"], ["gus", null]]);
    expect(events.filter((e) => e.type === "line").map((e) => (e as { text: string }).text)).toEqual(["The door creaks.", "Welcome!"]);
    expect(session.history).toHaveLength(3);
  });
});
