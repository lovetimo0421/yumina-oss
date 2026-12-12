/**
 * An AI as a first-class item of the card, and the way there.
 *
 * Today a card stores an AI as a `station` on one of its `worldbooks`, and
 * its own story AI nowhere. The shape the format is moving to is one list on
 * the card, `ais`, with every AI in it, the story AI included (`WorldAi` in
 * types/index.ts). Cards are still saved the old way; these two functions
 * convert, so each reader can move on its own:
 *
 *   stationsToAis(card)  the stored shape → the same card with `ais`
 *   aisToStations(card)  a card with `ais` → the stored shape
 *
 * What stays where it is: a scenario (its name, when it is on, its entries)
 * is still a `worldbooks` item, and an AI's longer instructions are still the
 * entries of the module with the AI's id. Only the definition of the AI moves.
 *
 * Going there and back gives the same card, except for these spellings, which
 * every reader already treats alike and which come back in the first form:
 *   - `history: "own"` beside a named pool    → left out (the pool already decides)
 *   - `history: "shared"`, `answer: "text"`  → left out (the defaults)
 *   - `answer: "json"` beside declared fields → left out (fields already mean it)
 *   - a `name` that is blank or the module's own name → left out
 *   - empty `sees: {}` / `onError: {}`        → left out
 *   - `runScoped` / `runSummaryPrompt` / `memorySubscriptions` → a `station`
 *   - a `trigger` on an AI that answers the player or is run by the card's code → dropped
 *   - an AI placed inside itself               → not placed (both are off)
 * `aiRoundTripDiff` lists what a given card would lose or respell.
 */
import type {
  AiOnError, AiSees, ModuleContextInput, ModuleStation, WorkerTrigger, WorldAi, WorldAiSource, WorldAiWhen, Worldbook,
} from "../types/index.js";
import { CARD_AI, resolveStation } from "../lorebook/station.js";
import { worldAiSchema } from "./schema.js";

/** The id of the card's own AI, the one that answers the player. */
export const STORY_AI = "story";

/** The version a card is saved with once it stores `ais`. Nothing writes it yet. */
export const WORLD_AIS_VERSION = "22.0.0";

/** The place name for the card itself, as `host` and `where` both spell it. */
const CARD = "card";
const UNPLACED = "unplaced";

type WithBooks = { worldbooks?: Worldbook[] };
type Lifted<T> = Omit<T, "worldbooks" | "ais"> & { worldbooks?: Worldbook[]; ais: WorldAi[] };
type Lowered<T> = Omit<T, "worldbooks" | "ais"> & { worldbooks?: Worldbook[] };

/** Drops keys whose value is undefined, so a converted card compares and serialises cleanly. */
function tidy<T extends object>(value: T): T {
  for (const key of Object.keys(value) as Array<keyof T>) if (value[key] === undefined) delete value[key];
  return value;
}
const orNothing = <T extends object>(value: T): T | undefined => (Object.keys(tidy(value)).length ? value : undefined);

/** The card's own AI, as every card has it. */
export function storyAi(): WorldAi {
  return {
    id: STORY_AI, name: "Story", when: { kind: "player-speaks" }, where: CARD,
    knows: { lore: "play" }, makes: "words", model: { role: "narrator" },
  };
}

/**
 * The role an AI gets when its card names none. The one that answers the
 * player is the narrator; every other AI that writes or decides works behind
 * the story, which is the split hosts already make between the chat's model
 * and the model for background work.
 */
export function defaultAiRole(ai: Pick<WorldAi, "when" | "makes">): string {
  if (ai.makes === "speech") return "voice";
  if (ai.makes === "picture" || ai.makes === "video") return "painter";
  return ai.when.kind === "player-speaks" ? "narrator" : "decider";
}

/** The station a module is, written out; null for a plain module. */
function stationOf(book: Worldbook): ModuleStation | null {
  const kind = book.station?.kind;
  if (kind === "narrator" || kind === "worker" || kind === "custom") return book.station!;
  if (book.station) return null;
  // The shapes from before stations (see resolveStation).
  const legacy = resolveStation(book);
  if (!legacy) return null;
  return tidy({ kind: "narrator" as const, onClose: legacy.onClose, archivePrompt: legacy.archivePrompt, inputs: legacy.inputs });
}

function whenOf(station: ModuleStation): WorldAiWhen {
  if (station.kind === "narrator") return { kind: "player-speaks" };
  if (station.kind === "custom") return { kind: "called" };
  const t = station.trigger;
  if (!t) return { kind: "never" };
  if (t.on === "ui") return { kind: "called" };
  if (t.on === "turns") return { kind: "turns", every: t.every };
  if (t.on === "conditions") return tidy({ kind: "conditions" as const, conditions: t.conditions, logic: t.conditionLogic });
  if (t.on === "after") return { kind: "after", ai: t.from === CARD_AI ? STORY_AI : t.from };
  if (t.on === "module-closed") return { kind: "scenario-ends", scenario: t.from };
  if (t.on === "quiet") return { kind: "quiet", seconds: t.seconds };
  return { kind: "never" };
}

