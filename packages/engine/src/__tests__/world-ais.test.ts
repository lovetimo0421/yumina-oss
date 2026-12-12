import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ModuleStation, WorldAi, Worldbook } from "../types/index.js";
import { resolveStation } from "../lorebook/station.js";
import { worldAiSchema, worldbookSchema } from "../world/schema.js";
import { aiRoundTripDiff, aisToStations, migrateV21ToV22, readAis, stationsToAis, storyAi } from "../world/ais.js";
import { migrateWorldDefinition } from "../migration/migrate-v1-to-v2.js";
import { startAiCall, worldAis } from "../game/ai-function.js";

const book = (id: string, station?: ModuleStation, more: Partial<Worldbook> = {}): Worldbook =>
  ({ id, name: `Module ${id}`, activation: { mode: "always" }, order: 0, ...(station ? { station } : {}), ...more });
const json = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** One AI of every kind the editor can create, with every setting a station has used at least once. */
const everyKind: Worldbook[] = [
  book("tower", undefined, { activation: { mode: "keywords", keywords: ["tower"], exclusive: true }, narratorHere: true, order: 0 }),
  // Answers the player: a scenario that is its own AI, with a memory of its own.
  book("dungeon", {
    kind: "narrator", model: "some-model-id", historyLimit: 30, memoryPool: "underground", onClose: "archive",
    archivePrompt: "Record how it ended.",
    inputs: [
      { kind: "memory", from: "*", as: "history", limit: 3 },
      { kind: "worker", from: "chronicler", as: "lore" },
      { kind: "variables", from: "core" },
      { kind: "transcript", from: "tower", limit: 12 },
    ],
  }, { activation: { mode: "conditions", conditions: [{ variableId: "depth", operator: "gte", value: 1 }], conditionLogic: "all" }, order: 1, note: "wipes on exit" }),
  // Answers the player, living on the card and in a scenario.
  book("ratking", { kind: "narrator", name: "Rat King" }, { host: "card", order: 2 }),
  book("ghost", { kind: "narrator", onClose: "keep" }, { host: "tower", order: 3 }),
  // After another AI, and after the card's own.
  book("critic", { kind: "worker", trigger: { on: "after", from: "ratking" }, task: "Judge the reply." }, { host: "card", order: 4 }),
  book("recorder", { kind: "worker", trigger: { on: "after", from: "core" }, task: "Write it up." }, { host: "card", order: 5 }),
  // Every N turns.
  book("books", { kind: "worker", trigger: { on: "turns", every: 5 }, task: "Keep the ledger.", maxTokens: 400, temperature: 0.2 }, { host: "card", order: 6 }),
  // When conditions start to hold.
  book("alarm", { kind: "worker", trigger: { on: "conditions", conditions: [{ variableId: "hp", operator: "lte", value: 0 }], conditionLogic: "any" }, task: "Say who died." }, { host: "card", order: 7 }),
  // When a scenario ends: one, and whichever.
  book("chronicler", { kind: "worker", trigger: { on: "module-closed", from: "*" }, task: "Summarise the run." }, { order: 8 }),
  book("epitaph", { kind: "worker", trigger: { on: "module-closed", from: "dungeon" }, task: "One line." }, { host: "card", order: 9 }),
  // When nothing has happened for a while.
  book("wind", { kind: "worker", trigger: { on: "quiet", seconds: 90 }, task: "Fill the silence." }, { host: "tower", order: 10 }),
  // Called by the interface: structured fields, each sent somewhere.
  book("fortune", {
    kind: "worker", trigger: { on: "ui" }, name: "Fortune Mushroom", task: "Tell the player's fortune.", takes: "what the player asked",
    sees: { variables: ["tipsiness"], history: 4, ownThread: true },
    pieces: [{ conditions: [{ variableId: "tipsiness", operator: "gte", value: 5 }], conditionLogic: "all", text: "Slur a little." }],
    output: [
      { name: "fortune", type: "choice", options: ["Great luck", "Bad luck"], hint: "the verdict", to: { kind: "say" } },
      { name: "number", type: "number", min: 1, max: 9, to: { kind: "variable", variableId: "lucky", op: "set" } },
      { name: "omen", type: "text", to: { kind: "event", name: "candle_flickers" } },
      { name: "tags", type: "list" },
    ],
    say: "phone", onError: { timeoutSec: 20, retries: 2, fallback: ["The mushroom dozes."], randomChoice: true }, cooldownSec: 60,
  }, { host: "card", order: 11 }),
  // Called, answering one object of the shape its task describes.
  book("referee", { kind: "worker", trigger: { on: "ui" }, task: "Rule on the move.", answer: "json", say: "none" }, { host: "card", order: 12 }),
  // Declared on the canvas, run by the card's own code.
  book("judge", { kind: "custom", takes: "the roll", output: [{ name: "verdict", type: "text" }] }, { host: "card", order: 13 }),
  // Added but not placed, and one with no moment to act yet.
  book("parked", { kind: "worker", trigger: { on: "turns", every: 3 }, task: "Later." }, { host: "unplaced", order: 14 }),
  book("idle", { kind: "worker", task: "Nothing yet." }, { host: "card", order: 15, enabled: false }),
  // A plain module, and one whose place is another module without being an AI.
  book("lore", undefined, { order: 16, color: "bg-rose-400/40" }),
];

