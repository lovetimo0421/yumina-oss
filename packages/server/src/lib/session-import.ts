import { and, eq } from "drizzle-orm";
import { normalizeGameState } from "./game-state.js";
import { getBlockStatus } from "./blocks.js";
import { isActiveWorldTester } from "./world-testers.js";
import { viewerCanEditSql } from "./working-copy.js";
import { worldLive } from "./world-trash.js";
import { worldRowColumns } from "./world-columns.js";
import { db } from "../db/index.js";
import { user, worlds } from "../db/schema.js";
import type { SessionTransfer } from "@yumina/shared";

/**
 * Importing a session file.
 *
 * The file carries somebody's transcript and the state it ended on. Importing
 * it never resumes their session: the importer gets a NEW session of their own,
 * seeded with those messages and that state. Nothing about the original is
 * read, written or locked, and two people importing the same file end up with
 * two sessions that know nothing about each other.
 *
 * The one thing the file does NOT get to decide is whether the importer may
 * play the card. That is checked here against the server's own copy of the
 * world, exactly as starting a fresh session would: a card they cannot open is
 * a card they cannot import into.
 */

export type ImportRefusal =
  | { code: "WORLD_NOT_FOUND"; status: 404 }
  | { code: "WORLD_UNAVAILABLE"; status: 403 }
  | { code: "LIMITED_CONTENT_ONLY"; status: 403 };

/**
 * The card the file names, if this viewer may play it. Mirrors the access
 * rules of POST /api/sessions: live card, published or the viewer's own (or
 * one they edit, or are a tester on), content level honoured, blocks honoured.
 */
type WorldRow = Awaited<ReturnType<typeof selectWorldRows>>[number]["world"];

function selectWorldRows(viewerId: string, worldId: string) {
  return db
    .select({ world: worldRowColumns, viewerCanEdit: viewerCanEditSql(viewerId) })
    .from(worlds)
    .where(and(eq(worlds.id, worldId), worldLive));
}

export type ImportTarget =
  | { refusal: ImportRefusal }
  | { refusal?: undefined; world: WorldRow; isTeam: boolean; viewerIsEditor: boolean };

export async function loadImportTarget(
  viewer: { id: string; limitedContentOnly?: boolean | null },
  worldId: string,
): Promise<ImportTarget> {
  const rows = await selectWorldRows(viewer.id, worldId);

  if (rows.length === 0) return { refusal: { code: "WORLD_NOT_FOUND", status: 404 } };

  const world = rows[0]!.world;
  const viewerIsEditor = rows[0]!.viewerCanEdit === true;
  const isTeam = world.creatorId === viewer.id || viewerIsEditor;

  if (viewer.limitedContentOnly && ((world.ageRating ?? "all") !== "all" || world.isNsfw)) {
    return { refusal: { code: "LIMITED_CONTENT_ONLY", status: 403 } };
  }

  if (world.status !== "published" && !isTeam && !(await isActiveWorldTester(world.id, viewer.id))) {
    return { refusal: { code: "WORLD_UNAVAILABLE", status: 403 } };
  }

  // A block in either direction makes the card look gone, same as elsewhere.
  if (world.creatorId !== viewer.id && (await getBlockStatus(viewer.id, world.creatorId)).blocked) {
    return { refusal: { code: "WORLD_NOT_FOUND", status: 404 } };
  }

  return { world, isTeam, viewerIsEditor };
}

/**
 * The state an imported session starts from.
 *
 * The file's state is foreign data, so it is normalized against the card's own
 * definition before it is trusted: unknown keys fall away, types are coerced,
 * missing variables take the card's defaults. A file exported from an older
 * version of a card therefore imports into the current one without carrying
 * variables that no longer exist.
 *
 * Identity does not travel. The importer's own persona metadata is applied
 * afterwards by the caller, so a story never arrives still addressed to the
 * person who exported it.
 */
export function importedState(
  worldDef: Parameters<typeof normalizeGameState>[0],
  fileState: Record<string, unknown>,
  fallback: Record<string, unknown>,
): Record<string, unknown> {
  try {
    return normalizeGameState(worldDef, fileState) as unknown as Record<string, unknown>;
  } catch {
    // A state the engine cannot make sense of is not worth failing the whole
    // import over: the transcript is still worth having. Start from the card's
    // own opening state instead and let the player carry on from the text.
    return fallback;
  }
}

/** Messages, in order, as rows ready for insert. */
export function importedMessages(file: SessionTransfer, sessionId: string, startedAt: Date) {
  return file.messages.map((m, i) => ({
    sessionId,
    role: m.role,
    content: m.content,
    // Snapshots keep revert and branch working inside the imported session.
    // Only the ones the file carried; the rest stay null, exactly as they
    // would for an old session whose snapshots were compacted away.
    ...(m.stateSnapshot ? { stateSnapshot: m.stateSnapshot } : {}),
    // One millisecond apart so ordering is stable and the whole import reads
    // as having happened before the player's first new turn.
    createdAt: new Date(startedAt.getTime() + i),
  }));
}

/** The name the new session gets: the file's, else the card's. */
export function importedSessionName(file: SessionTransfer, worldName: string, maxLen: number): string {
  const base = (file.name ?? worldName ?? "Imported session").trim() || "Imported session";
  return base.slice(0, maxLen);
}

/** Whether this viewer's account is allowed to see the card at all. */
export async function viewerLimitedContentOnly(userId: string): Promise<boolean> {
  const [row] = await db.select({ limited: user.limitedContentOnly }).from(user).where(eq(user.id, userId));
  return row?.limited === true;
}
