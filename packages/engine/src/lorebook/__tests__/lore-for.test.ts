import { describe, it, expect } from "vitest";
import { loreFor, chosenLore, OWN_LORE_CHARS, CARD_LORE_CHARS, PLACE_LORE_CHARS, WORKER_LORE_CHARS, CHOSEN_LORE_CHARS } from "../lore-for.js";
import { sendsEveryTurn } from "../entry-triggers.js";
import { filterEntriesByActiveWorldbooks } from "../worldbook.js";
import { buildGroupReplyPrompt } from "../../room/voices.js";
import { buildQuietPrompt } from "../../room/quiet.js";
import { buildAiCallPrompt } from "../../room/ai-call.js";
import { buildWorkerPrompt, workerLore, workerPersona } from "../../room/workers.js";
import { replyRoom } from "../station.js";
import { computeActiveWorldbookIds } from "../worldbook.js";
import type { GameState, WorldDefinition, Worldbook, WorldEntry } from "../../types/index.js";

/**
 * Every AI path now asks one function for its lore. These tests keep the code
 * each path used before, word for word, and require the one function to hand
 * back exactly what that code did.
 */

const book = (over: Partial<Worldbook> & { id: string }): Worldbook => ({ name: over.id, activation: { mode: "always" }, order: 0, ...over });
const entry = (id: string, over: Partial<WorldEntry> = {}): WorldEntry => ({
  id, name: id, content: `<${id}>`, role: "character", section: "system-presets", position: 0, alwaysSend: true,
  keywords: [], conditions: [], conditionLogic: "all", enabled: true, ...over,
} as WorldEntry);

// A tavern (the card), a cellar the player has walked into, an attic nobody is in,
// a guide who lives in the cellar, a cat who lives on the card, a bookkeeper
// behind the scenes, a fortune teller called from the screen, and one entry
// that has not been put anywhere.
const books: Worldbook[] = [
  book({ id: "cellar", order: 1, activation: { mode: "keywords", keywords: ["cellar"] } }),
  book({ id: "attic", order: 2, activation: { mode: "keywords", keywords: ["attic"] } }),
  book({ id: "guide", order: 3, host: "cellar", station: { kind: "narrator" } }),
  book({ id: "rival", order: 4, host: "cellar", station: { kind: "narrator" } }),
  book({ id: "cat", order: 5, host: "card", station: { kind: "narrator" } }),
  book({ id: "books", order: 6, host: "card", station: { kind: "worker", trigger: { on: "turns", every: 5 }, task: "Keep the ledger." } }),
  book({ id: "fortune", order: 7, host: "card", station: { kind: "worker", trigger: { on: "ui" }, task: "Tell a fortune." } }),
];
const entries: WorldEntry[] = [
  entry("opening", { role: "greeting", alwaysSend: false }),
  entry("tavern"),
  entry("yumina"),
  entry("greybeard", { alwaysSend: false, keywords: ["Greybeard"] }),
  entry("feelings", { alwaysSend: false }),
  entry("off", { enabled: false }),
  entry("empty", { content: "" }),
  entry("cellar-a", { worldbookId: "cellar" }),
  entry("cellar-key", { worldbookId: "cellar", alwaysSend: false, keywords: ["barrel"] }),
  entry("cellar-off", { worldbookId: "cellar", enabled: false }),
  entry("cellar-hello", { worldbookId: "cellar", role: "greeting" }),
  entry("attic-a", { worldbookId: "attic" }),
  entry("guide-a", { worldbookId: "guide" }),
  entry("rival-a", { worldbookId: "rival" }),
  entry("cat-a", { worldbookId: "cat" }),
  entry("books-a", { worldbookId: "books" }),
  entry("fortune-a", { worldbookId: "fortune" }),
  entry("fortune-b", { worldbookId: "fortune", content: "" }),
  entry("orphan", { worldbookId: "gone" }),
  entry("loose", { worldbookId: "unplaced" }),
];
const world = { id: "w", name: "Tavern", entries, worldbooks: books, variables: [], rules: [], components: [], audioTracks: [], settings: {} } as unknown as WorldDefinition;
const state = (over: Partial<GameState> = {}): GameState => ({ worldId: "w", variables: {}, turnCount: 0, ...over } as GameState);
const inCellar = state({ ruleState: { toggledWorldbooks: { cellar: true } } } as unknown as Partial<GameState>);
const toggled = state({ ruleState: { toggledWorldbooks: { cellar: true }, toggledEntries: { feelings: true, yumina: false, "cellar-off": true } } } as unknown as Partial<GameState>);
const states: Array<[string, GameState]> = [["nobody has gone anywhere", state()], ["in the cellar", inCellar], ["entries switched on and off", toggled]];