describe("an AI as a first-class item of the card", () => {
  it("lists every kind of AI in one shape, the card's own first", () => {
    const { ais, worldbooks } = stationsToAis({ worldbooks: everyKind });
    expect(ais.map((a) => [a.id, a.when.kind, a.where, a.model.role])).toEqual([
      ["story", "player-speaks", "card", "narrator"],
      ["dungeon", "player-speaks", "dungeon", "narrator"],
      ["ratking", "player-speaks", "card", "narrator"],
      ["ghost", "player-speaks", "tower", "narrator"],
      ["critic", "after", "card", "decider"],
      ["recorder", "after", "card", "decider"],
      ["books", "turns", "card", "decider"],
      ["alarm", "conditions", "card", "decider"],
      ["chronicler", "scenario-ends", "chronicler", "decider"],
      ["epitaph", "scenario-ends", "card", "decider"],
      ["wind", "quiet", "tower", "decider"],
      ["fortune", "called", "card", "decider"],
      ["referee", "called", "card", "decider"],
      ["judge", "called", "card", "decider"],
      ["parked", "turns", null, "decider"],
      ["idle", "never", "card", "decider"],
    ]);
    // Nothing of an AI is left on a module; scenarios keep what is theirs.
    for (const b of worldbooks!) expect(b).not.toHaveProperty("station");
    expect(worldbooks!.find((b) => b.id === "tower")).toEqual(everyKind[0]);
    expect(worldbooks!.find((b) => b.id === "dungeon")).toMatchObject({ note: "wipes on exit", activation: { mode: "conditions" } });
    // Every one passes the schema a stored card will be checked against.
    for (const ai of ais) expect(worldAiSchema.safeParse(ai).success, ai.id).toBe(true);
  });

  it("says each part in the card's own terms", () => {
    const ais = Object.fromEntries(stationsToAis({ worldbooks: everyKind }).ais.map((a) => [a.id, a]));
    expect(ais.dungeon).toEqual({
      id: "dungeon", name: "Module dungeon", when: { kind: "player-speaks" }, where: "dungeon",
      knows: {
        lore: "play",
        memory: { pool: "underground", limit: 30, onLeave: "archive", archiveNote: "Record how it ended." },
        sources: [
          { kind: "memories", from: "*", as: "history", limit: 3 },
          { kind: "notes", from: "chronicler", as: "lore" },
          { kind: "values", from: "card" },
          { kind: "transcript", from: "tower", limit: 12 },
        ],
      },
      makes: "words", model: { role: "narrator", pin: "some-model-id" },
    } satisfies WorldAi);
    expect(ais.recorder!.when).toEqual({ kind: "after", ai: "story" });
    expect(ais.alarm!.when).toEqual({ kind: "conditions", conditions: [{ variableId: "hp", operator: "lte", value: 0 }], logic: "any" });
    expect(ais.books!.model).toEqual({ role: "decider", maxTokens: 400, temperature: 0.2 });
    expect(ais.fortune).toMatchObject({
      name: "Fortune Mushroom", job: "Tell the player's fortune.", takes: "what the player asked",
      knows: { lore: "card", values: ["tipsiness"], recent: 4, thread: true, pieces: [{ text: "Slur a little." }] },
      makes: "fields", wordsTo: "phone", cooldownSec: 60,
      onFail: { timeoutSec: 20, retries: 2, lines: ["The mushroom dozes."], anyAllowed: true },
    });
    expect(ais.fortune!.returns).toEqual(everyKind.find((b) => b.id === "fortune")!.station!.output);
    expect(ais.referee).toMatchObject({ makes: "fields", wordsTo: "none" });
    expect(ais.referee).not.toHaveProperty("returns");
    expect(ais.judge).toMatchObject({ run: "code", when: { kind: "called" }, knows: { lore: "own" } });
    expect(ais.wind!.knows.lore).toBe("card");
    expect(ais.chronicler!.knows.lore).toBe("own");
  });

  it("gives the same card back, there and back again", () => {
    const card = { name: "Every kind", worldbooks: everyKind, entries: [{ id: "e1", worldbookId: "fortune" }] };
    const lifted = stationsToAis(json(card));
    const back = aisToStations(json(lifted));
    expect(back).toEqual(card);
    expect(back).not.toHaveProperty("ais");
    expect(aiRoundTripDiff(card)).toEqual([]);
    // And from the new shape: lowering and lifting again changes nothing.
    expect(stationsToAis(json(back))).toEqual(lifted);
    // The stored shape still passes the schema it is saved under.
    for (const b of back.worldbooks) expect(worldbookSchema.safeParse(b).success, b.id).toBe(true);
    // Neither conversion touches what it was given.
    expect(card.worldbooks).toEqual(everyKind);
  });

  it("respells the few things every reader already treats alike, and nothing else", () => {
    const spelled: Worldbook[] = [
      book("a", { kind: "narrator", history: "own", memoryPool: "cellar" }),
      book("own", { kind: "narrator", history: "own" }),
      book("b", { kind: "narrator", history: "shared", name: "Module b" }),
      book("c", { kind: "worker", trigger: { on: "ui" }, answer: "text", sees: {}, onError: {}, name: "  " }),
      book("d", { kind: "worker", trigger: { on: "ui" }, answer: "json", output: [{ name: "x", type: "text" }] }),
      book("e", undefined, { runScoped: true, runSummaryPrompt: "What was lost.", memorySubscriptions: [{ sourceBookId: "a", as: "lore", limit: 2 }] }),
      book("f", undefined, { memorySubscriptions: [{ sourceBookId: "a" }] }),
    ];
    const back = aisToStations(stationsToAis({ worldbooks: json(spelled) })).worldbooks!;
    // What each of them is, to the code that runs it, has not changed.
    const meaning = (b: Worldbook) => { const { history: _h, name: _n, ...rest } = resolveStation(b) ?? ({} as never); return { ...rest, remembers: resolveStation(b)?.history }; };
    for (const before of spelled) {
      const after = back.find((b) => b.id === before.id)!;
      const tidy = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) && !Object.keys(x).length ? undefined : x)));
      const drop = ({ answer: _a, ...rest }: Record<string, unknown>) => rest;
      expect(drop(tidy(meaning(after))), before.id).toEqual(drop(tidy(meaning(before))));
    }
    expect(back.find((b) => b.id === "a")!.station).toEqual({ kind: "narrator", memoryPool: "cellar" });
    expect(back.find((b) => b.id === "own")!.station).toEqual({ kind: "narrator", history: "own" });
    expect(back.find((b) => b.id === "b")!.station).toEqual({ kind: "narrator" });
    expect(back.find((b) => b.id === "c")!.station).toEqual({ kind: "worker", trigger: { on: "ui" } });
    expect(back.find((b) => b.id === "d")!.station).toEqual({ kind: "worker", trigger: { on: "ui" }, output: [{ name: "x", type: "text" }] });
    expect(back.find((b) => b.id === "e")).toEqual(book("e", {
      kind: "narrator", onClose: "archive", archivePrompt: "What was lost.", inputs: [{ kind: "memory", from: "a", as: "lore", limit: 2 }],
    }));
    // The check that will be run over stored cards names exactly these.
    expect(aiRoundTripDiff({ worldbooks: spelled })).toEqual([
      "worldbooks[0].station.history",
      "worldbooks[2].station.history", "worldbooks[2].station.name",
      "worldbooks[3].station.answer", "worldbooks[3].station.sees", "worldbooks[3].station.onError", "worldbooks[3].station.name",
      "worldbooks[4].station.answer",
      "worldbooks[5].runScoped", "worldbooks[5].runSummaryPrompt", "worldbooks[5].memorySubscriptions", "worldbooks[5].station",
      "worldbooks[6].memorySubscriptions", "worldbooks[6].station",
    ]);
    // A second pass changes nothing more.
    expect(aiRoundTripDiff({ worldbooks: back })).toEqual([]);
  });

  it("drops only what no AI of that kind acts on, and says so", () => {
    const odd: Worldbook[] = [
      book("n", { kind: "narrator", trigger: { on: "turns", every: 2 } }),
      book("c", { kind: "custom", trigger: { on: "ui" } }),
      book("self", { kind: "narrator" }, { host: "self" }),
      book("plain", undefined, { host: "n" }),
    ];
    const lifted = stationsToAis({ worldbooks: json(odd) });
    expect(lifted.ais.find((a) => a.id === "self")!.where).toBeNull();
    expect(aisToStations(lifted).worldbooks!.find((b) => b.id === "plain")).toEqual(odd[3]);
    expect(aiRoundTripDiff({ worldbooks: odd })).toEqual([
      "worldbooks[0].station.trigger", "worldbooks[1].station.trigger", "worldbooks[2].host",
    ]);
  });

  it("converts a pack's modules the same way, without a story AI", () => {
    const pack = { bundleVersion: "3.0.0", name: "Pack", worldbooks: [everyKind[2]!, everyKind[11]!] };
    const lifted = stationsToAis(pack, { story: false });
    expect(lifted.ais.map((a) => a.id)).toEqual(["ratking", "fortune"]);
    expect(aisToStations(lifted)).toEqual(pack);
  });

  it("migrates 21 to 22 and reads 22 back for today's readers", () => {
    const card = { id: "w", version: "21.0.0", name: "Tavern", entries: [], worldbooks: everyKind };
    const v22 = migrateV21ToV22(json(card));
    expect(v22.version).toBe("22.0.0");
    expect(v22.ais).toHaveLength(16);
    const loaded = migrateWorldDefinition(json(v22) as never);
    expect(loaded.version).toBe("21.0.0");
    expect(loaded).not.toHaveProperty("ais");
    expect(loaded.worldbooks).toEqual(everyKind);
    // An author's own version number says nothing about the shape; the list does.
    expect(migrateWorldDefinition({ ...json(v22), version: "154.0.0" } as never).worldbooks).toEqual(everyKind);
  });

  it("opens a card whose list holds an AI this engine cannot read, and one with no module yet", () => {
    const fromLater = { id: "bard", name: "Bard", when: { kind: "moon-phase" }, where: "card", knows: { lore: "play" }, makes: "song", model: { role: "composer" } };
    const painter: WorldAi = { id: "painter", name: "Painter", when: { kind: "called" }, where: "card", knows: { lore: "card" }, makes: "picture", model: { role: "painter", pin: "a-picture-model" } };
    const card = { name: "Later", ais: [storyAi(), fromLater, painter, { ...painter, name: "Twin" }, "nonsense"] };
    expect(readAis(card.ais).map((a) => a.id)).toEqual(["story", "painter"]);
    const lowered = aisToStations(card);
    expect(lowered.worldbooks).toEqual([
      { id: "painter", name: "Painter", activation: { mode: "always" }, order: 0, host: "card", station: { kind: "worker", makes: "picture", trigger: { on: "ui" }, model: "a-picture-model" } },
    ]);
    // What it makes survives the trip back, so the card saves as it was written.
    expect((stationsToAis({ worldbooks: lowered.worldbooks } as never) as { ais: WorldAi[] }).ais.find((a) => a.id === "painter")).toMatchObject({ makes: "picture", model: { role: "painter" } });
    // worldAis reads the list itself, so what the old shape cannot say is still there.
    const listed = worldAis(card);
    expect(listed.map((a) => [a.id, a.makes, a.role, a.model])).toEqual([["story", "words", "narrator", null], ["painter", "picture", "painter", "a-picture-model"]]);
    // A role or a product from a later version of the format still parses.
    expect(worldAiSchema.safeParse({ ...painter, makes: "song", model: { role: "composer" } }).success).toBe(true);
  });

  it("worldAis answers the same from either shape, and a called AI still runs from the new one", () => {
    const card = {
      name: "Tavern", entries: [{ content: "You are the Fortune Mushroom.", worldbookId: "fortune" }],
      variables: [{ id: "tipsiness", name: "Tipsiness", type: "number", defaultValue: 2 }, { id: "lucky", name: "Lucky", type: "number", defaultValue: 0 }],
      worldbooks: everyKind,
    };
    const fromStations = worldAis(json(card));
    const fromList = worldAis(json(stationsToAis(card)) as never);
    expect(fromList).toEqual(fromStations);
    expect(fromStations.map((a) => a.id)).toEqual([
      "story", "dungeon", "ratking", "ghost", "critic", "recorder", "books", "alarm", "chronicler", "epitaph", "wind", "fortune", "referee", "judge", "parked",
    ]);                                                                        // "idle" is switched off
    expect(fromStations.find((a) => a.id === "fortune")).toMatchObject({
      call: 'callAi("Fortune Mushroom", input)', makes: "fields", role: "decider", model: null,
      definition: { cooldownSec: 60, onFail: { retries: 2 } },
    });
    expect(fromStations.find((a) => a.id === "judge")!.call).toBeNull();
    const step = startAiCall({ card: json(stationsToAis(card)) as never, ai: "Fortune Mushroom", input: "?", now: 1_000_000 });
    expect(step.call).toMatchObject({ json: true, timeoutSec: 20 });
    expect(step.call!.messages.map((m) => m.content).join("\n")).toContain("You are the Fortune Mushroom.");
  });
});

