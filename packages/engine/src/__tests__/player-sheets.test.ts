import { describe, expect, it } from "vitest";
import { ResponseParser } from "../parser/response-parser.js";
import { PromptBuilder } from "../prompts/prompt-builder.js";
import { GameStateManager } from "../state/game-state-manager.js";
import { filterAiEffects } from "../state/variable-activation.js";
import {
  PLAYERS_KEY,
  findSeat,
  readPlayerSheets,
  routeGuestWrite,
  splitPlayerTarget,
  viewForPlayer,
  withSeatNames,
} from "../state/player-sheets.js";
import { createMockVariable, createMockWorld } from "./test-utils.js";

const hp = createMockVariable({ id: "hp", name: "HP", type: "number", defaultValue: 100, min: 0, max: 100, perPlayer: true });
const cls = createMockVariable({ id: "class", name: "Class", type: "string", defaultValue: "", perPlayer: true });
const gear = createMockVariable({ id: "gear", name: "Gear", type: "json", defaultValue: { sword: 1 }, perPlayer: true });
const day = createMockVariable({ id: "day", name: "Day", type: "number", defaultValue: 1 });
const world = createMockWorld({ variables: [hp, cls, gear, day] });

const seated = () => ({
  hp: 90, class: "Knight", gear: { sword: 1 }, day: 3,
  [PLAYERS_KEY]: { host: { name: "Ann" }, seats: { u_bob: { name: "Bob", role: "Mage", v: { hp: 40, class: "Mage" } } } },
});