// ── the code each path ran before, kept as it was ──
const oldOwn = (w: Pick<WorldDefinition, "entries">, bookId: string, cap: number) =>
  (w.entries ?? [])
    .filter((e) => e.worldbookId === bookId && e.enabled !== false && e.role !== "greeting")
    .map((e) => e.content)
    .filter(Boolean)
    .join("\n\n")
    .slice(0, cap);
const oldCard = (w: WorldDefinition, s: GameState) =>
  (w.entries ?? [])
    .filter((e) => !e.worldbookId && e.role !== "greeting" && sendsEveryTurn(e, s.ruleState?.toggledEntries, w.loreUiBindings, s))
    .map((e) => e.content)
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 4000);
const oldCompletion = (w: WorldDefinition, s: GameState, worldbookIds: string[] | undefined) => {
  const toggles = s.ruleState?.toggledEntries ?? {};
  const allowedBooks = worldbookIds === undefined ? undefined : new Set(worldbookIds);
  return w.entries
    .filter((e) => allowedBooks === undefined || !e.worldbookId || allowedBooks.has(e.worldbookId))
    .filter((e) => toggles[e.id] !== false)
    .map((e) => ({ ...e, enabled: toggles[e.id] ?? e.enabled }));
};

describe("the budgets are the ones each path used", () => {
  it("6000 for an AI's own lore, 4000 for the card's, 3000 for the place, 8000 for a worker", () => {
    expect([OWN_LORE_CHARS, CARD_LORE_CHARS, PLACE_LORE_CHARS, WORKER_LORE_CHARS]).toEqual([6000, 4000, 3000, 8000]);
  });
});

describe.each(states)("what each AI is handed: %s", (_label, s) => {
  it("the story AI: the same entries, in the same order, as the active-situation filter", () => {
    expect(loreFor(world, s, { kind: "story" }).entries).toEqual(filterEntriesByActiveWorldbooks(entries, books, s));
    const some = entries.filter((e) => e.id !== "tavern");
    expect(loreFor(world, s, { kind: "story", entries: some }).entries).toEqual(filterEntriesByActiveWorldbooks(some, books, s));
  });

  it("a later voice in a room: itself, the card, and the place", () => {
    for (const [bookId, roomId] of [["guide", "cellar"], ["rival", "cellar"], ["cat", "card"]] as const) {
      expect(loreFor(world, s, { kind: "voice", bookId, roomId })).toEqual({
        own: oldOwn(world, bookId, 6000), card: oldCard(world, s), place: roomId !== "card" ? oldOwn(world, roomId, 3000) : "",
      });
    }
  });

  it("a voice in a silence, and an AI the card calls: itself and the card", () => {
    for (const kind of ["quiet", "called"] as const) {
      for (const bookId of ["fortune", "books", "cat"]) {
        expect(loreFor(world, s, { kind, bookId })).toEqual({ own: oldOwn(world, bookId, 6000), card: oldCard(world, s), place: "" });
      }
    }
  });

  it("a worker: itself only", () => {
    expect(loreFor(world, null, { kind: "worker", bookId: "books" })).toEqual({ own: oldOwn(world, "books", 8000), card: "", place: "" });
    expect(workerPersona(world, "books")).toBe(oldOwn(world, "books", 8000));
  });

  it("a raw side call: the card's entries plus the situations it names", () => {
    for (const ids of [undefined, [], ["cellar"], ["cellar", "fortune"], ["gone"]] as Array<string[] | undefined>) {
      expect(loreFor(world, s, { kind: "completion", worldbookIds: ids }).entries).toEqual(oldCompletion(world, s, ids));
    }
  });
});

