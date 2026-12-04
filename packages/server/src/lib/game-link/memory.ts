import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, readOwn } from "../../db/index.js";
import { gameMemory } from "../../db/schema.js";
import { actionUsage, type GameRecap } from "@yumina/engine";
import type { ActionResult, ProposedAction } from "./manifest.js";

/**
 * A save's memory as a chain (db/schema.ts gameMemory). The game holds only
 * the newest entry's id, in its own save file. Every read starts from that
 * head, so what a character remembers is always what happened in the save
 * the player loaded.
 */

/** One turn as it is stored and handed back. */
export interface TurnRecord {
  id: string;
  character: string;
  conversationId: string;
  period: string | null;
  createdAt: Date;
  /** What the player said (or the game's [stage direction]), as the game sent it. */
  user: string;
  /** The game's reports on earlier actions, said to the character before `user`. */
  stage?: string;
  reply: string;
  choices: string[];
  outputs: Record<string, number | string | boolean>;
  action: ProposedAction | null;
  /** What the game reported about earlier turns' actions, on this turn. */
  results: ActionResult[];
  /** Engine state after the turn (variables, turn count), for the next turn of this character. */
  state: Record<string, unknown> | null;
  /** The card the turn ran (hub id, or a hash of an inline card). */
  card: string;
  /** What the character remembers of turns no longer sent word for word, as of this turn (engine game/recap.ts). Carried turn to turn. */
  recap?: GameRecap;
  /** What the game sent beside the words, the model and the charge: the developer console's turn log. */
  request?: TurnRequestLog;
}

export interface TurnRequestLog {
  inputs?: Record<string, unknown>;
  allow?: unknown[];
  blocked?: Record<string, string>;
  /** The manifest's actions this turn didn't offer, and why (a condition not met, a limit used up, the game's allow/blocked). */
  notOffered?: { id: string; code: string; reason: string }[];
  model: string;
  cost: number;
  /** The inputs were too big to keep. */
  truncated?: boolean;
}

/** Kept per turn for the log; inputs past this are dropped (the rest is small). */
export const MAX_REQUEST_LOG_BYTES = 8 * 1024;

export function requestLog(
  req: { inputs?: Record<string, unknown>; allow?: unknown[]; blocked?: Record<string, string> }, model: string, cost: number,
  notOffered: { id: string; code: string; reason: string }[] = [],
): TurnRequestLog {
  const log: TurnRequestLog = {
    ...(req.inputs ? { inputs: req.inputs } : {}), ...(req.allow ? { allow: req.allow } : {}), ...(req.blocked ? { blocked: req.blocked } : {}),
    ...(notOffered.length ? { notOffered: notOffered.map(({ id, code, reason }) => ({ id, code, reason })) } : {}), model, cost,
  };
  if (Buffer.byteLength(JSON.stringify(log)) <= MAX_REQUEST_LOG_BYTES) return log;
  const { inputs: _dropped, ...rest } = log;
  return { ...rest, truncated: true };
}

export interface HeadInfo {
  id: string;
  charHeads: Record<string, string>;
}

export class MemoryError extends Error {
  constructor(public code: "unknown_head" | "too_many_characters", message: string) { super(message); }
}

export interface LedgerEntry {
  id: string;
  conversationId: string;
  period: string | null;
  action: TurnRecord["action"];
  results: ActionResult[];
}

/** A character's actions and reported results in this save, newest first, far enough back for any period. */
export async function readActionLedger(userId: string, clientId: string, head: HeadInfo | null, character: string, limit = LEDGER_READ_LIMIT): Promise<LedgerEntry[]> {
  const start = head?.charHeads[character];
  if (!start) return [];
  const rows = await (await readOwn(userId)).execute(sql`
    WITH RECURSIVE walk AS (
      SELECT g.id, g.char_prev_id, g.conversation_id, g.period, g.data->'action' AS action, g.data->'results' AS results, 1 AS depth
        FROM game_memory g WHERE g.id = ${start} AND g.user_id = ${userId} AND g.client_id = ${clientId}
      UNION ALL
      SELECT g.id, g.char_prev_id, g.conversation_id, g.period, g.data->'action', g.data->'results', w.depth + 1
        FROM game_memory g JOIN walk w ON g.id = w.char_prev_id
        WHERE w.depth < ${limit} AND g.user_id = ${userId} AND g.client_id = ${clientId}
    )
    SELECT id, conversation_id, period, action, results FROM walk ORDER BY depth`);
  const list = (rows as unknown as { rows?: Record<string, unknown>[] }).rows ?? (rows as unknown as Record<string, unknown>[]);
  return list.map((r) => ({
    id: r.id as string, conversationId: r.conversation_id as string, period: (r.period ?? null) as string | null,
    action: (r.action ?? null) as TurnRecord["action"], results: Array.isArray(r.results) ? r.results as ActionResult[] : [],
  }));
}

/** How far back a character's chain is read for the prompt and the memory page. */
export const CHAIN_READ_LIMIT = 120;
/** How far back actions are counted for limits (only the action and results are read). */
export const LEDGER_READ_LIMIT = 2000;
/** Characters one save can hold memories for. */
export const MAX_CHARACTERS_PER_SAVE = 500;
/** Engine state kept per turn; a bigger one is not carried to the next turn. */
export const MAX_STATE_BYTES = 64 * 1024;

