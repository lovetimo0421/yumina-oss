import { and, asc, eq } from "drizzle-orm";
import {
  GameStateManager,
  migrateWorldDefinition,
  resolveLiveCanonOverlay,
  type GameState,
  type LiveCanonOverlay,
  type Variable,
  type WorldDefinition,
  type WorldEntry,
} from "@yumina/engine";
import {
  type LiveCanonEditableEntryDTO,
  type LiveCanonPayload,
  type LiveCanonSessionEntryDTO,
  type LiveCanonVariableDTO,
} from "@yumina/shared";
import { db } from "../../db/index.js";
import { playSessions, sessionLoreEntries, worlds } from "../../db/schema.js";
import { resolveSessionWorldSchema } from "../../lib/pending-edit.js";
import { redactSchemaFor } from "../../lib/sealed-entries.js";

export const LIVE_CANON_DISABLED_MESSAGE =
  "The author has disabled session lore editing. You can keep playing, but Lore Shift cannot change this story's variables or lore.";
export const LIVE_CANON_MAX_ROWS = 100;
export const LIVE_CANON_MAX_CONTENT = 4_000;
export const LIVE_CANON_MAX_TOTAL_CONTENT = 50_000;
/** A structured (json) variable, as the player edits it: one serialized value. */
export const LIVE_CANON_MAX_JSON = 100_000;

/** Session lore is plain text, never a second prompt/template language. */
export function isSafeLiveCanonContent(content: string): boolean {
  return !(/\{\{|\}\}|\[\s*var\s*:|<\s*\/?\s*yumina-/i.test(content));
}

export class LiveCanonError extends Error {
  constructor(
    public readonly code:
      | "AUTHOR_DISABLED_LIVE_CANON"
      | "EXTENSION_NOT_INSTALLED"
      | "LIVE_CANON_NOT_FOUND"
      | "LIVE_CANON_FORBIDDEN"
      | "LIVE_CANON_LIMIT"
      | "LIVE_CANON_CONFLICT",
    public readonly status: 400 | 403 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

export interface LiveCanonContext {
  sessionId: string;
  userId: string;
  worldId: string;
  worldCreatorId: string;
  allowAdditions: boolean;
  /** The author opened every story-state variable (except internal ones), not only the ticked ones. */
  allowAllState: boolean;
  state: Record<string, unknown>;
  worldDef: WorldDefinition;
}

function editableType(variable: Variable): boolean {
  return variable.type === "number" || variable.type === "string" || variable.type === "boolean" || variable.type === "json";
}

/** Internal variables never; otherwise the owner, a variable the author ticked, or every
 *  variable when the author opened all story state. */
/** Internal variables never, and formula variables never: the engine works
 *  those out from others after every change, so an edit would not stick. */
export function canEditLiveCanonVariable(variable: Variable, isWorldOwner: boolean, allowAllState = false): boolean {
  if (variable.internal || variable.formula?.trim() || !editableType(variable)) return false;
  return isWorldOwner || allowAllState || variable.liveCanonEditable === true;
}

function jsonShape(value: unknown): "array" | "object" | "other" {
  return Array.isArray(value) ? "array" : value !== null && typeof value === "object" ? "object" : "other";
}

/** A json variable keeps its outer shape (a list stays a list, a record a record), so
 *  the card's rules and interface still find what they expect, and stays bounded. */
export function checkLiveCanonJsonValue(variable: Variable, value: unknown, current: unknown): void {
  const shape = jsonShape(value);
  if (shape === "other") throw new LiveCanonError("LIVE_CANON_FORBIDDEN", 400, `Variable ${variable.id} must stay a list or a record`);
  const expected = jsonShape(current ?? variable.defaultValue);
  if (expected !== "other" && expected !== shape) {
    throw new LiveCanonError("LIVE_CANON_FORBIDDEN", 400, `Variable ${variable.id} must stay a ${expected === "array" ? "list" : "record"}`);
  }
  if (JSON.stringify(value).length > LIVE_CANON_MAX_JSON) {
    throw new LiveCanonError("LIVE_CANON_LIMIT", 400, `Variable ${variable.id} is too long`);
  }
}

export function canEditLiveCanonEntry(entry: WorldEntry): boolean {
  return (
    entry.sessionEditPolicy === "content"
    && !entry.sealed
    && (entry.role === "lore" || entry.role === "plot" || entry.role === "custom")
  );
}

/**
 * Cheap gate first: disabled cards do not fetch or migrate the schema and the
 * author-disabled reason intentionally wins over global install state.
 */
export async function loadLiveCanonContext(
  sessionId: string,
  userId: string,
): Promise<LiveCanonContext> {
  const [meta] = await db
    .select({
      sessionId: playSessions.id,
      worldId: worlds.id,
      worldCreatorId: worlds.creatorId,
      allowLiveCanon: worlds.allowLiveCanon,
      allowAdditions: worlds.allowLiveCanonAdditions,
      allowAllState: worlds.allowLiveCanonAllState,
    })
    .from(playSessions)
    .innerJoin(worlds, eq(playSessions.worldId, worlds.id))
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, userId)))
    .limit(1);

  if (!meta) throw new LiveCanonError("LIVE_CANON_NOT_FOUND", 404, "Session not found");
  if (!meta.allowLiveCanon) {
    throw new LiveCanonError("AUTHOR_DISABLED_LIVE_CANON", 403, LIVE_CANON_DISABLED_MESSAGE);
  }

  const [[world], [session]] = await Promise.all([
    db.select().from(worlds).where(eq(worlds.id, meta.worldId)).limit(1),
    db.select({ state: playSessions.state }).from(playSessions).where(and(
      eq(playSessions.id, sessionId),
      eq(playSessions.userId, userId),
    )).limit(1),
  ]);
  if (!world || !session) throw new LiveCanonError("LIVE_CANON_NOT_FOUND", 404, "Session or world not found");
  const schema = await resolveSessionWorldSchema(world, userId);
  const worldDef = migrateWorldDefinition(redactSchemaFor(world, schema, userId, "play") as WorldDefinition);

  return {
    sessionId: meta.sessionId,
    userId,
    worldId: meta.worldId,
    worldCreatorId: meta.worldCreatorId,
    allowAdditions: meta.allowAdditions,
    allowAllState: meta.allowAllState,
    state: session.state,
    worldDef,
  };
}