describe("per-player variables (每个玩家各一份)", () => {
  it("a friend sees their own values, the default until set; the host sees the variables as they are", () => {
    const vars = seated();
    expect(viewForPlayer(world, vars, "u_bob")).toMatchObject({ hp: 40, class: "Mage", gear: { sword: 1 }, day: 3 });
    expect(viewForPlayer(world, vars, "u_new")).toMatchObject({ hp: 100, class: "", day: 3 });
    expect(viewForPlayer(world, vars, null)).toBe(vars);
  });

  it("a friend's writes land in their own seat; the host's value, other seats and the seat book stay theirs", () => {
    const patch = routeGuestWrite(world, seated(), { HP: "35", day: 4, [PLAYERS_KEY]: { seats: {} }, hp: "x" } as Record<string, unknown>, "u_bob", "Bob");
    expect(patch.day).toBe(4);
    expect(patch.hp).toBeUndefined();
    expect(readPlayerSheets(patch).seats.u_bob!.v.hp).toBe(35);
    expect(readPlayerSheets(patch).host?.name).toBe("Ann");
    const first = routeGuestWrite(world, seated(), { class: "Rogue", hp: 500 }, "u_cy", "Cy");
    expect(readPlayerSheets(first).seats.u_cy).toEqual({ name: "Cy", v: { class: "Rogue", hp: 100 } });
    expect(readPlayerSheets(first).seats.u_bob!.v.hp).toBe(40);
  });

  it("the AI changes one player's value with [id@Name: …]; plain writes and the host's name change the host's", () => {
    const parsed = new ResponseParser().parse(
      "Bob takes a hit.\n[hp@Bob: -15]\n[class@Mage (Bob): set \"Archmage\"]\n[gear.shield@Bob: set 2]\n[hp@Ann: -5]\n[day: +1]\n[hp@Nobody: -99]",
      undefined,
      { world },
    );
    expect(parsed.cleanText.trim()).toBe("Bob takes a hit.");
    const m = new GameStateManager(world, { worldId: world.id, variables: seated(), turnCount: 1, metadata: {} } as never);
    m.applyEffects(filterAiEffects(world, m.getSnapshot(), parsed.effects).kept);
    const out = m.getSnapshot().variables;
    expect(out.hp).toBe(85);
    expect(out.day).toBe(4);
    const bob = readPlayerSheets(out).seats.u_bob!;
    expect(bob.v).toEqual({ hp: 25, class: "Archmage", gear: { sword: 1, shield: 2 } });
  });

  it("the prompt shows every player's value and how to change one", () => {
    const state = { worldId: world.id, variables: seated(), turnCount: 1, metadata: {} } as never;
    const block = new PromptBuilder().buildFormatBlock(world, state, []);
    expect(block).toContain("hp (per player): Ann=90 | Mage (Bob)=40");
    expect(block).toContain("class (per player): Ann=Knight | Mage (Bob)=Mage");
    expect(block).toContain("day: 3");
    expect(block).toContain("then @ and that player's name");
    expect(block).toContain("hp@Mage (Bob) in place of hp. The id alone changes Ann's.");
    const alone = new PromptBuilder().buildFormatBlock(world, { worldId: world.id, variables: { hp: 90, class: "Knight", gear: {}, day: 3 }, turnCount: 1, metadata: {} } as never, []);
    expect(alone).toContain("hp: 90");
    expect(alone).not.toContain("per player");
  });

  it("seat names follow the room; finding a seat by name, role or both", () => {
    const named = withSeatNames(seated(), { name: "Ann" }, [{ userId: "u_bob", name: "Bobby", role: "Mage" }, { userId: "u_cy", name: "Cy" }]);
    expect(named?.seats.u_bob).toEqual({ name: "Bobby", role: "Mage", v: { hp: 40, class: "Mage" } });
    expect(named?.seats.u_cy).toEqual({ name: "Cy", v: {} });
    expect(withSeatNames({ ...seated(), [PLAYERS_KEY]: named }, { name: "Ann" }, [{ userId: "u_bob", name: "Bobby", role: "Mage" }, { userId: "u_cy", name: "Cy" }])).toBeNull();
    const sheets = readPlayerSheets(seated());
    expect(findSeat(sheets, " mage ")).toEqual({ kind: "seat", userId: "u_bob" });
    expect(findSeat(sheets, "Ann")).toEqual({ kind: "host" });
    expect(findSeat(sheets, "Zed")).toBeNull();
    expect(splitPlayerTarget("hp@Bob")).toEqual({ base: "hp", who: "Bob" });
    expect(splitPlayerTarget("hp")).toBeNull();
  });

  it("two players with one name: the room tells them apart, an ambiguous name changes nobody", () => {
    const named = withSeatNames(seated(), { name: "Ann" }, [{ userId: "u_bob", name: "Ann" }, { userId: "u_cy", name: "Ann" }]);
    expect([named?.host?.name, named?.seats.u_bob?.name, named?.seats.u_cy?.name]).toEqual(["Ann", "Ann 2", "Ann 3"]);
    const clash = readPlayerSheets({ [PLAYERS_KEY]: { host: { name: "Ann" }, seats: { u_bob: { name: "Ann", v: {} }, u_cy: { name: "Mage", v: {} }, u_dee: { name: "Dee", role: "Mage", v: {} } } } });
    expect(findSeat(clash, "Ann")).toBeNull();
    // "Mage" is Cy's whole name as the prompt lists it, and only Dee's role.
    expect(findSeat(clash, "Mage")).toEqual({ kind: "seat", userId: "u_cy" });
    expect(findSeat(clash, "Mage (Dee)")).toEqual({ kind: "seat", userId: "u_dee" });
  });

  it("a path behind @ resolves its root by id, as the AI write check does", () => {
    const locked = createMockVariable({ id: "secret", name: "Vault", type: "json", defaultValue: { gold: 1 }, perPlayer: true, aiAccess: "read" });
    const w = createMockWorld({ variables: [hp, locked] });
    const m = new GameStateManager(w, { worldId: w.id, variables: { hp: 90, secret: { gold: 1 }, [PLAYERS_KEY]: { host: { name: "Ann" }, seats: { u_bob: { name: "Bob", v: {} } } } }, turnCount: 0, metadata: {} } as never);
    const effects = [{ variableId: "Vault.gold@Bob", operation: "set" as const, value: 99 }];
    m.applyEffects(filterAiEffects(w, m.getSnapshot(), effects).kept);
    expect(readPlayerSheets(m.getSnapshot().variables).seats.u_bob?.v.secret).toBeUndefined();
  });

  it("the seat book survives normalisation and is not a variable the card declared", () => {
    const m = new GameStateManager(world, { worldId: world.id, variables: { ...seated(), stray: 1 }, turnCount: 0, metadata: {} } as never);
    expect(Object.keys(m.getSnapshot().variables)).toContain(PLAYERS_KEY);
    expect(Object.keys(m.getSnapshot().variables)).not.toContain("stray");
  });
});
