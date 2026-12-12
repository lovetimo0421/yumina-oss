import { describe, expect, it } from "vitest";
import type { GameEvent, Reaction } from "../events/types.js";
import { ReactionEvaluator } from "../reactions/reaction-evaluator.js";
import { runReactionChain, type ReactionPlayers } from "../reactions/reaction-runner.js";
import { GameStateManager } from "../state/game-state-manager.js";
import { PLAYERS_KEY, SEAT_RULES_KEY, playerLines, readPlayerSheets } from "../state/player-sheets.js";
import type { GameState } from "../types/index.js";
import { createMockVariable, createMockWorld } from "./test-utils.js";

const hp = createMockVariable({ id: "hp", name: "HP", type: "number", defaultValue: 30, min: 0, max: 100, perPlayer: true });
const alive = createMockVariable({ id: "alive", name: "Alive", type: "boolean", defaultValue: true, perPlayer: true });
const gold = createMockVariable({ id: "gold", name: "Gold", type: "number", defaultValue: 0, perPlayer: true });
const deaths = createMockVariable({ id: "deaths", name: "Deaths", type: "number", defaultValue: 0 });
const day = createMockVariable({ id: "day", name: "Day", type: "number", defaultValue: 1 });
const presses = createMockVariable({ id: "presses", name: "Presses", type: "number", defaultValue: 0 });

const base = { conditionLogic: "all" as const, priority: 0, enabled: true };
const reactions: Reaction[] = [
  { ...base, id: "fall", name: "Falls", when: { eventType: "turn:complete" },
    conditions: [{ variableId: "hp", operator: "lte", value: 0 }, { variableId: "alive", operator: "eq", value: true }],
    then: [{ type: "set", path: "alive", value: false }, { type: "set", path: "deaths", value: 1, operation: "add" },
      { type: "emit", event: { type: "ui:notification", message: "倒下了", style: "warning" } }] },
  { ...base, id: "dawn", name: "Next day", when: { eventType: "turn:complete" }, conditions: [],
    then: [{ type: "set", path: "day", value: 1, operation: "add" }] },
  { ...base, id: "drink", name: "Drinks", when: { eventType: "message:user", match: { content: { operator: "contains", value: "喝药" } } },
    conditions: [], then: [{ type: "set", path: "hp", value: 10, operation: "add" }] },
  { ...base, id: "starter", name: "Starting gold", when: { eventType: "turn:complete" }, conditions: [], maxFireCount: 1,
    then: [{ type: "set", path: "gold", value: 50, operation: "add" }] },
  { ...base, id: "potion", name: "Potion button", when: { eventType: "action:fired", match: { actionId: { operator: "eq", value: "potion" } } },
    conditions: [], then: [{ type: "set", path: "hp", value: 5, operation: "add" }] },
  { ...base, id: "count", name: "Counts presses", when: { eventType: "action:fired", match: { actionId: { operator: "eq", value: "potion" } } },
    conditions: [], then: [{ type: "set", path: "presses", value: 1, operation: "add" }] },
];
const world = createMockWorld({ variables: [hp, alive, gold, deaths, day, presses], reactions });

const room = (): GameState => ({
  worldId: world.id, turnCount: 3, metadata: {},
  variables: {
    hp: 24, alive: true, gold: 0, deaths: 0, day: 1, presses: 0,
    [PLAYERS_KEY]: { host: { name: "小满" }, seats: {
      u_b: { name: "阿洛", role: "法师", v: { hp: 0 } },
      u_c: { name: "北岛", v: { hp: 30 } },
    } },
  },
} as unknown as GameState);

const round = "[Players: 小满, 法师 (阿洛), 北岛]\n[小满]: 我喝药\n[法师 (阿洛)]: 我攻击\n[北岛]: 我也喝药\n然后躲起来";
const turnEvents = (): GameEvent[] => [
  { type: "message:user", content: round },
  { type: "turn:complete", turnCount: 3 },
];
const run = (m: GameStateManager, events: GameEvent[], players?: ReactionPlayers) =>
  runReactionChain(new ReactionEvaluator(), m, events, world.reactions ?? [], [], players ? { players } : undefined);
const seat = (m: GameStateManager, id: string) => readPlayerSheets(m.getSnapshot().variables).seats[id]!.v;