// ── Every card and pack kept in the repository ──
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
function jsonFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) jsonFiles(path, out);
    else if (name.endsWith(".json")) out.push(path);
  }
  return out;
}
const samples = [
  join(repo, "packages/app/public/experiments/unperson/world.json"),
  ...jsonFiles(join(repo, "cardtemplates/bundles")),
  ...jsonFiles(join(repo, "worlds")),
].filter((path) => existsSync(path)).flatMap((path) => {
  try {
    const data = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const isCard = Array.isArray(data.entries) && typeof data.name === "string";
    return isCard ? [{ path: path.slice(repo.length + 1), data }] : [];
  } catch { return []; }
});

// The open-source export carries none of these files; there the hand-written cards above stand alone.
describe.skipIf(samples.length === 0)("the cards and packs in the repository", () => {
  it("finds them", () => {
    expect(samples.length).toBeGreaterThanOrEqual(15);
    expect(samples.some((s) => (s.data.worldbooks as Worldbook[] | undefined)?.some((b) => b.station))).toBe(true);
  });

  it.each(samples.map((s) => [s.path, s.data] as const))("%s comes back the same", (_path, data) => {
    const isPack = "bundleVersion" in data;
    const lifted = stationsToAis(json(data), { story: !isPack });
    const stations = ((data.worldbooks as Worldbook[] | undefined) ?? []).filter((b) => b.station).length;
    expect(lifted.ais).toHaveLength(stations + (isPack ? 0 : 1));
    for (const ai of lifted.ais) expect(worldAiSchema.safeParse(ai).success, ai.id).toBe(true);
    expect(aisToStations(json(lifted))).toEqual(data);
    expect(aiRoundTripDiff(data)).toEqual([]);
    if (!isPack) expect(worldAis(json(lifted) as never)).toEqual(worldAis(json(data)));
  });

  it("keeps an unfinished AI that follows nobody yet, as the editor leaves it in a draft", () => {
    const card = {
      worldbooks: [{
        id: "m1", name: "AI 2", host: "card", order: 0, enabled: false, entries: [], activation: { mode: "always" },
        station: { kind: "worker", inputs: [{ from: "core", kind: "transcript", limit: 20 }], onClose: "keep", trigger: { on: "after", from: "" } },
      }],
    } as unknown as Parameters<typeof aiRoundTripDiff>[0];
    const lifted = stationsToAis(card);
    expect(lifted.ais.find((a) => a.id === "m1")?.when).toEqual({ kind: "after", ai: "" });
    expect(aisToStations(lifted).worldbooks?.[0]?.station?.trigger).toEqual({ on: "after", from: "" });
    expect(aiRoundTripDiff(card).filter((p) => p.endsWith(".station"))).toEqual([]);
  });
});

