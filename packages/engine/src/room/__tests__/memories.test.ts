import { describe, it, expect } from "vitest";
import type { ModuleStation, WorldDefinition, Worldbook } from "../../types/index.js";
import { CONVERSATION_MEMORY, memoriesOf, notesMemoryId, threadMemoryId } from "../memories.js";
import { CARD_AI, ownMemoryPool } from "../../lorebook/station.js";
import { worldDefinitionSchema } from "../../world/schema.js";
import { aisToStations, stationsToAis } from "../../world/ais.js";
import { mergeWorldDefinition } from "../../world/merge.js";
import { applyWorldChanges, diffWorld } from "../../world/changes.js";

const book = (id: string, name: string, station?: Partial<ModuleStation>, more: Partial<Worldbook> = {}): Worldbook => ({
  id, name, order: 0, activation: { mode: "manual" }, ...(station ? { station: station as ModuleStation } : {}), ...more,
} as Worldbook);
const card = (worldbooks: Worldbook[], more: Partial<WorldDefinition> = {}): WorldDefinition => ({
  id: "tavern", version: "21.0.0", name: "Mushroom Tavern", description: "", author: "", entries: [], variables: [], rules: [], components: [], audioTracks: [], settings: {},
  worldbooks, ...more,
} as unknown as WorldDefinition);
const byId = (world: WorldDefinition, id: string) => memoriesOf(world).find((memory) => memory.id === id);