describe("behaviours for each player (每个玩家各一份)", () => {
  it("a reply runs a player's behaviours for everyone on their own values, the rest once", () => {
    const m = new GameStateManager(world, room());
    const out = run(m, turnEvents());
    const v = m.getSnapshot().variables;
    expect(v.day).toBe(2); // shared: once
    expect(v.hp).toBe(34); // 小满 said 喝药
    expect(seat(m, "u_c").hp).toBe(40); // 北岛 said 喝药 (a line running on counts)
    expect(seat(m, "u_b")).toMatchObject({ hp: 0, alive: false }); // 阿洛 fell; did not drink
    expect(v.alive).toBe(true);
    expect(v.deaths).toBe(1); // a shared count each player's behaviour adds to
    expect(out.notifications.map((n) => n.message)).toContain("法师 (阿洛): 倒下了");
    expect(out.changes.some((c) => c.variableId === PLAYERS_KEY)).toBe(true);
  });

  it("each player has their own fire counts", () => {
    const m = new GameStateManager(world, room());
    run(m, turnEvents());
    expect([m.getSnapshot().variables.gold, seat(m, "u_b").gold, seat(m, "u_c").gold]).toEqual([50, 50, 50]);
    expect(seat(m, "u_b")[SEAT_RULES_KEY]).toMatchObject({ fireCounts: { starter: 1 } });
    run(m, [{ type: "turn:complete", turnCount: 4 }]);
    expect([m.getSnapshot().variables.gold, seat(m, "u_b").gold, seat(m, "u_c").gold]).toEqual([50, 50, 50]);
  });

  it("a friend's AI-made change reaches their own behaviours, not the host's", () => {
    const state = room();
    (state.variables[PLAYERS_KEY] as { seats: Record<string, { v: Record<string, unknown> }> }).seats.u_b!.v.hp = 5;
    const m = new GameStateManager(world, state);
    const changes = m.applyEffects([{ variableId: "hp@阿洛", operation: "subtract", value: 9 }]);
    const fallOnChange: Reaction = { ...base, id: "hurt", name: "Hurt", when: { eventType: "state:changed", match: { variableId: { operator: "eq", value: "hp" } } },
      conditions: [], then: [{ type: "emit", event: { type: "ui:notification", message: "受伤", style: "info" } }] };
    const out = runReactionChain(new ReactionEvaluator(), m, changes.map((c) => ({ type: "state:changed", ...c })), [fallOnChange], []);
    expect(out.notifications.map((n) => n.message)).toEqual(["法师 (阿洛): 受伤"]);
  });

  it("a friend's press changes only their own values; shared behaviours still run once", () => {
    const m = new GameStateManager(world, room());
    const out = run(m, [{ type: "action:fired", actionId: "potion" }], { userId: "u_c", name: "北岛" });
    expect(m.getSnapshot().variables).toMatchObject({ hp: 24, presses: 1 });
    expect(seat(m, "u_c").hp).toBe(35);
    expect(seat(m, "u_b").hp).toBe(0);
    expect(out.notifications).toEqual([]);
  });

  it("a friend without a seat yet gets one on their first press", () => {
    const m = new GameStateManager(world, room());
    run(m, [{ type: "action:fired", actionId: "potion" }], { userId: "u_new", name: "新人" });
    expect(readPlayerSheets(m.getSnapshot().variables).seats.u_new).toMatchObject({ name: "新人", v: { hp: 35 } });
  });

  it("the host's press changes only the host's values", () => {
    const m = new GameStateManager(world, room());
    run(m, [{ type: "action:fired", actionId: "potion" }], "host");
    expect(m.getSnapshot().variables).toMatchObject({ hp: 29, presses: 1 });
    expect([seat(m, "u_b").hp, seat(m, "u_c").hp]).toEqual([0, 30]);
  });

  it("playing alone is unchanged: one run, the whole message", () => {
    const state = room();
    delete state.variables[PLAYERS_KEY];
    const m = new GameStateManager(world, state);
    run(m, [{ type: "message:user", content: "我喝药" }, { type: "turn:complete", turnCount: 3 }]);
    expect(m.getSnapshot().variables).toMatchObject({ hp: 34, gold: 50, day: 2 });
    expect(m.getSnapshot().variables[PLAYERS_KEY]).toBeUndefined();
  });

  it("a formula of a player's value is theirs too", () => {
    const weak = createMockVariable({ id: "weak", name: "Weak", type: "boolean", defaultValue: false, formula: "hp < 10" });
    const flag = createMockVariable({ id: "warned", name: "Warned", type: "number", defaultValue: 0 });
    const warn: Reaction = { ...base, id: "warn", name: "Warn", when: { eventType: "turn:complete" },
      conditions: [{ variableId: "weak", operator: "eq", value: true }],
      then: [{ type: "set", path: "warned", value: 1, operation: "add" }] };
    const w = createMockWorld({ variables: [hp, weak, flag], reactions: [warn] });
    const m = new GameStateManager(w, { worldId: w.id, turnCount: 1, metadata: {},
      variables: { hp: 50, weak: false, warned: 0, [PLAYERS_KEY]: { host: { name: "A" }, seats: { u_b: { name: "B", v: { hp: 3 } }, u_c: { name: "C", v: { hp: 4 } } } } } } as unknown as GameState);
    runReactionChain(new ReactionEvaluator(), m, [{ type: "turn:complete", turnCount: 1 }], [warn], []);
    expect(m.getSnapshot().variables).toMatchObject({ warned: 2, weak: false, hp: 50 });
  });

  it("reads one player's lines of a round", () => {
    expect(playerLines(round, "北岛")).toBe("我也喝药\n然后躲起来");
    expect(playerLines(round, "法师 (阿洛)")).toBe("我攻击");
    expect(playerLines(round, "没人")).toBe("");
    expect(playerLines("我喝药", "北岛")).toBeNull();
  });
});
