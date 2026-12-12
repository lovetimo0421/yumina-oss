/**
 * What a card remembers, as one list.
 *
 * A card keeps what happened in several places, each made by a different
 * field: the conversation itself; a memory a scenario's own AI keeps to itself
 * or shares with others in a pool (`station.history: "own"`, `memoryPool`);
 * the thread an AI the card calls keeps of its own earlier calls
 * (`sees.ownThread`); and the notes an AI behind the scenes writes for others
 * to read (`inputs` of kind `worker`). They were readable only field by field.
 * This gathers them, with who reads and who writes each, so the editor and
 * anything else can show a card's memories without knowing the fields.
 *
 * A read model: it changes nothing a turn does, stores nothing and needs no
 * state. The card may name a memory (`memories`); it cannot make or remove one
 * here, since each exists because a field above says so.
 */
import type { Worldbook, WorldDefinition } from "../types/index.js";
import { CARD_AI, isAnyModule, resolveInputs, resolveStation, type ResolvedStation } from "../lorebook/station.js";

export type CardMemoryKind = "conversation" | "pool" | "thread" | "notes";

export interface CardMemory {
  /** `conversation`; a pool's id exactly as a turn keys it (`station.memoryPool`, or `pool-<id>` for a memory of one's own); `thread:<AI id>`; `notes:<AI id>`. */
  id: string;
  kind: CardMemoryKind;
  /** The card's name for it (`memories`), or the default below. */
  name: string;
  note?: string;
  /** `card`, or the id of the one scenario it belongs to. */
  where: string;
  /** AI ids (`core` is the card's own story AI), in the card's order. */
  readers: string[];
  writers: string[];
}

/** The conversation's id: there is one per card. */
export const CONVERSATION_MEMORY = "conversation";
export const threadMemoryId = (aiId: string): string => `thread:${aiId}`;
export const notesMemoryId = (aiId: string): string => `notes:${aiId}`;

/**
 * Default names, in English. They are data for a screen that has nothing
 * better: the app is to localise by `kind` (and the scenario's or AI's own
 * name) once it draws these, and a name the card declares always wins.
 */
export const MEMORY_DEFAULT_NAMES = {
  conversation: "The conversation",
  pool: (scenarioName: string) => `${scenarioName}'s memory`,
  thread: (aiName: string) => `${aiName}'s thread`,
  notes: (aiName: string) => `${aiName}'s notes`,
} as const;

type MemoryWorld = Partial<Pick<WorldDefinition, "worldbooks" | "memories">>;
type Ai = { book: Worldbook; station: ResolvedStation };

/** Triggers that run an AI through a call or a silence, not behind the scenes: it writes no notes. */
const CALLED_TRIGGERS: ReadonlySet<string> = new Set(["ui", "quiet"]);

const aiName = (book: Worldbook): string => book.station?.name?.trim() || book.name;