describe("the lorebooks an AI is given by name", () => {
  const fortune = (lore: string[] | undefined): Worldbook =>
    book("fortune", { kind: "worker", trigger: { on: "ui" }, task: "Tell a fortune.", sees: { variables: ["luck"], ...(lore ? { lore } : {}) } }, { host: "card" });

  it("are `sees.lore` on the stored card and `knows.books` on the AI, both ways", () => {
    const card = { name: "Tavern", worldbooks: [book("cellar"), fortune(["card", "cellar"])] };
    const lifted = stationsToAis(json(card)) as { ais: Array<{ id: string; knows: { books?: string[]; lore: string } }> };
    const ai = lifted.ais.find((a) => a.id === "fortune")!;
    expect(ai.knows.books).toEqual(["card", "cellar"]);
    // `lore` still says what its kind gets when it names none
    expect(ai.knows.lore).toBe("card");
    expect(aisToStations(json(lifted))).toEqual(card);
    expect(aiRoundTripDiff(card)).toEqual([]);
  });

  it("an empty list is kept: it means its own entries only", () => {
    const card = { name: "Tavern", worldbooks: [{ ...fortune(undefined), station: { kind: "worker" as const, trigger: { on: "ui" as const }, task: "Tell a fortune.", sees: { lore: [] as string[] } } }] };
    const lifted = stationsToAis(json(card)) as { ais: Array<{ knows: { books?: string[] } }> };
    expect(lifted.ais.find((a) => "books" in a.knows)!.knows.books).toEqual([]);
    expect(aisToStations(json(lifted))).toEqual(card);
    expect(aiRoundTripDiff(card)).toEqual([]);
  });

  it("an AI that names none has no `books`", () => {
    const lifted = stationsToAis(json({ name: "Tavern", worldbooks: [fortune(undefined)] })) as { ais: Array<{ id: string; knows: object }> };
    expect(lifted.ais.find((a) => a.id === "fortune")!.knows).not.toHaveProperty("books");
  });
});
