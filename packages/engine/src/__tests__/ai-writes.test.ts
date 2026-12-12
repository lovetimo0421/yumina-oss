import { describe, it, expect } from "vitest";
import type { Effect, GameState, ModuleStation, WorldDefinition, Worldbook } from "../types/index.js";
import { filterAiEffects, mayChange, writesOf } from "../state/variable-activation.js";
import { routeFields } from "../room/ai-call.js";
import { moduleStationSchema, worldAiSchema } from "../world/schema.js";
import { aiRoundTripDiff, aisToStations, stationsToAis } from "../world/ais.js";
import { finishTurn } from "../runtime/run-turn.js";
import { mergeWorldDefinition } from "../world/merge.js";
import { applyWorldChanges, diffWorld } from "../world/changes.js";

const num = (id: string, name: string, more: Record<string, unknown> = {}) => ({ id, name, type: "number" as const, defaultValue: 0, ...more });
const ai = (id: string, station: Partial<ModuleStation>, more: Partial<Worldbook> = {}): Worldbook => ({
  id, name: id, order: 0, host: "card", activation: { mode: "always" }, station: { kind: "worker", trigger: { on: "ui" }, ...station } as ModuleStation, ...more,
});
const card = (books: Worldbook[]): WorldDefinition => ({
  id: "tavern", version: "21.0.0", name: "Mushroom Tavern", description: "", author: "", entries: [], rules: [], components: [], audioTracks: [], settings: {},
  variableSets: [{ id: "purse", name: "Purse" }],
  variables: [
    num("coins", "Coins", { setId: "purse" }),
    num("debts", "Debts", { setId: "purse" }),
    num("affection", "Affection"),
    num("sealed", "Sealed", { aiAccess: "read" }),
    { id: "bag", name: "Bag", type: "json", defaultValue: { items: [] } },
  ],
  worldbooks: books,
} as unknown as WorldDefinition);
const state = { variables: { coins: 20, debts: 0, affection: 5, sealed: 1, bag: { items: [] } }, turnCount: 1, metadata: {} } as unknown as GameState;
const set = (variableId: string, value: number): Effect => ({ variableId, operation: "set", value });
const shopkeeper = ai("shopkeeper", { writes: { variables: ["coins"] } });
const banker = ai("banker", { writes: { variables: ["purse"] } });
const mute = ai("mute", { writes: { variables: [] } });
const free = ai("free", {});

describe("an AI names what it may change", () => {
  it("names nothing: not narrowed, the same as before the field existed", () => {
    const world = card([free]);
    expect(writesOf(world, "free")).toBeNull();
    expect(writesOf(world, null)).toBeNull();
    expect(writesOf(world, "nobody")).toBeNull();
    // `writes` with no `variables` says nothing either
    expect(writesOf(card([ai("half", { writes: {} })]), "half")).toBeNull();
    const effects = [set("coins", 1), set("affection", 9), set("sealed", 2)];
    expect(filterAiEffects(world, state, effects, { by: "free" })).toEqual(filterAiEffects(world, state, effects));
    expect(filterAiEffects(world, state, effects, { by: null })).toEqual(filterAiEffects(world, state, effects));
  });

  it("names variables: only those are its to change", () => {
    const world = card([shopkeeper]);
    expect([...writesOf(world, "shopkeeper")!]).toEqual(["coins"]);
    const out = filterAiEffects(world, state, [set("coins", 15), set("affection", 9)], { by: "shopkeeper" });
    expect(out.kept.map((e) => e.variableId)).toEqual(["coins"]);
    expect(out.dropped.map((e) => e.variableId)).toEqual(["affection"]);
  });

  it("a set's id stands for every variable in it", () => {
    const world = card([banker]);
    expect([...writesOf(world, "banker")!]).toEqual(["coins", "debts"]);
    const out = filterAiEffects(world, state, [set("coins", 1), set("debts", 3), set("affection", 9)], { by: "banker" });
    expect(out.kept.map((e) => e.variableId)).toEqual(["coins", "debts"]);
  });

  it("an empty list: it may change none", () => {
    const world = card([mute]);
    expect(writesOf(world, "mute")!.size).toBe(0);
    expect(filterAiEffects(world, state, [set("coins", 1)], { by: "mute" }).kept).toEqual([]);
  });

  it("the list narrows and never widens: a read-only variable named in it is still not written", () => {
    const world = card([ai("clerk", { writes: { variables: ["sealed", "coins"] } })]);
    const out = filterAiEffects(world, state, [set("sealed", 9), set("coins", 2)], { by: "clerk" });
    expect(out.kept.map((e) => e.variableId)).toEqual(["coins"]);
    expect(out.dropped.map((e) => e.variableId)).toEqual(["sealed"]);
  });

  it("a path counts as its root, and a name that is no variable is left to the unknown-id guard", () => {
    const world = card([ai("porter", { writes: { variables: ["bag"] } })]);
    const named = writesOf(world, "porter");
    expect(mayChange(world, named, "bag.items[0]")).toBe(true);
    expect(mayChange(world, named, "coins")).toBe(false);
    expect(mayChange(world, named, "no-such-thing")).toBe(true);
    expect(mayChange(world, null, "coins")).toBe(true);
    const out = filterAiEffects(world, state, [set("bag.items[0]", 1), set("no-such-thing", 1)], { by: "porter" });
    expect(out.dropped).toEqual([]);
  });

  it("the card's own story AI is never narrowed by another AI's list", () => {
    const world = card([shopkeeper]);
    expect(filterAiEffects(world, state, [set("affection", 9)]).kept.map((e) => e.variableId)).toEqual(["affection"]);
  });
});