export function memoriesOf(world: MemoryWorld): CardMemory[] {
  const books = Array.isArray(world.worldbooks) ? world.worldbooks : [];
  const byId = new Map(books.map((book) => [book.id, book]));
  // An AI that can never be in play remembers nothing: switched off, put
  // nowhere, or put inside something that is not a scenario. The same rule a
  // turn applies (lorebook/worldbook.ts computeActiveWorldbookIds).
  const canPlay = (book: Worldbook): boolean => {
    if (book.enabled === false) return false;
    if (book.host === undefined || book.host === "card") return true;
    const place = byId.get(book.host);
    return !!place && place.host === undefined && place.enabled !== false;
  };
  const ais: Ai[] = [];
  for (const book of books) {
    const station = resolveStation(book);
    if (station && canPlay(book)) ais.push({ book, station });
  }
  const placeOf = (book: Worldbook): string => (book.host === undefined ? book.id : book.host);
  const inOrder = (ids: Iterable<string>): string[] => {
    const wanted = new Set(ids);
    return [...(wanted.has(CARD_AI) ? [CARD_AI] : []), ...books.filter((book) => wanted.has(book.id)).map((book) => book.id)];
  };

  const narrators = ais.filter((ai) => ai.station.kind === "narrator");
  const shared = narrators.filter((ai) => ai.station.memoryPool === null);
  const poolOf = new Map<string, string>();
  for (const ai of narrators) if (ai.station.memoryPool !== null) poolOf.set(ai.book.id, ai.station.memoryPool);
  const pools = [...new Set(poolOf.values())];
  const background = ais.filter((ai) => ai.station.kind === "worker" && !!ai.station.trigger && !CALLED_TRIGGERS.has(ai.station.trigger.on));

  // Who reads what through a wire (`station.inputs`), dead wiring dropped the way a turn drops it.
  const conversationReaders = new Set<string>([CARD_AI, ...shared.map((ai) => ai.book.id)]);
  const poolReaders = new Map(pools.map((pool) => [pool, new Set<string>()]));
  const notesReaders = new Map(background.map((ai) => [ai.book.id, new Set<string>()]));
  for (const { book, station } of ais) {
    if ((station.sees?.history ?? 0) > 0) conversationReaders.add(book.id);
    // A voice that speaks up in a silence reads the latest of the story whatever it is wired to (room/quiet.ts).
    if (station.kind === "worker" && station.trigger?.on === "quiet") conversationReaders.add(book.id);
    for (const input of resolveInputs(book, books)) {
      if (input.kind === "worker") {
        for (const [writer, readers] of notesReaders) {
          if (writer !== book.id && (input.from === writer || isAnyModule(input.from))) readers.add(book.id);
        }
        continue;
      }
      if (input.kind !== "memory" && input.kind !== "transcript") continue;
      if (isAnyModule(input.from)) {
        // "Whichever one it was": every memory a scenario's AI archives.
        for (const readers of poolReaders.values()) readers.add(book.id);
        if (shared.some((ai) => ai.book.id !== book.id && ai.station.onClose === "archive")) conversationReaders.add(book.id);
        continue;
      }
      if (input.from === CARD_AI) {
        // The card's own words reach only an AI behind the scenes; a narrator has them already (room/run-scopes.ts).
        if (input.kind === "transcript" && station.kind === "worker") conversationReaders.add(book.id);
        continue;
      }
      const pool = poolOf.get(input.from);
      if (pool) poolReaders.get(pool)!.add(book.id);
      else conversationReaders.add(book.id); // what a scenario outside any pool said is part of the conversation
    }
  }

  const named = new Map((world.memories ?? []).map((memory) => [memory.id, memory]));
  const out: CardMemory[] = [];
  const add = (memory: Omit<CardMemory, "note">) => {
    const given = named.get(memory.id);
    out.push({ ...memory, ...(given?.name ? { name: given.name } : {}), ...(given?.note ? { note: given.note } : {}) });
  };

  add({
    id: CONVERSATION_MEMORY, kind: "conversation", name: MEMORY_DEFAULT_NAMES.conversation, where: "card",
    readers: inOrder(conversationReaders), writers: inOrder([CARD_AI, ...shared.map((ai) => ai.book.id)]),
  });
  for (const pool of pools) {
    const members = narrators.filter((ai) => ai.station.memoryPool === pool).map((ai) => ai.book);
    const places = new Set(members.map(placeOf));
    const where = places.size === 1 && !places.has("card") ? [...places][0]! : "card";
    add({
      id: pool, kind: "pool", name: where === "card" ? pool : MEMORY_DEFAULT_NAMES.pool(byId.get(where)?.name ?? where), where,
      readers: inOrder([...members.map((book) => book.id), ...poolReaders.get(pool)!]), writers: inOrder(members.map((book) => book.id)),
    });
  }
  for (const { book, station } of ais) {
    if (!station.sees?.ownThread) continue;
    add({ id: threadMemoryId(book.id), kind: "thread", name: MEMORY_DEFAULT_NAMES.thread(aiName(book)), where: placeOf(book), readers: [book.id], writers: [book.id] });
  }
  for (const { book } of background) {
    add({ id: notesMemoryId(book.id), kind: "notes", name: MEMORY_DEFAULT_NAMES.notes(aiName(book)), where: placeOf(book), readers: inOrder(notesReaders.get(book.id)!), writers: [book.id] });
  }
  return out;
}