describe("what a card remembers, as one list", () => {
  it("a card with only its story AI has one memory: the conversation, which that AI reads and writes", () => {
    expect(memoriesOf(card([]))).toEqual([
      { id: CONVERSATION_MEMORY, kind: "conversation", name: "The conversation", where: "card", readers: [CARD_AI], writers: [CARD_AI] },
    ]);
    // a card that has never heard of scenarios reads the same
    expect(memoriesOf({})).toHaveLength(1);
  });

  it("a scenario whose own AI keeps its own memory has a pool of one, which the card's AI does not read", () => {
    const world = card([book("cellar", "The Cellar", { kind: "narrator", history: "own", onClose: "archive" })]);
    const pool = byId(world, ownMemoryPool("cellar"))!;
    expect(pool).toEqual({ id: "pool-cellar", kind: "pool", name: "The Cellar's memory", where: "cellar", readers: ["cellar"], writers: ["cellar"] });
    // and that AI is not in the conversation either
    expect(byId(world, CONVERSATION_MEMORY)).toMatchObject({ readers: [CARD_AI], writers: [CARD_AI] });
  });

  it("a scenario's AI that shares history reads and writes the conversation", () => {
    const world = card([book("market", "The Market", { kind: "narrator" })]);
    expect(memoriesOf(world)).toHaveLength(1);
    expect(byId(world, CONVERSATION_MEMORY)).toMatchObject({ readers: [CARD_AI, "market"], writers: [CARD_AI, "market"] });
  });

  it("two scenarios on one named pool share one memory that belongs to the card", () => {
    const world = card([
      book("east", "East Wing", { kind: "narrator", memoryPool: "manor" }),
      book("west", "West Wing", { kind: "narrator", memoryPool: "manor" }),
    ]);
    expect(byId(world, "manor")).toEqual({ id: "manor", kind: "pool", name: "manor", where: "card", readers: ["east", "west"], writers: ["east", "west"] });
  });

  it("an AI the card calls, keeping its own thread, has a thread only it reads and writes", () => {
    const world = card([book("fortune", "Fortune Mushroom", { kind: "worker", trigger: { on: "ui" }, sees: { ownThread: true, history: 6 } }, { host: "card" })]);
    expect(byId(world, threadMemoryId("fortune"))).toEqual({ id: "thread:fortune", kind: "thread", name: "Fortune Mushroom's thread", where: "card", readers: ["fortune"], writers: ["fortune"] });
    // the recent messages it is shown make it a reader of the conversation, not a writer
    expect(byId(world, CONVERSATION_MEMORY)).toMatchObject({ readers: [CARD_AI, "fortune"], writers: [CARD_AI] });
    // called, not behind the scenes: it writes no notes
    expect(byId(world, notesMemoryId("fortune"))).toBeUndefined();
  });

  it("a worker's notes are read by the AIs wired to them", () => {
    const world = card([
      book("cellar", "The Cellar", { kind: "narrator", history: "own", inputs: [{ kind: "worker", from: "keeper" }] }),
      book("keeper", "Bookkeeper", { kind: "worker", name: "The Bookkeeper", trigger: { on: "turns", every: 5 }, inputs: [{ kind: "transcript", from: "core", limit: 10 }] }, { host: "card" }),
    ]);
    expect(byId(world, notesMemoryId("keeper"))).toEqual({ id: "notes:keeper", kind: "notes", name: "The Bookkeeper's notes", where: "card", readers: ["cellar"], writers: ["keeper"] });
    // the card's own words reach a worker that asks for them
    expect(byId(world, CONVERSATION_MEMORY)!.readers).toEqual([CARD_AI, "keeper"]);
  });

  it("an AI reading another scenario's words reads that scenario's memory", () => {
    const world = card([
      book("cellar", "The Cellar", { kind: "narrator", history: "own" }),
      book("market", "The Market", { kind: "narrator" }),
      book("chron", "Chronicler", { kind: "worker", trigger: { on: "module-closed", from: "cellar" }, inputs: [{ kind: "transcript", from: "cellar", limit: 20 }] }, { host: "card" }),
      book("gossip", "Gossip", { kind: "worker", trigger: { on: "turns", every: 3 }, inputs: [{ kind: "memory", from: "market" }] }, { host: "card" }),
    ]);
    expect(byId(world, "pool-cellar")).toMatchObject({ readers: ["cellar", "chron"], writers: ["cellar"] });
    // a scenario outside any pool speaks in the conversation, so reading it is reading the conversation
    expect(byId(world, CONVERSATION_MEMORY)!.readers).toEqual([CARD_AI, "market", "gossip"]);
    expect(memoriesOf(world).map((memory) => memory.id)).toEqual([CONVERSATION_MEMORY, "pool-cellar", "notes:chron", "notes:gossip"]);
  });

  it("an AI that reads whichever scenario closed reads every pool", () => {
    const world = card([
      book("d1", "Dungeon One", { kind: "narrator", history: "own" }),
      book("d2", "Dungeon Two", { kind: "narrator", history: "own" }),
      book("head", "Head Archivist", { kind: "worker", trigger: { on: "turns", every: 10 }, inputs: [{ kind: "memory", from: "*" }, { kind: "worker", from: "*" }] }, { host: "card" }),
      book("scribe", "Scribe", { kind: "worker", trigger: { on: "module-closed", from: "*" } }, { host: "card" }),
    ]);
    expect(byId(world, "pool-d1")!.readers).toEqual(["d1", "head"]);
    expect(byId(world, "pool-d2")!.readers).toEqual(["d2", "head"]);
    expect(byId(world, notesMemoryId("scribe"))!.readers).toEqual(["head"]);
    // its own notes are not something it reads
    expect(byId(world, notesMemoryId("head"))!.readers).toEqual([]);
  });

  it("an AI that is switched off, put nowhere, or wired to something that is gone, is left out", () => {
    const world = card([
      book("cellar", "The Cellar", { kind: "narrator", history: "own" }, { enabled: false }),
      book("lost", "Lost", { kind: "worker", trigger: { on: "ui" }, sees: { ownThread: true } }, { host: "unplaced" }),
      book("nested", "Nested", { kind: "worker", trigger: { on: "ui" }, sees: { ownThread: true } }, { host: "lost" }),
      book("reader", "Reader", { kind: "worker", trigger: { on: "turns", every: 2 }, inputs: [{ kind: "worker", from: "gone" }, { kind: "memory", from: "reader" }] }, { host: "card" }),
      book("slot", "Custom slot", { kind: "custom", sees: { ownThread: true } } as Partial<ModuleStation>, { host: "card" }),
    ]);
    expect(memoriesOf(world).map((memory) => memory.id)).toEqual([CONVERSATION_MEMORY, "notes:reader"]);
    expect(byId(world, CONVERSATION_MEMORY)!.readers).toEqual([CARD_AI]);
  });

  it("an AI living in a scenario keeps its memory there", () => {
    const world = card([
      book("cellar", "The Cellar"),
      book("rat", "Rat King", { kind: "narrator", history: "own" }, { host: "cellar" }),
      book("mole", "Mole", { kind: "worker", trigger: { on: "ui" }, sees: { ownThread: true } }, { host: "cellar" }),
    ]);
    expect(byId(world, "pool-rat")).toMatchObject({ where: "cellar", name: "The Cellar's memory" });
    expect(byId(world, threadMemoryId("mole"))).toMatchObject({ where: "cellar" });
  });
});

