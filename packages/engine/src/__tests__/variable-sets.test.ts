import { describe, it, expect } from "vitest";
import type { GameState, ModuleStation, WorldDefinition, Worldbook } from "../types/index.js";
import { expandVariableRefs, setOfVariable, variablesOfSet } from "../state/variable-sets.js";
import { variableSchema, worldDefinitionSchema } from "../world/schema.js";
import { buildAiCallPrompt } from "../room/ai-call.js";
import { aiRoundTripDiff, stationsToAis } from "../world/ais.js";
import { migrateWorldDefinition } from "../migration/migrate-v1-to-v2.js";

const num = (id: string, name: string, more: Record<string, unknown> = {}) => ({ id, name, type: "number" as const, defaultValue: 0, ...more });
const judge = (variables: string[]): Worldbook => ({
  id: "judge", name: "Judge", order: 0, host: "card", activation: { mode: "always" },
  station: { kind: "worker", trigger: { on: "ui" }, task: "Rule on the bet.", sees: { variables } } as ModuleStation,
});
const card = (over: Partial<WorldDefinition> = {}): WorldDefinition => ({
  id: "tavern", version: "21.0.0", name: "Mushroom Tavern", description: "", author: "", entries: [], rules: [], components: [], audioTracks: [], settings: {},
  variableSets: [{ id: "tavern-stats", name: "Tavern stats" }, { id: "cellar-gear", name: "Cellar gear", note: "what you carry down" }],
  variables: [
    num("affection", "Affection", { setId: "tavern-stats" }),
    num("torches", "Torches", { setId: "cellar-gear" }),
    num("coins", "Coins", { setId: "tavern-stats" }),
    num("day", "Day"),
    num("ghost", "Ghost", { setId: "nowhere" }),
  ],
  ...over,
} as unknown as WorldDefinition);
const state = { variables: { affection: 12, coins: 20, torches: 3, day: 2 }, turnCount: 1, metadata: {} } as unknown as GameState;
const valuesShown = (world: WorldDefinition, variables: string[]) => {
  const book = judge(variables);
  const system = String(buildAiCallPrompt({ world: { ...world, worldbooks: [book] }, state, book, station: book.station!, input: "", history: [], thread: [] })[0]!.content);
  return /Current values:\n([\s\S]*?)(?:\n\n|$)/.exec(system)?.[1]?.split("\n") ?? [];
};

describe("variables in named sets", () => {
  it("a set is the variables that name it, in the card's order", () => {
    expect(variablesOfSet(card(), "tavern-stats").map((v) => v.id)).toEqual(["affection", "coins"]);
    expect(variablesOfSet(card(), "cellar-gear").map((v) => v.id)).toEqual(["torches"]);
  });

  it("a variable with no set, or one naming a set the card does not have, is in no set", () => {
    expect(setOfVariable(card(), "affection")).toEqual({ id: "tavern-stats", name: "Tavern stats" });
    expect(setOfVariable(card(), "day")).toBeUndefined();
    expect(setOfVariable(card(), "ghost")).toBeUndefined();
    expect(variablesOfSet(card(), "nowhere")).toEqual([]);
    expect(setOfVariable(card(), "not-a-variable")).toBeUndefined();
  });

  it("a set's name stands for its variables, in place; a variable is listed once, where it first appears", () => {
    expect(expandVariableRefs(card(), ["day", "tavern-stats", "torches"])).toEqual(["day", "affection", "coins", "torches"]);
    expect(expandVariableRefs(card(), ["coins", "tavern-stats", "coins"])).toEqual(["coins", "affection"]);
    expect(expandVariableRefs(card(), ["tavern-stats", "cellar-gear"])).toEqual(["affection", "coins", "torches"]);
  });

  it("a variable's id wins over a set of the same spelling, and a name that is neither is left for the reader to skip", () => {
    const clash = card({ variableSets: [{ id: "coins", name: "Coins and such" }], variables: [num("coins", "Coins"), num("gems", "Gems", { setId: "coins" })] as never });
    expect(expandVariableRefs(clash, ["coins"])).toEqual(["coins"]);
    expect(expandVariableRefs(card(), ["nope", "day"])).toEqual(["nope", "day"]);
    expect(expandVariableRefs(card(), undefined)).toEqual([]);
    expect(expandVariableRefs(card(), [])).toEqual([]);
  });

  it("dropping a set drops no variable: its variables are ungrouped", () => {
    const dropped = card({ variableSets: [{ id: "cellar-gear", name: "Cellar gear" }] });
    expect(dropped.variables.map((v) => v.id)).toEqual(["affection", "torches", "coins", "day", "ghost"]);
    expect(setOfVariable(dropped, "affection")).toBeUndefined();
    expect(expandVariableRefs(dropped, ["tavern-stats"])).toEqual(["tavern-stats"]);
  });
});