function triggerOf(when: WorldAiWhen): WorkerTrigger | undefined {
  if (when.kind === "called") return { on: "ui" };
  if (when.kind === "turns") return { on: "turns", every: when.every };
  if (when.kind === "conditions") return tidy({ on: "conditions" as const, conditions: when.conditions, conditionLogic: when.logic });
  if (when.kind === "after") return { on: "after", from: when.ai === STORY_AI ? CARD_AI : when.ai };
  if (when.kind === "scenario-ends") return { on: "module-closed", from: when.scenario };
  if (when.kind === "quiet") return { on: "quiet", seconds: when.seconds };
  return undefined;
}

const SOURCE_KIND = { memory: "memories", worker: "notes", variables: "values", transcript: "transcript" } as const;
const INPUT_KIND = { memories: "memory", notes: "worker", values: "variables", transcript: "transcript" } as const;

// The card as a source is "core" in a station's inputs and "card" everywhere else.
const toSource = (input: ModuleContextInput): WorldAiSource =>
  ({ ...input, kind: SOURCE_KIND[input.kind], from: input.from === CARD_AI ? CARD : input.from }) as WorldAiSource;
const toInput = (source: WorldAiSource): ModuleContextInput =>
  ({ ...source, kind: INPUT_KIND[source.kind], from: source.from === CARD ? CARD_AI : source.from }) as ModuleContextInput;

function aiOf(book: Worldbook, station: ModuleStation): WorldAi {
  const when = whenOf(station);
  const makes = station.makes?.trim() || (station.output?.length || station.answer === "json" ? "fields" : "words");
  const lore = when.kind === "player-speaks" ? "play"
    : station.kind !== "custom" && (when.kind === "called" || when.kind === "quiet") ? "card" : "own";
  const pool = typeof station.memoryPool === "string" && station.memoryPool ? station.memoryPool : undefined;
  const own = !pool && station.history === "own" ? true : undefined;
  const host = book.host;
  return tidy({
    id: book.id,
    name: station.name?.trim() ? station.name : book.name,
    when,
    // A scenario that is its own AI lives in itself; one placed somewhere says where.
    where: host === undefined ? book.id : host === UNPLACED || host === book.id ? null : host,
    run: station.kind === "custom" ? ("code" as const) : undefined,
    job: station.task,
    takes: station.takes,
    knows: tidy({
      lore: lore as WorldAi["knows"]["lore"],
      books: Array.isArray(station.sees?.lore) ? station.sees.lore : undefined,
      values: station.sees?.variables,
      recent: station.sees?.history,
      thread: station.sees?.ownThread,
      memory: orNothing({ pool, own, limit: station.historyLimit, onLeave: station.onClose, archiveNote: station.archivePrompt }),
      sources: Array.isArray(station.inputs) ? station.inputs.map(toSource) : undefined,
      pieces: station.pieces,
    }),
    // an empty list is a real answer (it may change none), so it is kept as it is
    changes: Array.isArray(station.writes?.variables) ? { values: station.writes.variables } : undefined,
    makes,
    returns: station.output,
    wordsTo: station.say,
    onFail: station.onError && orNothing({
      timeoutSec: station.onError.timeoutSec, retries: station.onError.retries,
      lines: station.onError.fallback, anyAllowed: station.onError.randomChoice,
    }),
    cooldownSec: station.cooldownSec,
    model: tidy({
      role: defaultAiRole({ when, makes }),
      pin: station.model, maxTokens: station.maxTokens, temperature: station.temperature,
    }),
  });
}

function stationOfAi(ai: WorldAi, book: Worldbook): ModuleStation {
  const kind = ai.run === "code" ? "custom" : ai.when.kind === "player-speaks" ? "narrator" : "worker";
  const sees: AiSees | undefined = orNothing({ variables: ai.knows.values, history: ai.knows.recent, ownThread: ai.knows.thread, lore: ai.knows.books });
  const onError: AiOnError | undefined = ai.onFail && orNothing({
    timeoutSec: ai.onFail.timeoutSec, retries: ai.onFail.retries, fallback: ai.onFail.lines, randomChoice: ai.onFail.anyAllowed,
  });
  return tidy({
    kind,
    // words and fields are said by the rest of the station; anything else an AI makes has to be named
    makes: ai.makes !== "words" && ai.makes !== "fields" ? ai.makes : undefined,
    model: ai.model.pin,
    inputs: ai.knows.sources?.map(toInput),
    history: ai.knows.memory?.own && !ai.knows.memory.pool ? ("own" as const) : undefined,
    historyLimit: ai.knows.memory?.limit,
    memoryPool: ai.knows.memory?.pool,
    onClose: ai.knows.memory?.onLeave,
    archivePrompt: ai.knows.memory?.archiveNote,
    trigger: kind === "worker" ? triggerOf(ai.when) : undefined,
    task: ai.job,
    name: ai.name !== book.name ? ai.name : undefined,
    takes: ai.takes,
    sees,
    writes: Array.isArray(ai.changes?.values) ? { variables: ai.changes.values } : undefined,
    pieces: ai.knows.pieces,
    output: ai.returns,
    say: ai.wordsTo,
    onError,
    cooldownSec: ai.cooldownSec,
    maxTokens: ai.model.maxTokens,
    temperature: ai.model.temperature,
    // A structured answer with no declared fields is the one thing `answer` still says.
    answer: ai.makes === "fields" && !ai.returns?.length ? ("json" as const) : undefined,
  } satisfies ModuleStation) as ModuleStation;
}