export async function assertLiveCanonWriteStillAllowed(
  sessionId: string,
  userId: string,
): Promise<void> {
  const [row] = await db
    .select({ allowLiveCanon: worlds.allowLiveCanon })
    .from(playSessions)
    .innerJoin(worlds, eq(playSessions.worldId, worlds.id))
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, userId)))
    .limit(1);
  if (!row) throw new LiveCanonError("LIVE_CANON_NOT_FOUND", 404, "Session not found");
  if (!row.allowLiveCanon) {
    throw new LiveCanonError("AUTHOR_DISABLED_LIVE_CANON", 403, LIVE_CANON_DISABLED_MESSAGE);
  }
}

export async function buildLiveCanonPayload(ctx: LiveCanonContext): Promise<LiveCanonPayload> {
  const rows = await db
    .select()
    .from(sessionLoreEntries)
    .where(eq(sessionLoreEntries.sessionId, ctx.sessionId))
    .orderBy(asc(sessionLoreEntries.createdAt));
  const isWorldOwner = ctx.worldCreatorId === ctx.userId;
  const values = ((ctx.state as Partial<GameState>).variables ?? {}) as Record<string, unknown>;

  const variables: LiveCanonVariableDTO[] = ctx.worldDef.variables
    .filter((variable) => canEditLiveCanonVariable(variable, isWorldOwner, ctx.allowAllState))
    .map((variable) => ({
      id: variable.id,
      name: variable.name,
      type: variable.type as LiveCanonVariableDTO["type"],
      value: (values[variable.id] ?? variable.defaultValue) as LiveCanonVariableDTO["value"],
      ...(variable.min !== undefined ? { min: variable.min } : {}),
      ...(variable.max !== undefined ? { max: variable.max } : {}),
      ...(variable.type === "string" && variable.options?.length ? { options: variable.options } : {}),
      ...(variable.type === "boolean" && variable.onceTrue && (values[variable.id] ?? variable.defaultValue) === true ? { locked: true } : {}),
      ...(variable.type === "json" && variable.fields?.some((field) => field.label)
        ? { labels: Object.fromEntries(variable.fields.filter((field) => field.label).map((field) => [field.path, field.label!])) }
        : {}),
    }));

  const overrides = new Map(
    rows
      .filter((row) => row.kind === "override" && row.baseEntryId)
      .map((row) => [row.baseEntryId!, row]),
  );
  const editableEntries: LiveCanonEditableEntryDTO[] = ctx.worldDef.entries
    .filter(canEditLiveCanonEntry)
    .slice(0, LIVE_CANON_MAX_ROWS)
    .map((entry) => {
      const override = overrides.get(entry.id);
      return {
        id: entry.id,
        name: entry.name,
        content: entry.content,
        overrideId: override?.id ?? null,
        overrideContent: override?.content ?? null,
      };
    });
  const sessionEntries: LiveCanonSessionEntryDTO[] = rows
    .filter((row) => row.kind === "created")
    .map((row) => ({
      id: row.id,
      name: row.name ?? "Session lore",
      content: row.content,
      enabled: row.enabled,
      alwaysSend: row.alwaysSend,
      keywords: row.keywords,
      matchWholeWords: row.matchWholeWords,
    }));

  return { additionsAllowed: ctx.allowAdditions, variables, editableEntries, sessionEntries };
}

