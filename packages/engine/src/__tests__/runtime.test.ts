import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { startSession, applyVariables, buildTurnPrompt, finishTurn, runTurn } from "../runtime/index.js";
import type { Reaction } from "../events/types.js";
import type { WorldDefinition } from "../types/index.js";
import { createMockWorld, createMockVariable, createMockEntry, createMockSettings } from "./test-utils.js";

/** A small NPC card: affection + choices variables, a persona entry, a greeting, one behavior. */
function npcWorld(): WorldDefinition {
  const tierOnAffection: Reaction = {
    id: "tier", name: "tier", when: { eventType: "state:changed", match: { variableId: { operator: "eq", value: "affection" } } },
    conditions: [{ variableId: "affection", operator: "gte", value: 5 }], conditionLogic: "all",
    then: [{ type: "set", path: "tier", value: "friendly", operation: "set" }],
    priority: 0, enabled: true,
  };
  return createMockWorld({
    variables: [
      createMockVariable({ id: "affection", name: "affection", type: "number", defaultValue: 0 }),
      createMockVariable({ id: "tier", name: "tier", type: "string", defaultValue: "stranger", aiAccess: "read" }),
      createMockVariable({ id: "choices", name: "choices", type: "json", defaultValue: [] }),
      createMockVariable({ id: "secret", name: "secret", type: "number", defaultValue: 0, aiAccess: "read" }),
    ],
    entries: [
      createMockEntry({ id: "persona", name: "Neow", content: "You are Neow. Affection is {{affection}} ({{tier}}).", alwaysSend: true }),
      createMockEntry({
        id: "greet", name: "opening", role: "greeting", section: "system-presets", content: "...hello... again...",
        initialVariables: { affection: 2 },
      }),
      createMockEntry({ id: "lore-whale", name: "whale", content: "Neow is a whale.", keywords: ["whale"], alwaysSend: false }),
    ],
    reactions: [tierOnAffection],
    settings: createMockSettings({ maxTokens: 300, temperature: 0.5 }),
  });
}

describe("runtime: startSession", () => {
  it("returns the greeting and a state seeded by the greeting's initialVariables", () => {
    const started = startSession({ world: npcWorld(), variables: { secret: 7 } });
    expect(started.greeting).toBe("...hello... again...");
    expect(started.greetings).toHaveLength(1);
    expect(started.state.variables.affection).toBe(2);
    expect(started.state.variables.secret).toBe(7);
    expect(started.state.activeGreetingId).toBe("greet");
  });
});

describe("runtime: applyVariables", () => {
  it("writes host-owned values by id or name, clamps, ignores unknown keys, leaves the input alone", () => {
    const world = npcWorld();
    const { state } = startSession({ world });
    const next = applyVariables(world, state, { affection: 3, tier: "close", nope: 1 });
    expect(next.variables.affection).toBe(3);
    expect(next.variables.tier).toBe("close");
    expect("nope" in next.variables).toBe(false);
    expect(state.variables.affection).toBe(2);
  });
});

describe("runtime: buildTurnPrompt / finishTurn", () => {
  it("interpolates state into the system prompt and keeps history order", () => {
    const world = npcWorld();
    const { state } = startSession({ world });
    const prompt = buildTurnPrompt({
      world, state,
      history: [{ role: "assistant", content: "...hello... again..." }],
      userText: "I came back for you, whale.",
      model: "test-model",
    });
    const system = prompt.messages.filter((m) => m.role === "system").map((m) => m.content).join("\n");
    expect(system).toContain("Affection is 2 (stranger)");
    expect(prompt.messages.at(-2)?.role).toBe("user"); // user line precedes the format block
    expect(prompt.messages.at(-2)?.content).toBe("I came back for you, whale.");
    expect(prompt.matchedEntryIds).toContain("lore-whale"); // keyword in the new user line triggers it
    expect(prompt.state.turnCount).toBe(1);
    expect(prompt.maxTokens).toBe(300);
    expect(prompt.temperature).toBe(0.5);
  });

  it("applies AI directives, drops non-writable ones, runs behaviors, strips thinking", () => {
    const world = npcWorld();
    const { state } = startSession({ world });
    const prompt = buildTurnPrompt({ world, state, history: [], userText: "hi", model: "test-model" });
    const result = finishTurn({
      world, state: prompt.state, userText: "hi",
      rawText: '<think>plan</think>...you... returned... [affection: add 4] [secret: set 99] [choices: set ["climb", "leave"]]',
    });
    expect(result.cleanText).toBe("...you... returned...");
    expect(result.state.variables.affection).toBe(6);
    expect(result.state.variables.choices).toEqual(["climb", "leave"]);
    expect(result.state.variables.secret).toBe(0); // read-only for the AI
    expect(result.droppedEffects.map((e) => e.variableId)).toEqual(["secret"]);
    expect(result.state.variables.tier).toBe("friendly"); // behavior fired on affection >= 5
    expect(result.firedReactionIds).toEqual(["tier"]);
  });

  it("applies and hides a json write the model sent without an op, as a real model did", () => {
    const world = npcWorld();
    world.variables.push(createMockVariable({ id: "action", name: "action", type: "json", defaultValue: { id: "none" } }));
    const { state } = startSession({ world });
    const result = finishTurn({
      world, state, userText: "something warm?",
      rawText: 'Here. A dark roast.\n\n[action: {"id":"give_item","params":{"item":"coffee"}}]\n[choices: set ["thanks", "too strong"]]',
    });
    expect(result.cleanText).toBe("Here. A dark roast.");
    expect(result.state.variables.action).toEqual({ id: "give_item", params: { item: "coffee" } });
    expect(result.state.variables.choices).toEqual(["thanks", "too strong"]);
  });

  it("runTurn glues the halves around the host's llm callback", async () => {
    const world = npcWorld();
    const { state } = startSession({ world });
    let seen: number | undefined;
    const result = await runTurn({
      world, state, history: [], userText: "hi", model: "test-model",
      llm: async (messages, params) => {
        seen = messages.length;
        expect(params.maxTokens).toBe(300);
        return "...go... [affection: add 1]";
      },
    });
    expect(seen).toBeGreaterThan(1);
    expect(result.cleanText).toBe("...go...");
    expect(result.state.variables.affection).toBe(3);
    expect(result.rawText).toContain("[affection: add 1]");
  });
});

describe("runtime: single-file bundle", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const bundlePath = path.resolve(here, "../../dist/yumina-runtime.js");

  it.skipIf(!existsSync(bundlePath))("exposes the same API on a bare global and needs no imports", () => {
    const ctx: Record<string, unknown> = {};
    createContext(ctx);
    runInContext(readFileSync(bundlePath, "utf8"), ctx);
    const Y = ctx.Yumina as typeof import("../runtime/bundle-entry.js");
    const world = npcWorld();
    const started = Y.startSession({ world });
    const prompt = Y.buildTurnPrompt({ world, state: started.state, history: [], userText: "hi" });
    const result = Y.finishTurn({ world, state: prompt.state, userText: "hi", rawText: "...yes... [affection: add 3]" });
    expect(result.state.variables.affection).toBe(5);
    expect(result.state.variables.tier).toBe("friendly");
    expect(typeof Y.RUNTIME_VERSION).toBe("string");
  });
});