/** The AIs a card's `ais` list holds that this engine can read. One it cannot read is skipped; the card still opens. */
export function readAis(list: unknown): WorldAi[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: WorldAi[] = [];
  for (const item of list) {
    const parsed = worldAiSchema.safeParse(item);
    if (!parsed.success || seen.has(parsed.data.id)) continue;
    seen.add(parsed.data.id);
    out.push(parsed.data as WorldAi);
  }
  return out;
}

/**
 * The stored shape → the same card with every AI in `ais`.
 *
 * Works on anything that carries `worldbooks`: a card, or a pack. A pack has
 * no story AI of its own, so pass `{ story: false }` for one. A card that
 * already has `ais` is returned as it is.
 */
export function stationsToAis<T extends WithBooks>(card: T, opts: { story?: boolean } = {}): Lifted<T> {
  if (Array.isArray((card as { ais?: unknown }).ais)) return card as unknown as Lifted<T>;
  const ais: WorldAi[] = opts.story === false ? [] : [storyAi()];
  const books = card.worldbooks;
  if (!Array.isArray(books)) return { ...card, ais };
  const worldbooks = books.map((book) => {
    // "story" is the card's own AI; a module of that id keeps its station where it is.
    const station = book && typeof book === "object" && book.id !== STORY_AI ? stationOf(book) : null;
    if (!station) return book;
    ais.push(aiOf(book, station));
    const { station: _s, host: _h, runScoped: _r, runSummaryPrompt: _p, memorySubscriptions: _m, ...plain } = book;
    return plain as Worldbook;
  });
  return { ...card, worldbooks, ais };
}

/**
 * A card with `ais` → the shape cards are stored in today, for every reader
 * that still looks at `worldbooks[].station`. A card without `ais` is
 * returned as it is.
 *
 * The story AI has no stored form, so anything a card says about it is not
 * carried over; neither is a role the card chose itself. What an AI makes
 * beyond words and fields (a picture, speech) is kept on its station as
 * `makes`, so a turn can act on it. Readers that need the rest read `ais`.
 */
export function aisToStations<T extends WithBooks>(card: T): Lowered<T> {
  const list = (card as { ais?: unknown }).ais;
  if (!Array.isArray(list)) return card as Lowered<T>;
  const { ais: _ais, ...rest } = card as T & { ais?: unknown };
  const ais = readAis(list).filter((ai) => ai.id !== STORY_AI);
  const books = Array.isArray(card.worldbooks) ? [...card.worldbooks] : [];
  for (const ai of ais) {
    let at = books.findIndex((b) => b?.id === ai.id);
    if (at < 0) {
      // An AI with no module of its own yet gets an empty one to hold it.
      const order = books.reduce((max, b) => Math.max(max, b?.order ?? 0), -1) + 1;
      at = books.push({ id: ai.id, name: ai.name, activation: { mode: "always" }, order }) - 1;
    }
    const book = books[at]!;
    const host = ai.where === ai.id ? undefined : ai.where === null ? UNPLACED : ai.where;
    books[at] = tidy({ ...book, station: stationOfAi(ai, book), host });
  }
  const out = rest as Lowered<T>;
  if (books.length || Array.isArray(card.worldbooks)) out.worldbooks = books;
  return out;
}

/** 21 → 22: the card's AIs move from its modules into `ais`. Not run on load yet. */
export function migrateV21ToV22<T extends WithBooks>(card: T): Lifted<T> & { version: string } {
  return { ...stationsToAis(card), version: WORLD_AIS_VERSION };
}

function differences(a: unknown, b: unknown, path: string, out: string[]): void {
  if (a === b) return;
  const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
    a.forEach((item, i) => differences(item, b[i], `${path}[${i}]`, out));
  } else if (plain(a) && plain(b)) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) differences(a[key], b[key], path ? `${path}.${key}` : key, out);
  } else {
    out.push(path);
  }
}

/**
 * What a card would not get back unchanged from `aisToStations(stationsToAis(card))`,
 * as paths (`worldbooks[2].station.trigger`). Empty means the card stores
 * nothing the new shape cannot say. For checking stored cards before any of
 * them is saved in the new shape.
 */
export function aiRoundTripDiff(card: WithBooks): string[] {
  const json = <V>(value: V): V => JSON.parse(JSON.stringify(value ?? null)) as V;
  const before = json(card.worldbooks);
  const after = json(aisToStations(stationsToAis({ worldbooks: card.worldbooks })).worldbooks);
  const out: string[] = [];
  differences(before, after, "worldbooks", out);
  return out;
}