describe("the answers, spelled out once, so the comparisons above are not comparing nothing", () => {
  const ids = (list: WorldEntry[]) => list.map((e) => e.id);

  it("the story AI in the cellar: the card, the cellar and its speaking voice; not the attic, a worker, the other voices or a loose entry", () => {
    expect(ids(loreFor(world, inCellar, { kind: "story" }).entries)).toEqual([
      "opening", "tavern", "yumina", "greybeard", "feelings", "off", "empty",
      "cellar-a", "cellar-key", "cellar-off", "cellar-hello", "guide-a", "orphan",
    ]);
    expect(ids(loreFor(world, state(), { kind: "story" }).entries)).toEqual([
      // The cat lives on the card but answers after the card's own narrator: what only it knows stays with it.
      "opening", "tavern", "yumina", "greybeard", "feelings", "off", "empty", "orphan",
    ]);
  });

  it("a voice in the cellar", () => {
    expect(loreFor(world, inCellar, { kind: "voice", bookId: "guide", roomId: "cellar" })).toEqual({ own: "<guide-a>", card: "<tavern>\n\n<yumina>", place: "<cellar-a>\n\n<cellar-key>" });
  });

  it("a called AI: its own entries and the card's always-sent ones, never a keyword entry or another situation's", () => {
    expect(loreFor(world, inCellar, { kind: "called", bookId: "fortune" })).toEqual({ own: "<fortune-a>", card: "<tavern>\n\n<yumina>", place: "" });
    // A behaviour switched "feelings" on and "yumina" off.
    expect(loreFor(world, toggled, { kind: "called", bookId: "fortune" }).card).toBe("<tavern>\n\n<feelings>");
  });

  it("a worker", () => {
    expect(loreFor(world, null, { kind: "worker", bookId: "books" })).toEqual({ own: "<books-a>", card: "", place: "" });
  });

  it("a raw side call naming the cellar: the card and the cellar, with switches applied", () => {
    expect(ids(loreFor(world, toggled, { kind: "completion", worldbookIds: ["cellar"] }).entries)).toEqual([
      "opening", "tavern", "greybeard", "feelings", "off", "empty", "cellar-a", "cellar-key", "cellar-off", "cellar-hello",
    ]);
    expect(loreFor(world, toggled, { kind: "completion", worldbookIds: ["cellar"] }).entries.find((e) => e.id === "cellar-off")!.enabled).toBe(true);
  });
});

describe("the budgets cut where they did", () => {
  const long = (n: number) => "x".repeat(n);
  const big = {
    ...world,
    entries: [
      entry("card-1", { content: long(3000) }), entry("card-2", { content: long(3000) }),
      entry("own-1", { worldbookId: "fortune", content: long(5000) }), entry("own-2", { worldbookId: "fortune", content: long(5000) }),
      entry("place-1", { worldbookId: "cellar", content: long(2000) }), entry("place-2", { worldbookId: "cellar", content: long(2000) }),
    ],
  } as unknown as WorldDefinition;

  it("each block is cut at its own length", () => {
    const voice = loreFor(big, inCellar, { kind: "voice", bookId: "fortune", roomId: "cellar" });
    expect([voice.own.length, voice.card.length, voice.place.length]).toEqual([6000, 4000, 3000]);
    expect(voice).toEqual({ own: oldOwn(big, "fortune", 6000), card: oldCard(big, inCellar), place: oldOwn(big, "cellar", 3000) });
    expect(loreFor(big, null, { kind: "worker", bookId: "fortune" }).own.length).toBe(8000);
    expect(loreFor(big, inCellar, { kind: "called", bookId: "fortune" })).toEqual({ own: oldOwn(big, "fortune", 6000), card: oldCard(big, inCellar), place: "" });
  });
});

