/**
 * Which lore an AI is handed, for every kind of AI, in one place.
 *
 * Each path used to pick its own entries where it built its prompt: the story
 * AI through the active-situation filter, a later voice in a room, a voice
 * that speaks up in a silence, an AI the card calls by name, a worker behind
 * the scenes, and a raw side call the card's code makes. They are gathered
 * here unchanged, so that what an AI knows is one rule to read and, later,
 * one rule to change. Nothing here alters what any of them receives.
 */
import type { GameState, WorldDefinition, WorldEntry } from "../types/index.js";
import { sendsEveryTurn } from "./entry-triggers.js";
import { filterEntriesByActiveWorldbooks } from "./worldbook.js";

/** An AI's own entries (who it is), in characters. */
export const OWN_LORE_CHARS = 6000;
/** The card's always-sent entries (whose story it is), in characters. */
export const CARD_LORE_CHARS = 4000;
/** The entries of the situation a room of voices stands in, in characters. */
export const PLACE_LORE_CHARS = 3000;
/** A worker's own entries: it is handed nothing else, so it gets more room. */
export const WORKER_LORE_CHARS = 8000;
/** The lorebooks an AI was given by name (`station.sees.lore`), all of them together, in characters. */
export const CHOSEN_LORE_CHARS = 8000;
/** In `sees.lore`: the card's own lore, the entries that belong to no situation. */
export const CARD_LOREBOOK = "card";

type LoreWorld = Pick<WorldDefinition, "entries"> & Partial<Pick<WorldDefinition, "worldbooks" | "loreUiBindings">>;

/** Who is asking. */
export type LoreAsker =
  /** The story AI (the card's narrator, or the situation's first voice): entries still to be keyword-matched. */
  | { kind: "story"; entries?: WorldEntry[] }
  // voice, quiet, called and worker: an AI whose station names lorebooks (`sees.lore`) gets those in
  // place of the card's lore (and a worker, which had none, gets them too). See `chosenLore`.
  /** A later voice in a room of several: itself, the card, and the place the room is in ("card" for none). */
  | { kind: "voice"; bookId: string; roomId: string }
  /** A voice that speaks up in a silence, or one called from the screen that way: itself and the card. */
  | { kind: "quiet"; bookId: string }
  /** An AI the card calls by name: itself and the card. */
  | { kind: "called"; bookId: string }
  /** A worker behind the scenes: itself only. */
  | { kind: "worker"; bookId: string }
  /** A raw side call from the card's code: the card's entries plus the situations it names, before matching. */
  | { kind: "completion"; worldbookIds?: readonly string[] };

/** Entries for a path that goes on to match keywords and budget tokens itself. */
export interface LoreEntries { entries: WorldEntry[] }
/** Joined text for a path that writes its lore straight into its system prompt. */
export interface LoreText { own: string; card: string; place: string }

/** One situation's entries, joined: who an AI is, or where a room stands. */
function ownText(world: LoreWorld, bookId: string, cap: number): string {
  return (world.entries ?? [])
    .filter((e) => e.worldbookId === bookId && e.enabled !== false && e.role !== "greeting")
    .map((e) => e.content)
    .filter(Boolean)
    .join("\n\n")
    .slice(0, cap);
}

/** The card's own always-sent entries, joined: never another situation's lore. */
function cardText(world: LoreWorld, state: GameState): string {
  return (world.entries ?? [])
    .filter((e) => !e.worldbookId && e.role !== "greeting" && sendsEveryTurn(e, state.ruleState?.toggledEntries, world.loreUiBindings, state))
    .map((e) => e.content)
    .filter(Boolean)
    .join("\n\n")
    .slice(0, CARD_LORE_CHARS);
}

/**
 * The lorebooks an AI was given by name, joined, or `null` when it names none
 * and so keeps what its kind of AI has always had.
 *
 * `station.sees.lore` lists lorebook ids in the order they are sent: "card" is
 * the card's own always-sent lore (cut as it always is), any other id a
 * situation's entries (cut like a place's). The AI's own entries are not in
 * here: it has them already. An id that names nothing is skipped. With more
 * than one lorebook each situation's text sits under its name, so the model
 * can tell them apart; the card's own has no heading, as it never had one.
 * An empty list is a real answer: its own entries and nothing else.
 */
export function chosenLore(world: LoreWorld, state: GameState | null, bookId: string): string | null {
  const books = world.worldbooks ?? [];
  const named = books.find((b) => b.id === bookId)?.station?.sees?.lore;
  if (!Array.isArray(named)) return null;
  const ids = [...new Set(named)].filter((id) => id !== bookId && (id === CARD_LOREBOOK || books.some((b) => b.id === id)));
  const parts = ids
    .map((id) => {
      if (id === CARD_LOREBOOK) return cardText(world, state ?? ({ variables: {} } as GameState));
      const text = ownText(world, id, PLACE_LORE_CHARS);
      return text && ids.length > 1 ? `${books.find((b) => b.id === id)!.name}:\n${text}` : text;
    })
    .filter(Boolean);
  return parts.join("\n\n").slice(0, CHOSEN_LORE_CHARS);
}

export function loreFor(world: LoreWorld, state: GameState, who: Extract<LoreAsker, { kind: "story" | "completion" }>): LoreEntries;
export function loreFor(world: LoreWorld, state: GameState | null, who: Extract<LoreAsker, { kind: "worker" }>): LoreText;
export function loreFor(world: LoreWorld, state: GameState, who: Extract<LoreAsker, { kind: "voice" | "quiet" | "called" }>): LoreText;
export function loreFor(world: LoreWorld, state: GameState | null, who: LoreAsker): LoreEntries | LoreText {
  switch (who.kind) {
    case "story":
      return { entries: filterEntriesByActiveWorldbooks(who.entries ?? world.entries ?? [], world.worldbooks, state!) };
    case "completion": {
      // The named situations narrow the pool before activation, conditions and
      // keyword matching. The card's own entries have no situation and stay.
      const toggles = state!.ruleState?.toggledEntries ?? {};
      const allowed = who.worldbookIds === undefined ? undefined : new Set(who.worldbookIds);
      return {
        entries: (world.entries ?? [])
          .filter((e) => allowed === undefined || !e.worldbookId || allowed.has(e.worldbookId))
          .filter((e) => toggles[e.id] !== false)
          .map((e) => ({ ...e, enabled: toggles[e.id] ?? e.enabled })),
      };
    }
    case "voice":
      return {
        own: ownText(world, who.bookId, OWN_LORE_CHARS),
        card: chosenLore(world, state, who.bookId) ?? cardText(world, state!),
        place: who.roomId !== "card" ? ownText(world, who.roomId, PLACE_LORE_CHARS) : "",
      };
    case "quiet":
    case "called":
      return { own: ownText(world, who.bookId, OWN_LORE_CHARS), card: chosenLore(world, state, who.bookId) ?? cardText(world, state!), place: "" };
    case "worker":
      return { own: ownText(world, who.bookId, WORKER_LORE_CHARS), card: chosenLore(world, state, who.bookId) ?? "", place: "" };
  }
}