describe("a called AI shown a set", () => {
  it("is shown every variable in it, as if each had been listed", () => {
    expect(valuesShown(card(), ["tavern-stats"])).toEqual(["Affection: 12", "Coins: 20"]);
    expect(valuesShown(card(), ["tavern-stats"])).toEqual(valuesShown(card(), ["affection", "coins"]));
    expect(valuesShown(card(), ["day", "cellar-gear", "tavern-stats"])).toEqual(["Day: 2", "Torches: 3", "Affection: 12", "Coins: 20"]);
  });

  it("a card with no sets reads its list exactly as before", () => {
    const plain = card({ variableSets: undefined, variables: [num("affection", "Affection"), num("coins", "Coins"), num("day", "Day")] as never });
    expect(valuesShown(plain, ["coins", "missing", "affection"])).toEqual(["Coins: 20", "Affection: 12"]);
    // a name that would have been a set is, without the set, an unknown id and shown as nothing
    expect(valuesShown(plain, ["tavern-stats"])).toEqual([]);
  });
});

describe("the card format keeps sets", () => {
  it("the schema keeps setId and variableSets, and a card without them gains neither", () => {
    expect(variableSchema.parse(num("coins", "Coins", { setId: "tavern-stats" })).setId).toBe("tavern-stats");
    expect("setId" in variableSchema.parse(num("coins", "Coins"))).toBe(false);
    const parsed = worldDefinitionSchema.parse(card());
    expect(parsed.variableSets).toEqual([{ id: "tavern-stats", name: "Tavern stats" }, { id: "cellar-gear", name: "Cellar gear", note: "what you carry down" }]);
    expect(parsed.variables.find((v) => v.id === "affection")!.setId).toBe("tavern-stats");
    const { variableSets: _sets, ...without } = card();
    expect("variableSets" in worldDefinitionSchema.parse(without)).toBe(false);
  });

  it("two sets may not share an id", () => {
    const twice = worldDefinitionSchema.safeParse(card({ variableSets: [{ id: "a", name: "A" }, { id: "a", name: "Again" }] }));
    expect(twice.success).toBe(false);
  });

  it("loading a card keeps its sets and each variable's set", () => {
    const loaded = migrateWorldDefinition(JSON.parse(JSON.stringify(card())) as never) as WorldDefinition;
    expect(loaded.variableSets).toEqual(card().variableSets);
    expect(loaded.variables.map((v) => v.setId)).toEqual(["tavern-stats", "cellar-gear", "tavern-stats", undefined, "nowhere"]);
  });

  it("the first-class AI shape carries a set's id in knows.values and comes back the same", () => {
    const world = card({ worldbooks: [judge(["tavern-stats", "day"])] });
    expect(stationsToAis(world).ais.find((ai) => ai.id === "judge")!.knows.values).toEqual(["tavern-stats", "day"]);
    expect(aiRoundTripDiff(world)).toEqual([]);
  });
});