function isRecap(v: unknown): v is GameRecap {
  const r = v as Partial<GameRecap> | null;
  return !!r && typeof r === "object" && typeof r.text === "string" && typeof r.through === "string" && typeof r.turns === "number";
}
function toRecord(row: typeof gameMemory.$inferSelect): TurnRecord {
  const d = row.data as Record<string, unknown>;
  return {
    id: row.id, character: row.character, conversationId: row.conversationId, period: row.period, createdAt: row.createdAt,
    user: String(d.user ?? ""), stage: typeof d.stage === "string" ? d.stage : undefined, reply: String(d.reply ?? ""),
    choices: Array.isArray(d.choices) ? d.choices as string[] : [],
    outputs: (d.outputs ?? {}) as TurnRecord["outputs"],
    action: (d.action ?? null) as ProposedAction | null,
    results: Array.isArray(d.results) ? d.results as ActionResult[] : [],
    state: (d.state ?? null) as Record<string, unknown> | null,
    card: String(d.card ?? ""),
    ...(isRecap(d.recap) ? { recap: d.recap } : {}),
    ...(d.request && typeof d.request === "object" ? { request: d.request as TurnRequestLog } : {}),
  };
}

/** The head the game sent, checked to be this player's and this game's. null head: a new save. */
export async function readHead(userId: string, clientId: string, head: string | null | undefined): Promise<HeadInfo | null> {
  if (!head) return null;
  const [row] = await (await readOwn(userId)).select({ id: gameMemory.id, charHeads: gameMemory.charHeads })
    .from(gameMemory)
    .where(and(eq(gameMemory.id, head), eq(gameMemory.userId, userId), eq(gameMemory.clientId, clientId)))
    .limit(1);
  if (!row) throw new MemoryError("unknown_head", "This save's memory is not on this Yumina account. Start from no head, or sign in with the account that played it.");
  return { id: row.id, charHeads: row.charHeads ?? {} };
}

/** A character's turns in this save, newest first, at most `limit`. */
export async function readCharacterChain(userId: string, clientId: string, head: HeadInfo | null, character: string, limit = CHAIN_READ_LIMIT): Promise<TurnRecord[]> {
  const start = head?.charHeads[character];
  if (!start) return [];
  // One round trip: walk char_prev_id from the character's newest entry.
  const rows = await (await readOwn(userId)).execute(sql`
    WITH RECURSIVE walk AS (
      SELECT g.*, 1 AS depth FROM game_memory g
        WHERE g.id = ${start} AND g.user_id = ${userId} AND g.client_id = ${clientId}
      UNION ALL
      SELECT g.*, w.depth + 1 FROM game_memory g JOIN walk w ON g.id = w.char_prev_id
        WHERE w.depth < ${limit} AND g.user_id = ${userId} AND g.client_id = ${clientId}
    )
    SELECT id, user_id, client_id, prev_id, character, char_prev_id, char_heads, conversation_id, period, data, created_at
      FROM walk ORDER BY depth`);
  const list = (rows as unknown as { rows?: Record<string, unknown>[] }).rows ?? (rows as unknown as Record<string, unknown>[]);
  return list.map((r) => toRecord({
    id: r.id as string, userId: r.user_id as string, clientId: r.client_id as string, prevId: (r.prev_id ?? null) as string | null,
    character: r.character as string, charPrevId: (r.char_prev_id ?? null) as string | null,
    charHeads: (r.char_heads ?? {}) as Record<string, string>, conversationId: r.conversation_id as string,
    period: (r.period ?? null) as string | null, data: r.data as Record<string, unknown>,
    createdAt: r.created_at instanceof Date ? r.created_at : new Date(String(r.created_at)),
  }));
}

// Counting used actions needs no database: it lives in the engine (game/turn.ts).
export { actionUsage };

export interface AppendTurn {
  userId: string;
  clientId: string;
  head: HeadInfo | null;
  character: string;
  conversationId: string;
  period: string | null;
  record: Omit<TurnRecord, "id" | "character" | "conversationId" | "period" | "createdAt">;
}

/** Appends a turn after `head` and returns the new head the game should save. */
export async function appendTurn(input: AppendTurn): Promise<string> {
  const id = randomUUID();
  const charHeads = { ...(input.head?.charHeads ?? {}), [input.character]: id };
  if (Object.keys(charHeads).length > MAX_CHARACTERS_PER_SAVE) {
    throw new MemoryError("too_many_characters", `A save can keep memories for at most ${MAX_CHARACTERS_PER_SAVE} characters.`);
  }
  const record = Buffer.byteLength(JSON.stringify(input.record.state ?? null)) > MAX_STATE_BYTES
    ? { ...input.record, state: null } // the next turn starts the character's engine state fresh
    : input.record;
  await db.insert(gameMemory).values({
    id, userId: input.userId, clientId: input.clientId,
    prevId: input.head?.id ?? null,
    character: input.character,
    charPrevId: input.head?.charHeads[input.character] ?? null,
    charHeads, conversationId: input.conversationId, period: input.period,
    data: record as unknown as Record<string, unknown>,
  });
  return id;
}