export function applyLiveCanonStateUpdates(
  ctx: LiveCanonContext,
  currentState: Record<string, unknown>,
  updates: Record<string, LiveCanonVariableDTO["value"]>,
): GameState {
  const isWorldOwner = ctx.worldCreatorId === ctx.userId;
  const currentValues = ((currentState as Partial<GameState>).variables ?? {}) as Record<string, unknown>;
  const byId = new Map(ctx.worldDef.variables.map((variable) => [variable.id, variable]));
  const manager = new GameStateManager(ctx.worldDef, currentState as unknown as GameState);

  for (const [id, value] of Object.entries(updates)) {
    const variable = byId.get(id);
    if (!variable || !canEditLiveCanonVariable(variable, isWorldOwner, ctx.allowAllState)) {
      throw new LiveCanonError("LIVE_CANON_FORBIDDEN", 403, `Variable ${id} is not editable through Lore Shift`);
    }
    if (variable.type === "json") {
      checkLiveCanonJsonValue(variable, value, currentValues[id]);
      manager.set(id, value as never);
      continue;
    }
    if (typeof value !== variable.type) {
      throw new LiveCanonError("LIVE_CANON_FORBIDDEN", 400, `Variable ${id} has the wrong value type`);
    }
    if (typeof value === "string" && value.trim().length > 500) {
      throw new LiveCanonError("LIVE_CANON_LIMIT", 400, `Variable ${id} is too long`);
    }
    // The author's own limits hold here too: a fixed list of words, and a
    // flag that stays on once it is on. (Number ranges are clamped by the engine.)
    if (typeof value === "string" && variable.options?.length && !variable.options.includes(value.trim())) {
      throw new LiveCanonError("LIVE_CANON_FORBIDDEN", 400, `Variable ${id} must be one of the author's options`);
    }
    if (variable.type === "boolean" && variable.onceTrue && (currentValues[id] ?? variable.defaultValue) === true && value !== true) {
      throw new LiveCanonError("LIVE_CANON_FORBIDDEN", 400, `Variable ${id} stays on once it is on`);
    }
    manager.set(id, typeof value === "string" ? value.trim() : value);
  }
  return manager.getSnapshot();
}

export async function assertLoreCapacity(
  sessionId: string,
  replacement?: { id?: string; content: string },
): Promise<void> {
  const rows = await db
    .select({ id: sessionLoreEntries.id, content: sessionLoreEntries.content })
    .from(sessionLoreEntries)
    .where(eq(sessionLoreEntries.sessionId, sessionId));
  assertLoreCapacityForRows(rows, replacement);
}

export function assertLoreCapacityForRows(
  rows: Array<{ id: string; content: string }>,
  replacement?: { id?: string; content: string },
): void {
  const isNew = !replacement?.id || !rows.some((row) => row.id === replacement.id);
  if (isNew && rows.length >= LIVE_CANON_MAX_ROWS) {
    throw new LiveCanonError("LIVE_CANON_LIMIT", 400, `Lore Shift supports at most ${LIVE_CANON_MAX_ROWS} session lore entries`);
  }
  const total = rows.reduce(
    (sum, row) => sum + (row.id === replacement?.id ? 0 : row.content.length),
    replacement?.content.length ?? 0,
  );
  if (total > LIVE_CANON_MAX_TOTAL_CONTENT) {
    throw new LiveCanonError("LIVE_CANON_LIMIT", 400, "Lore Shift session lore is too large");
  }
}

/** Re-check the DB gate and resolve only bounded, currently authorized rows. */
export async function resolveLiveCanonWorldForTurn(
  worldDef: WorldDefinition,
  sessionId: string,
  userId: string,
): Promise<WorldDefinition> {
  const [availability] = await db
    .select({
      allowLiveCanon: worlds.allowLiveCanon,
      allowAdditions: worlds.allowLiveCanonAdditions,
    })
    .from(playSessions)
    .innerJoin(worlds, eq(playSessions.worldId, worlds.id))
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, userId)))
    .limit(1);
  if (!availability?.allowLiveCanon) return worldDef;

  const rows = await db
    .select()
    .from(sessionLoreEntries)
    .where(eq(sessionLoreEntries.sessionId, sessionId))
    .orderBy(asc(sessionLoreEntries.createdAt))
    .limit(LIVE_CANON_MAX_ROWS);
  let used = 0;
  const bounded = rows.filter((row) => {
    if (row.content.length > LIVE_CANON_MAX_CONTENT) return false;
    used += row.content.length;
    return used <= LIVE_CANON_MAX_TOTAL_CONTENT;
  });
  const overlay: LiveCanonOverlay = {
    basePatches: bounded
      .filter((row) => row.kind === "override" && row.baseEntryId)
      .map((row) => ({ baseEntryId: row.baseEntryId!, content: row.content })),
    createdEntries: availability.allowAdditions
      ? bounded.filter((row) => row.kind === "created").map((row) => ({
          id: row.id,
          name: row.name ?? "Session lore",
          content: row.content,
          enabled: row.enabled,
          alwaysSend: row.alwaysSend,
          keywords: row.keywords,
          matchWholeWords: row.matchWholeWords,
        }))
      : [],
  };
  return resolveLiveCanonOverlay(worldDef, overlay);
}