describe("the prompts themselves say what they said", () => {
  it("a later voice's prompt carries the same three blocks", () => {
    const room = replyRoom(books, computeActiveWorldbookIds(books, inCellar));
    const guide = books.find((b) => b.id === "guide")!;
    const system = buildGroupReplyPrompt({ world, state: inCellar, voice: guide, room, history: [] })[0]!.content as string;
    expect(system).toContain(`The story:\n${oldCard(world, inCellar)}`);
    expect(system).toContain(`Who you are:\n${oldOwn(world, "guide", 6000)}`);
    if (room.id !== "card") expect(system).toContain(`Where this happens:\n${oldOwn(world, room.id, 3000)}`);
  });

  it("a quiet voice's prompt carries the same two blocks", () => {
    const speaker = { book: books.find((b) => b.id === "fortune")!, seconds: 30, task: "Tell a fortune." };
    const system = buildQuietPrompt({ world, state: inCellar, speaker: speaker as never, history: [], quietSeconds: 30 })[0]!.content;
    expect(system).toContain(`The story:\n${oldCard(world, inCellar)}`);
    expect(system).toContain(`Who you are:\n${oldOwn(world, "fortune", 6000)}`);
  });

  it("a called AI's prompt carries the same two blocks", () => {
    const fortune = books.find((b) => b.id === "fortune")!;
    const system = buildAiCallPrompt({ world, state: inCellar, book: fortune, station: fortune.station!, input: "", history: [], thread: [] })[0]!.content as string;
    expect(system).toContain(`The story:\n${oldCard(world, inCellar)}`);
    expect(system).toContain(`Who you are:\n${oldOwn(world, "fortune", 6000)}`);
  });
});

// ── an AI that is given lorebooks by name (station.sees.lore) ──
/** The same card, with one AI's `sees.lore` set. */
const giving = (bookId: string, lore: string[] | undefined, more: Partial<WorldDefinition> = {}): WorldDefinition => ({
  ...world, ...more,
  worldbooks: books.map((b) => (b.id === bookId ? { ...b, station: { ...b.station!, sees: { ...b.station!.sees, ...(lore === undefined ? {} : { lore }) } } } : b)),
} as WorldDefinition);

