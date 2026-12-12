import { checkConditions } from "../state/condition-evaluator.js";
import { computeActiveWorldbookIds } from "../lorebook/worldbook.js";
import { isAnyModule, resolveStation, workerModules } from "../lorebook/station.js";
import { loreFor } from "../lorebook/lore-for.js";
import type { ChatMessage } from "../prompts/prompt-builder.js";
import type { GameState, WorldDefinition, Worldbook } from "../types/index.js";
import type { RunRecord } from "./run-scopes.js";

/**
 * Worker stations: the AIs on a card that never speak to the player.
 *
 * A dungeon finishes; a chronicler reads what happened and writes three lines
 * for the next dungeon's narrator to open with. That chronicler is a module
 * like any other (its entries are its character, its inputs are what it may
 * look at) except that its turn is triggered by the game and not by a
 * player, and its answer becomes context instead of a reply.
 *
 * This is the part every host shares: which workers a turn wakes, why, and
 * what each is asked. A host makes the call and keeps what was written.
 */

/** Room for what a worker writes. */
export const MAX_WORKER_TOKENS = 900;

/** Why a worker ran, kept for the creator staring at an empty briefing. */
export type WorkerCause =
  | { on: "module-closed"; bookId: string; runIndex: number }
  | { on: "conditions" }
  | { on: "turns"; turn: number }
  | { on: "after"; bookId: string };

export const workerCauseText = (cause: WorkerCause): string =>
  cause.on === "module-closed"
    ? `module-closed:${cause.bookId}#${cause.runIndex}`
    : cause.on === "turns"
      ? `turns:${cause.turn}`
      : cause.on === "after"
        ? `after:${cause.bookId}`
        : "conditions";

/**
 * Which workers this transition should wake.
 *
 * Rising edge only, for the same reason a run opens once: a condition that is
 * true for ten turns is one event, not ten. `turns` fires on the multiple, so
 * "every 5" means turns 5, 10, 15 and nothing in between.
 */
export function dueWorkers(args: {
  worldDef: WorldDefinition;
  prevState: GameState;
  nextState: GameState;
  closedRecords: readonly RunRecord[];
  turnCount?: number;
  /** The module whose AI answered this turn, when one did. */
  answeredBy?: string | null;
}): Array<{ book: Worldbook; cause: WorkerCause }> {
  const books = args.worldDef.worldbooks;
  const workers = workerModules(books);
  if (workers.length === 0) return [];

  const prevActive = computeActiveWorldbookIds(books, args.prevState);
  const nextActive = computeActiveWorldbookIds(books, args.nextState);
  const due: Array<{ book: Worldbook; cause: WorkerCause }> = [];

  for (const book of workers) {
    // A worker's own activation is still its master switch: a chronicler that
    // belongs to chapter two should not write during chapter one.
    if (!nextActive.has(book.id)) continue;
    const trigger = resolveStation(book)?.trigger;
    if (!trigger) continue;

    if (trigger.on === "module-closed") {
      if (isAnyModule(trigger.from)) {
        // One chronicler for every dungeon: it runs once per module that
        // closed this turn, not once for the turn, because two dungeons
        // finishing together are two things to write up. `cause` names which,
        // so the worker's prompt is about that one.
        for (const record of args.closedRecords) {
          if (record.bookId === book.id) continue;
          due.push({ book, cause: { on: "module-closed", bookId: record.bookId, runIndex: record.runIndex } });
        }
        continue;
      }
      const hit = args.closedRecords.find((r) => r.bookId === trigger.from);
      if (hit) due.push({ book, cause: { on: "module-closed", bookId: hit.bookId, runIndex: hit.runIndex } });
      continue;
    }
    if (trigger.on === "conditions") {
      const was = checkConditions(args.prevState, trigger.conditions, trigger.conditionLogic ?? "all");
      const is = checkConditions(args.nextState, trigger.conditions, trigger.conditionLogic ?? "all");
      if (!was && is) due.push({ book, cause: { on: "conditions" } });
      continue;
    }
    if (trigger.on === "turns") {
      const turn = args.turnCount ?? 0;
      if (turn > 0 && turn % trigger.every === 0) due.push({ book, cause: { on: "turns", turn } });
      continue;
    }
    if (trigger.on === "after") {
      if (args.answeredBy && args.answeredBy === trigger.from) due.push({ book, cause: { on: "after", bookId: trigger.from } });
      continue;
    }
    // A worker whose activation just came on but has no trigger stays quiet:
    // "run when I say" is a trigger too, and it is the one the creator wrote.
    void prevActive;
  }
  return due;
}

/** The worker's own entries are its character; the creator's task is the job. */
export function buildWorkerPrompt(args: {
  worldName: string | null | undefined;
  book: Worldbook;
  persona: string;
  /** The lorebooks it was given by name (`workerLore`). Absent or empty: none, as a worker always had. */
  lore?: string;
  task: string;
  context: string;
  languageInstruction: string;
}): ChatMessage[] {
  return [
    {
      role: "system",
      content: [
        `You are a background module of an interactive-fiction card. You never address the player.`,
        `Your output is written into ANOTHER module's context, so write only what that module should know.`,
        args.persona ? `Who you are:\n${args.persona}` : "",
        args.lore ? `The story:\n${args.lore}` : "",
        `Your task: ${args.task}`,
        "Write plain prose. No headings, no lists, no JSON, no meta-commentary about being an AI.",
        "Do not invent events that are not in the material below.",
        args.languageInstruction,
      ]
        .filter(Boolean)
        .join("\n"),
    },
    {
      role: "user",
      content: `World: ${args.worldName ?? "(unnamed)"}\nModule: ${args.book.name}\n\nMaterial you may use:\n${args.context || "(nothing yet)"}`,
    },
  ];
}


/** A worker's own entries, joined: who it is. */
export function workerPersona(world: Pick<WorldDefinition, "entries">, bookId: string): string {
  return loreFor(world, null, { kind: "worker", bookId }).own;
}

/** The lorebooks a worker was given by name (`station.sees.lore`), joined. Empty when it names none. */
export function workerLore(world: Pick<WorldDefinition, "entries"> & Partial<Pick<WorldDefinition, "worldbooks" | "loreUiBindings">>, state: GameState | null, bookId: string): string {
  return loreFor(world, state, { kind: "worker", bookId }).card;
}