describe("a called AI's answer fields", () => {
  const fields = [
    { name: "line", type: "text" as const, to: { kind: "say" as const } },
    { name: "price", type: "number" as const, to: { kind: "variable" as const, variableId: "coins", op: "add" as const } },
    { name: "mood", type: "number" as const, to: { kind: "variable" as const, variableId: "affection" } },
  ];
  const values = { line: "Forty.", price: -40, mood: 7 };

  it("with no rule, every routed field is written, and nothing is skipped", () => {
    const out = routeFields(fields, values);
    expect(out.effects.map((e) => e.variableId)).toEqual(["coins", "affection"]);
    expect(out.skipped).toEqual([]);
    expect(out.say).toBe("Forty.");
  });

  it("a field aimed outside what it may change is not written, and is listed", () => {
    const world = card([shopkeeper]);
    const named = writesOf(world, "shopkeeper");
    const out = routeFields(fields, values, (id) => mayChange(world, named, id));
    expect(out.effects).toEqual([{ variableId: "coins", operation: "add", value: -40 }]);
    expect(out.skipped).toEqual(["affection"]);
    expect(out.say).toBe("Forty.");
  });

  it("an AI that names nothing writes as before", () => {
    const world = card([free]);
    const named = writesOf(world, "free");
    expect(routeFields(fields, values, (id) => mayChange(world, named, id))).toEqual(routeFields(fields, values));
  });
});

describe("a turn finished for a declared AI", () => {
  const raw = "The Rat King counts.\n[coins: set 3]\n[affection: set 9]";
  it("writes only what that AI named; the card's own AI writes as before", () => {
    const world = card([ai("rat-king", { kind: "narrator", trigger: undefined, writes: { variables: ["coins"] } })]);
    const own = finishTurn({ world, state, userText: "hello", rawText: raw });
    expect(own.effects.map((e) => e.variableId).sort()).toEqual(["affection", "coins"]);
    const theirs = finishTurn({ world, state, userText: "hello", rawText: raw, by: "rat-king" });
    expect(theirs.effects.map((e) => e.variableId)).toEqual(["coins"]);
    expect(theirs.state.variables.affection).toBe(5);
    expect(theirs.state.variables.coins).toBe(3);
  });
});

describe("the stored shapes", () => {
  it("a station accepts writes.variables, and refuses an empty name", () => {
    expect(moduleStationSchema.safeParse({ kind: "worker", writes: { variables: ["coins", "purse"] } }).success).toBe(true);
    expect(moduleStationSchema.safeParse({ kind: "worker", writes: { variables: [] } }).success).toBe(true);
    expect(moduleStationSchema.safeParse({ kind: "worker", writes: {} }).success).toBe(true);
    expect(moduleStationSchema.safeParse({ kind: "worker", writes: { variables: [""] } }).success).toBe(false);
  });

  it("the first-class AI shape carries it as changes.values, there and back", () => {
    const world = card([shopkeeper, mute, free]);
    const lifted = stationsToAis(world).ais;
    expect(lifted.find((a) => a.id === "shopkeeper")!.changes).toEqual({ values: ["coins"] });
    expect(lifted.find((a) => a.id === "mute")!.changes).toEqual({ values: [] });
    expect(lifted.find((a) => a.id === "free")!.changes).toBeUndefined();
    for (const one of lifted) expect(worldAiSchema.safeParse(one).success).toBe(true);
    const back = aisToStations(stationsToAis(world)).worldbooks!;
    expect(back.find((b) => b.id === "shopkeeper")!.station!.writes).toEqual({ variables: ["coins"] });
    expect(back.find((b) => b.id === "mute")!.station!.writes).toEqual({ variables: [] });
    expect(back.find((b) => b.id === "free")!.station!.writes).toBeUndefined();
    expect(aiRoundTripDiff(world)).toEqual([]);
  });
});

describe("named variable sets are rows, like variables", () => {
  const withSets = (sets: Array<{ id: string; name: string }>) => ({ ...card([]), variableSets: sets }) as WorldDefinition;
  it("two people adding different sets both keep theirs", () => {
    const base = withSets([{ id: "purse", name: "Purse" }]);
    const mine = withSets([{ id: "purse", name: "Purse" }, { id: "gear", name: "Gear" }]);
    const theirs = withSets([{ id: "purse", name: "Purse" }, { id: "mood", name: "Mood" }]);
    const out = mergeWorldDefinition(base, mine, theirs);
    expect(out.conflicts).toEqual([]);
    expect((out.merged.variableSets ?? []).map((set) => set.id).sort()).toEqual(["gear", "mood", "purse"]);
  });
  it("a renamed set is sent as one row and applies cleanly", () => {
    const base = withSets([{ id: "purse", name: "Purse" }, { id: "gear", name: "Gear" }]);
    const next = withSets([{ id: "purse", name: "Coin purse" }, { id: "gear", name: "Gear" }]);
    const edits = diffWorld(base, next);
    expect(JSON.stringify(edits)).toContain("purse");
    expect(JSON.stringify(edits)).not.toContain("Gear");
    expect(applyWorldChanges(base, edits).variableSets).toEqual(next.variableSets);
  });
});