describe("an AI that names its lorebooks gets those, and only those", () => {
  it("naming none changes nothing, for every kind of AI and every state", () => {
    for (const [, s] of states) {
      for (const id of ["fortune", "guide", "cat", "books"]) {
        expect(chosenLore(world, s, id)).toBeNull();
        expect(chosenLore(giving(id, undefined), s, id)).toBeNull();
      }
      expect(loreFor(giving("fortune", undefined), s, { kind: "called", bookId: "fortune" })).toEqual(loreFor(world, s, { kind: "called", bookId: "fortune" }));
      expect(loreFor(giving("fortune", undefined), s, { kind: "quiet", bookId: "fortune" })).toEqual(loreFor(world, s, { kind: "quiet", bookId: "fortune" }));
      expect(loreFor(giving("guide", undefined), s, { kind: "voice", bookId: "guide", roomId: "cellar" })).toEqual(loreFor(world, s, { kind: "voice", bookId: "guide", roomId: "cellar" }));
      expect(loreFor(giving("books", undefined), s, { kind: "worker", bookId: "books" })).toEqual({ own: oldOwn(world, "books", 8000), card: "", place: "" });
    }
  });

  it("one named situation replaces the card's lore, with no heading", () => {
    const w = giving("fortune", ["cellar"]);
    const got = loreFor(w, inCellar, { kind: "called", bookId: "fortune" });
    expect(got).toEqual({ own: oldOwn(world, "fortune", 6000), card: "<cellar-a>\n\n<cellar-key>", place: "" });
    expect(got.card).not.toContain("<tavern>");
    // a situation's entries are picked the way an AI's own are: an entry that is off, or a greeting, is left out
    expect(got.card).not.toContain("<cellar-off>");
    expect(got.card).not.toContain("<cellar-hello>");
    // it does not matter whether the player has walked in: the AI was given the book
    expect(loreFor(w, state(), { kind: "called", bookId: "fortune" }).card).toBe("<cellar-a>\n\n<cellar-key>");
  });

  it('"card" is the card\'s own lore as every side AI has always had it, switches honoured', () => {
    const w = giving("fortune", ["card"]);
    for (const [, s] of states) expect(loreFor(w, s, { kind: "called", bookId: "fortune" })).toEqual(loreFor(world, s, { kind: "called", bookId: "fortune" }));
  });

  it("several are sent in the order named, each situation under its name", () => {
    const w = giving("fortune", ["attic", "card", "cellar"]);
    expect(loreFor(w, inCellar, { kind: "quiet", bookId: "fortune" }).card).toBe(`attic:\n<attic-a>\n\n${oldCard(world, inCellar)}\n\ncellar:\n<cellar-a>\n\n<cellar-key>`);
  });

  it("an empty list is its own entries and nothing else", () => {
    const w = giving("fortune", []);
    expect(loreFor(w, inCellar, { kind: "called", bookId: "fortune" })).toEqual({ own: oldOwn(world, "fortune", 6000), card: "", place: "" });
    const fortune = w.worldbooks!.find((b) => b.id === "fortune")!;
    const system = buildAiCallPrompt({ world: w, state: inCellar, book: fortune, station: fortune.station!, input: "", history: [], thread: [] })[0]!.content as string;
    expect(system).not.toContain("The story:");
    expect(system).toContain(`Who you are:\n${oldOwn(world, "fortune", 6000)}`);
  });

  it("an id that names nothing, its own book, and a repeat are skipped", () => {
    const w = giving("fortune", ["gone", "fortune", "cellar", "cellar", "nowhere"]);
    expect(loreFor(w, inCellar, { kind: "called", bookId: "fortune" }).card).toBe("<cellar-a>\n\n<cellar-key>");
    expect(loreFor(giving("fortune", ["gone", "fortune"]), inCellar, { kind: "called", bookId: "fortune" }).card).toBe("");
  });

  it("a later voice keeps the place it stands in; only the card's lore is replaced", () => {
    const w = giving("guide", ["attic"]);
    expect(loreFor(w, inCellar, { kind: "voice", bookId: "guide", roomId: "cellar" })).toEqual({ own: oldOwn(world, "guide", 6000), card: "<attic-a>", place: oldOwn(world, "cellar", 3000) });
  });

  it("a worker, which had no lore but its own, is handed what it names", () => {
    const w = giving("books", ["card", "cellar"]);
    expect(workerPersona(w, "books")).toBe(oldOwn(world, "books", 8000));
    expect(workerLore(w, inCellar, "books")).toBe(`${oldCard(world, inCellar)}\n\ncellar:\n<cellar-a>\n\n<cellar-key>`);
    expect(workerLore(world, inCellar, "books")).toBe("");
    const bookkeeper = w.worldbooks!.find((b) => b.id === "books")!;
    const base = { worldName: "Tavern", book: bookkeeper, persona: workerPersona(w, "books"), task: "Keep the ledger.", context: "", languageInstruction: "" };
    const withLore = buildWorkerPrompt({ ...base, lore: workerLore(w, inCellar, "books") })[0]!.content as string;
    expect(withLore).toContain(`Who you are:\n<books-a>\nThe story:\n${oldCard(world, inCellar)}`);
    // and a worker that names nothing is told exactly what it was told before
    expect(buildWorkerPrompt({ ...base, lore: workerLore(world, inCellar, "books") })).toEqual(buildWorkerPrompt(base));
    expect(buildWorkerPrompt(base)[0]!.content).not.toContain("The story:");
  });

  it("each named situation is cut like a place, the card like the card, and all of them to one total", () => {
    const long = (id: string, worldbookId?: string) => entry(id, { content: id[0]!.repeat(5000), ...(worldbookId ? { worldbookId } : {}) });
    const big = giving("fortune", ["cellar", "card", "attic", "guide"], { entries: [long("t"), long("c", "cellar"), long("a", "attic"), long("g", "guide"), entry("fortune-a", { worldbookId: "fortune" })] });
    const card = loreFor(big, inCellar, { kind: "called", bookId: "fortune" }).card;
    expect(card.startsWith(`cellar:\n${"c".repeat(PLACE_LORE_CHARS)}\n\n${"t".repeat(CARD_LORE_CHARS)}\n\nattic:\n`)).toBe(true);
    expect(card.length).toBe(CHOSEN_LORE_CHARS);
    expect(OWN_LORE_CHARS + WORKER_LORE_CHARS).toBe(14000);
  });
});