describe("a card names its memories", () => {
  const books = [book("cellar", "The Cellar", { kind: "narrator", history: "own" })];
  it("a declared name and note replace the default; one that matches nothing is ignored and kept on the card", () => {
    const memories = [
      { id: "pool-cellar", name: "What the Rat King remembers", note: "Wiped when you climb out." },
      { id: CONVERSATION_MEMORY, name: "The night so far" },
      { id: "pool-attic", name: "Nothing has this" },
    ];
    const world = card(books, { memories });
    expect(memoriesOf(world).map((memory) => [memory.id, memory.name, memory.note])).toEqual([
      [CONVERSATION_MEMORY, "The night so far", undefined],
      ["pool-cellar", "What the Rat King remembers", "Wiped when you climb out."],
    ]);
    expect(worldDefinitionSchema.parse(world).memories).toEqual(memories);
  });
  it("two names for one memory are refused", () => {
    const twice = card(books, { memories: [{ id: "pool-cellar", name: "A" }, { id: "pool-cellar", name: "B" }] });
    expect(worldDefinitionSchema.safeParse(twice).success).toBe(false);
  });
});

describe("the list is the same however the card's AIs are stored", () => {
  it("stations to the `ais` list and back gives the same memories", () => {
    const world = card([
      book("cellar", "The Cellar", { kind: "narrator", history: "own", onClose: "archive", inputs: [{ kind: "worker", from: "keeper" }] }),
      book("east", "East Wing", { kind: "narrator", memoryPool: "manor" }),
      book("west", "West Wing", { kind: "narrator", memoryPool: "manor" }),
      book("keeper", "Bookkeeper", { kind: "worker", trigger: { on: "turns", every: 5 }, inputs: [{ kind: "transcript", from: "core", limit: 10 }] }, { host: "card" }),
      book("fortune", "Fortune Mushroom", { kind: "worker", trigger: { on: "ui" }, sees: { ownThread: true, history: 6 } }, { host: "card" }),
    ], { memories: [{ id: "manor", name: "The manor's memory" }] });
    const there = stationsToAis(world);
    const back = aisToStations(there);
    expect(memoriesOf(back as WorldDefinition)).toEqual(memoriesOf(world));
    expect(memoriesOf(world).map((memory) => memory.id)).toEqual([CONVERSATION_MEMORY, "pool-cellar", "manor", "thread:fortune", "notes:keeper"]);
  });
});

describe("memory names are rows, like variables", () => {
  const withNames = (memories: Array<{ id: string; name: string }>) => card([], { memories });
  it("two people naming different memories both keep theirs", () => {
    const base = withNames([{ id: CONVERSATION_MEMORY, name: "The night" }]);
    const mine = withNames([{ id: CONVERSATION_MEMORY, name: "The night" }, { id: "pool-cellar", name: "Down there" }]);
    const theirs = withNames([{ id: CONVERSATION_MEMORY, name: "The night" }, { id: "manor", name: "The manor" }]);
    const out = mergeWorldDefinition(base, mine, theirs);
    expect(out.conflicts).toEqual([]);
    expect((out.merged.memories ?? []).map((memory) => memory.id).sort()).toEqual([CONVERSATION_MEMORY, "manor", "pool-cellar"]);
  });
  it("a renamed memory is sent as one row and applies cleanly", () => {
    const base = withNames([{ id: CONVERSATION_MEMORY, name: "The night" }, { id: "manor", name: "The manor" }]);
    const next = withNames([{ id: CONVERSATION_MEMORY, name: "The long night" }, { id: "manor", name: "The manor" }]);
    const edits = diffWorld(base, next);
    expect(JSON.stringify(edits)).toContain("The long night");
    expect(JSON.stringify(edits)).not.toContain("The manor");
    expect(applyWorldChanges(base, edits).memories).toEqual(next.memories);
  });
});
