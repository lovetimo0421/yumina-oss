import { followerWorldAudienceSql } from "../lib/world-follower-access.js";
import { worldRowColumns } from "../lib/world-columns.js";
import { isActiveWorldTester, testerPlayGateSql, worldPlayAccessSql } from "../lib/world-testers.js";
import { refreshSessionGreeting } from "../lib/refresh-session-greeting.js";
import { PLAYTIME_LIVE_MS, playtimeCounts, playtimeDecision } from "../lib/playtime-policy.js";
import { appendPendingContext } from "../lib/pending-context.js";
import { forRoomMember, loadMessagePage } from "../lib/message-page.js";
import { discoveryIdentity, prepareDiscoveryOutcome, recordDiscoveryOutcome } from "../lib/discovery-outcomes.js";
import { deleteSessionsKeepingUsage } from "../lib/delete-sessions.js";
import { listTrash, purgeExpiredTrash, restoreTrash } from "../lib/session-trash.js";
import { TRASHED_CARD_PREFIX, listDeletedWorlds, purgeDeletedWorlds, restoreWorld, worldLive } from "../lib/world-trash.js";
import { PLAY_ENGAGEMENT_LUA } from "../lib/play-engagement.js";
import { redis } from "../lib/redis.js";
import { captureServerError } from "../lib/posthog.js";
import { Hono } from "hono";
import { moveCodeToCdnLater, stampCompiledLater } from "../lib/card-code/stamp.js";
import { CARD_CODE_HEADER, CARD_CODE_REF_HEADER, compileKeptUiFor, keepKeptUiStamped, playerSchema, withoutMinifiedStamp } from "../lib/card-code/source.js";
import { eq, and, ne, gt, desc, asc, sql, count, inArray, isNotNull } from "drizzle-orm";
import { db, readOwn, flagWrite } from "../db/index.js";
import { createHash, randomUUID } from "node:crypto";
import { playSessions, worlds, messages, apiKeys, worldMemories, checkpoints, userLibrary, user, summaryceptionSnippets, sessionLoreEntries } from "../db/schema.js";
import { getBlockStatus } from "../lib/blocks.js";
import { canReadSessionAsRoomMember, findOpenRoomForSession } from "../lib/story-rooms.js";
import { publishRoomState, sessionStateWriter } from "../lib/story-room-state.js";
import { copySessionStorageToBranch, restoreSessionStorage } from "../lib/session-storage-service.js";
import { MediaError } from "../lib/session-media-service.js";
import { authMiddleware } from "../middleware/auth.js";
import { sessionMedia } from "../lib/session-media.js";
import { decryptApiKey } from "../lib/crypto.js";
import { extractMemories, loadWorldMemories } from "../lib/memory-extractor.js";
import { MAX_SESSION_NAME, parseSessionTransfer } from "@yumina/shared";
import { importedMessages, importedSessionName, importedState, loadImportTarget } from "../lib/session-import.js";
import type { AppEnv } from "../lib/types.js";
import { resolveImageCdn } from "../lib/cdn-url.js";
import { scanAssets } from "../lib/asset-scanner.js";
import { captureSessionPersona } from "../lib/session-persona.js";
import { applyPersonaMetadata, applyPersonaMetadataToState, personaIdentityReceipt } from "../lib/persona-metadata.js";
import { resolvePersonaForWorld, resolvePersonaForSession, setSessionPersona, setSessionPersonaLock } from "../lib/resolve-persona.js";
import { getPendingEdit, resolveSessionWorldSchema } from "../lib/pending-edit.js";
import { draftAccessEnded, viewerCanEditSql, viewerSeesWorkingCopy, workingCopyViewerId } from "../lib/working-copy.js";
import { loadSessionWorldDef, lockedAiCall } from "../lib/world-def-cache.js";
import { SESSION_NOT_FOUND, SessionBusyError, withSessionRowLock } from "../lib/session-lock.js";
import { enqueueLifetimePlaytime } from "../lib/lifetime-playtime-sql.js";
import type { GameState, WorldDefinition, WorldEntry } from "@yumina/engine";
import { GameStateManager, PromptBuilder, migrateWorldDefinition, ReactionEvaluator, runReactionChain, buildActionFiredEvent, preserveSetupScopedVariables, renewSocialEpoch, routeGuestWrite } from "@yumina/engine";
import { mergeGameStatePatch, normalizeGameState, withPlayerValues } from "../lib/game-state.js";
import { activeStateChanges, rewindState } from "../lib/snapshot.js";
import { runQuietTick, type QuietTickResult } from "../lib/quiet-station.js";
import { runGroupReply } from "../lib/group-reply.js";
import { addSessionMemoryLine, runAiCall, type AiCallResult } from "../lib/ai-call.js";
import { loadPlayerValues, playerValuesForRewind, savePlayerValues } from "../lib/player-state.js";
import { normalizeLiveScene } from "../lib/live-scene.js";
import { hasStorySummary } from "../lib/session-compaction.js";
import { applyRunTransitions, detectRunTransitions, ensureActiveRunMemories, restoreRunMemories, rebuildRunMemories, type RunMemories } from "../lib/run-scopes.js";
import { scheduleRunSummary } from "../lib/run-summary.js";
import { dueWorkers, scheduleWorkerRun } from "../lib/worker-station.js";
import { collectExtensionInvalidation } from "../lib/extension-hooks.js";
import { regenerateDroppedMemoryTiers } from "../extensions/session-memory/hooks.js";
import { deleteTestStart, listTestStarts, runTestStart, saveTestStart, TestStartError } from "../lib/studio-test-starts.js";
import { scheduleQuestCollect } from "../lib/quest-auto-collect.js";
import { addPlaySecondsSql, playCounts, playCountsForLevel, playIsActive } from "../lib/play-days.js";
import { addCountedPlay } from "../lib/world-play-days.js";
import { IS_LOCAL_EDITION } from "../lib/env.js";
import { redactSchemaFor } from "../lib/sealed-entries.js";
import { assetUrlsFor, cardClubFor, clubBlankSchema, clubFilterDef, clubLockView, sessionClubLocks, sessionPlayAs } from "../lib/member-parts-gate.js";
import { openClubOfWorld, validPlayAs } from "../lib/club-parts.js";
import { withoutClubLocked } from "../lib/member-parts.js";
import { loadSaveSubtitles, searchSaves } from "../lib/save-picker.js";

const sessionRoutes = new Hono<AppEnv>();

sessionRoutes.use("/*", authMiddleware);

// Custom-card actions and auxiliary generation also continue a play session.
// Check the live audience before their service-specific handlers load content.
// Editor collaborators are the card's team and pass, like its creator.
const followerGatedActions = new Set(["state", "context", "execute-action", "quiet-tick", "player-state", "life", "ai-call", "memory", "group-reply", "extract-memories"]);
sessionRoutes.use("/:id/*", async (c, next) => {
  const action = c.req.path.split("/").at(-1);
  const nestedLifeAction = /\/life\//.test(c.req.path);
  if (!nestedLifeAction && !followerGatedActions.has(action ?? "")) return next();
  const viewerId = c.get("user").id;
  const [row] = await db.select({ allowed: worldPlayAccessSql(viewerId), viewerCanEdit: viewerCanEditSql(viewerId) })
    .from(playSessions).innerJoin(worlds, eq(playSessions.worldId, worlds.id))
    .where(and(eq(playSessions.id, c.req.param("id")!), eq(playSessions.userId, viewerId))).limit(1);
  if (row && !row.allowed && row.viewerCanEdit !== true) return c.json({ error: "You no longer have access to this card.", code: "WORLD_ACCESS_ENDED" }, 403);
  return next();
});

// Dedicated Studio test starts (creator or editor collaborator, each keeps their
// own); declared before the generic /:id route.
sessionRoutes.get("/studio-test-starts", async (c) => {
  try {
    return c.json({ data: await listTestStarts(c.get("user").id, c.req.query("worldId") ?? "") });
  } catch (error) {
    if (error instanceof TestStartError) return c.json({ error: error.message }, error.status);
    throw error;
  }
});
sessionRoutes.post("/:id/studio-test-starts", async (c) => {
  const body = await c.req.json<{ worldId: string; name: string; expectedState: Record<string, unknown> }>();
  if (!body.expectedState || typeof body.expectedState !== "object" || Array.isArray(body.expectedState)) return c.json({ error: "Expected playtest state is required" }, 400);
  try {
    return c.json({ data: await saveTestStart(c.get("user").id, body.worldId, c.req.param("id"), body.name, body.expectedState) }, 201);
  } catch (error) {
    if (error instanceof TestStartError) return c.json({ error: error.message, code: error.code }, error.status);
    throw error;
  }
});
sessionRoutes.post("/studio-test-starts/:checkpointId/run", async (c) => {
  const body = await c.req.json<{ worldId: string; clubPlayAs?: unknown }>();
  try {
    const data = await runTestStart(c.get("user").id, body.worldId, c.req.param("checkpointId"));
    // runTestStart only runs the card's own team's starts: played at a club tier like POST / does
    if (body.clubPlayAs !== undefined && body.clubPlayAs !== null) {
      const [row] = await db.select({ creatorId: worlds.creatorId }).from(worlds).where(eq(worlds.id, body.worldId)).limit(1);
      const playAs = await validPlayAs(row?.creatorId ?? null, body.clubPlayAs);
      if (playAs) await db.execute(sql`UPDATE play_sessions SET club_play_as = ${playAs} WHERE id = ${data.id}`);
    }
    return c.json({ data }, 201);
  } catch (error) {
    if (error instanceof TestStartError) return c.json({ error: error.message }, error.status);
    throw error;
  }
});
sessionRoutes.delete("/studio-test-starts/:checkpointId", async (c) => {
  try {
    await deleteTestStart(c.get("user").id, c.req.query("worldId") ?? "", c.req.param("checkpointId"));
    return c.json({ data: { deleted: true } });
  } catch (error) {
    if (error instanceof TestStartError) return c.json({ error: error.message }, error.status);
    throw error;
  }
});

/** Newest messages returned inline by GET /sessions/:id. Older pages load via
 *  GET /sessions/:id/messages?before=… — never grow this past a few hundred:
 *  unbounded history serialization froze the event loop (2026-08-11 outage). */
export const SESSION_MESSAGES_WINDOW = 200;

const reactionEvaluator = new ReactionEvaluator();

async function touchLibraryLastPlayed(userId: string, worldId: string, playedAt: Date) {
  // Update lastPlayedAt on the exact variant's library entry
  await db
    .update(userLibrary)
    .set({ lastPlayedAt: playedAt })
    .where(and(eq(userLibrary.userId, userId), eq(userLibrary.worldId, worldId)));
}

// POST /api/sessions — create session
sessionRoutes.post("/", async (c) => {
  const currentUser = c.get("user");
  const body = await c.req.json<{ worldId: string; name?: string; ephemeral?: boolean; adminPreview?: boolean; discoveryAttribution?: unknown; clubPlayAs?: unknown }>();

  if (!body.worldId) {
    return c.json({ error: "worldId is required" }, 400);
  }
  if (body.name && body.name.length > MAX_SESSION_NAME) {
    return c.json({ error: `Session name must be ${MAX_SESSION_NAME} characters or fewer` }, 400);
  }

  // Load the world, and in the same round trip whether this person may edit it
  // (its creator or an accepted editor collaborator — one indexed EXISTS).
  const worldRows = await db
    .select({ world: worldRowColumns, viewerCanEdit: viewerCanEditSql(currentUser.id), viewerCanReadFollowers: followerWorldAudienceSql(currentUser.id) })
    .from(worlds)
    .where(and(eq(worlds.id, body.worldId), worldLive));

  if (worldRows.length === 0) {
    return c.json({ error: "World not found" }, 404);
  }

  const world = worldRows[0]!.world;
  // Editors play and playtest the card the way its creator does.
  const viewerIsEditor = worldRows[0]!.viewerCanEdit === true;
  if (currentUser.limitedContentOnly && ((world.ageRating ?? "all") !== "all" || world.isNsfw)) {
    return c.json({ error: "Limitless content is not available for this account", code: "LIMITED_CONTENT_ONLY" }, 403);
  }

  // Access control: only published worlds or the creator's own worlds (#29),
  // which includes worlds the viewer is an editor on.
  // Moderation exception: admins can play any world when adminPreview=true so
  // they can audit a pending submission. Forced ephemeral so it doesn't
  // pollute the admin's library or the world's play counters.
  // A friend on the creator's tester list plays an unpublished world like any
  // other player (lib/world-testers.ts).
  let isAdminPreview = false;
  const isTeam = world.creatorId === currentUser.id || viewerIsEditor;
  const isTester = world.status !== "published" && !isTeam
    && await isActiveWorldTester(world.id, currentUser.id);
  if ((world.status !== "published" || !worldRows[0]!.viewerCanReadFollowers) && !isTeam && !isTester) {
    if (body.adminPreview) {
      const [roleRow] = await db
        .select({ role: user.role })
        .from(user)
        .where(eq(user.id, currentUser.id));
      if (roleRow?.role === "admin") {
        isAdminPreview = true;
      } else {
        return c.json({ error: "This world is not available" }, 403);
      }
    } else {
      return c.json({ error: "This world is not available" }, 403);
    }
  }
  if (isAdminPreview) {
    body.ephemeral = true;
  }
  // The card's team may play it as a club member of one rank, or as a non-member ("none"), to see what that player
  // gets (Studio's 试玩). Anyone else's ask is ignored; the save keeps it for every later turn (member-parts-gate.ts).
  const clubPlayAs = isTeam && body.clubPlayAs !== undefined && body.clubPlayAs !== null ? await validPlayAs(world.creatorId, body.clubPlayAs) : null;

  // A block in either direction closes the creator's cards to the other
  // party: answer exactly like GET /api/worlds/:id so the card just looks gone.
  // The creator's own playtests skip the query; a moderator's audit preview is
  // exempt so a personal block can't stall a review.
  if (!isAdminPreview && world.creatorId !== currentUser.id && (await getBlockStatus(currentUser.id, world.creatorId)).blocked) {
    return c.json({ error: "World not found" }, 404);
  }

  // Multiplayer worlds get ONE session per user (a persistent entry point, not
  // a narrative timeline — world state lives on the game server, progression on
  // the account). Reuse the existing session instead of stacking meaningless
  // rows in the session manager. Spec: game-room-primitives §"sessions".
  // Only the standing-room kind ({ roomId }, the Krew sea). A card opened for
  // playing together (settings.multiplayer.enabled) keeps normal sessions: each
  // new story is a new room.
  const multiplayerSettings = (world.schema as { settings?: { multiplayer?: { roomId?: unknown } } })?.settings?.multiplayer;
  if (typeof multiplayerSettings?.roomId === "string" && !body.ephemeral) {
    const [existing] = await db
      .select()
      .from(playSessions)
      .where(and(eq(playSessions.userId, currentUser.id), eq(playSessions.worldId, body.worldId)))
      .orderBy(desc(playSessions.updatedAt))
      .limit(1);
    if (existing) {
      return c.json({ data: existing });
    }
  }

  // Library bookkeeping runs only after session initialization commits.
  let addedToLibrary = false;

  let worldDef: WorldDefinition;
  let initialState: GameState;
  let session: typeof playSessions.$inferSelect;

  // Creator playing/previewing their OWN published world: if a material edit is
  // held for review, the live `worlds.schema` still serves the last-approved
  // content — but the author's own edits take effect immediately for the author,
  // so seed session state from the in-progress pending copy instead. Applies to
  // both Studio playtest (ephemeral) and the creator's normal sessions. Players
  // and non-creators always get the live schema; admin-preview sessions hit
  // non-published worlds and so never reach this branch.
  let playSchema = world.schema as unknown as WorldDefinition;
  if (viewerSeesWorkingCopy(world.status, world.creatorId, currentUser.id, viewerIsEditor)) {
    const pend = await getPendingEdit(body.worldId);
    if (pend?.schema) {
      playSchema = pend.schema as unknown as WorldDefinition;
    }
  }

  try {
    const rawWorldDef = playSchema;
    // What the creator keeps for their club stays out for a player below its rank (lib/member-parts.ts): its
    // openings are no swipes and their starting values never apply, its variables start nowhere.
    worldDef = await clubFilterDef(migrateWorldDefinition(rawWorldDef), world, currentUser.id, { team: isTeam, playAs: clubPlayAs });

    // Load persona in parallel with state initialization (no dependency).
    // New chats start unlocked and follow the current profile persona.
    const personaPromise = resolvePersonaForWorld(currentUser.id, body.worldId);

    const stateManager = new GameStateManager(worldDef);
    const activePersona = await personaPromise;
    // 跨存档保留: what this player kept from earlier playthroughs.
    const keptValues = await loadPlayerValues(currentUser.id, body.worldId, worldDef);
    for (const [k, v] of Object.entries(keptValues)) stateManager.set(k, v as never);
    applyPersonaMetadata(stateManager, activePersona ?? null, {
      username: currentUser.username,
      displayUsername: currentUser.displayUsername,
      name: currentUser.name,
      image: currentUser.image,
    });
    const baseInitialState = stateManager.getSnapshot();

    // Greeting "scenario presets": a greeting may carry initialVariables that
    // seed session state when that opening is chosen. Greetings render as swipes
    // of the first message, so each swipe gets its OWN snapshot; the active
    // (first) greeting's snapshot also becomes the session's live state. Applied
    // via GameStateManager.set so keys resolve by id-or-name and validate.
    const greetingBuilder = new PromptBuilder();
    const greetingEntries = greetingBuilder.buildGreetingEntries(worldDef);
    const snapshotForGreeting = (g: WorldEntry | undefined): GameState => {
      if (!g) return baseInitialState;
      const sm = new GameStateManager(worldDef);
      applyPersonaMetadata(sm, activePersona ?? null, {
        username: currentUser.username,
        displayUsername: currentUser.displayUsername,
        name: currentUser.name,
        image: currentUser.image,
      });
      for (const [k, v] of Object.entries(g.initialVariables ?? {})) sm.set(k, v);
      for (const [k, v] of Object.entries(keptValues)) sm.set(k, v as never);
      const snap = sm.getSnapshot();
      // Stamp the active greeting ID so worldbooks with mode:"greeting" can
      // activate as a pure function of game state (revert/branch safe). Stored as
      // a first-class field (NOT in variables) so it survives normalization.
      snap.activeGreetingId = g.id;
      return snap;
    };
    initialState = snapshotForGreeting(greetingEntries[0]);

    // Insert greeting message if the world has greeting entries. Each greeting
    // swipe carries its OWN stateSnapshot (base + that greeting's
    // initialVariables) so switching openings applies that route's variables.
    const greetings = greetingEntries.map((entry, index) => greetingBuilder.buildGreetings(worldDef, snapshotForGreeting(entry))[index]!);
    const swipes = greetings.map((content, i) => ({
      content,
      stateSnapshot: snapshotForGreeting(greetingEntries[i]) as unknown as Record<string, unknown>,
      createdAt: new Date().toISOString(),
    }));

    // A session and its opening message are one logical record. Previously the
    // session committed first, so a greeting insert failure left an orphan chat
    // in the session list while the API returned 500.
    const identity = await discoveryIdentity(c, currentUser.id);
    session = await db.transaction(async (tx) => {
      const startedAt = new Date();
      const attribution = body.ephemeral ? null : await prepareDiscoveryOutcome(tx, body.discoveryAttribution, identity, world);
      const [createdSession] = await tx
        .insert(playSessions)
        .values({
          userId: currentUser.id,
          worldId: body.worldId,
          sessionPersona: captureSessionPersona(activePersona),
          state: initialState as unknown as Record<string, unknown>,
          runMemories: ensureActiveRunMemories(null, worldDef.worldbooks, initialState, startedAt.toISOString()) as unknown as Record<string, unknown>,
          ...(body.name !== undefined ? { name: body.name } : {}),
          // Studio playtest passes ephemeral=true so the session is hidden from
          // the user's session list and gets swept up by the cleanup cron.
          ...(body.ephemeral ? { ephemeral: true } : {}),
        })
        .returning();

      if (!createdSession) throw new Error("Session insert returned no row");
      // Not a model column: every whole-row read of a session would need it (scripts/2026-12-16-club-locked-parts.sql).
      if (clubPlayAs) await tx.execute(sql`UPDATE play_sessions SET club_play_as = ${clubPlayAs} WHERE id = ${createdSession.id}`);

      if (greetings.length > 0) {
        await tx.insert(messages).values({
          sessionId: createdSession.id,
          role: "assistant",
          content: greetings[0]!,
          stateSnapshot: initialState as unknown as Record<string, unknown>,
          swipes,
          activeSwipeIndex: 0,
          createdAt: startedAt,
        });
      }

      await recordDiscoveryOutcome(tx, attribution, "session_started", createdSession.id);
      return createdSession;
    });
    scheduleQuestCollect(currentUser.id); // "Open a new world" may just have finished.
  } catch (err) {
    console.error("[SESSION] Failed to create session for world", body.worldId, err);
    // A storage failure (missing column, dead connection, timeout) is ours,
    // not the author's. Blaming "invalid data" sends a newcomer back to
    // re-read their own card for a bug that lives in the database.
    const detail = err instanceof Error ? `${err.message} ${(err as { cause?: { message?: string } }).cause?.message ?? ""}` : "";
    const storageFailure = (typeof err === "object" && err !== null && "code" in err) || /does not exist|relation|column|connect|timeout|ECONN/i.test(detail);
    return c.json({ error: storageFailure
      ? "Failed to initialize session — the server could not store it. Try again in a moment; your card is fine."
      : "Failed to initialize session — this world may have invalid data" }, 500);
  }

  // This remains best-effort, but cannot record a play for a session that
  // failed to initialize because it starts only after the transaction above.
  if (world.status === "published") {
    db.insert(userLibrary)
      .values({ userId: currentUser.id, worldId: body.worldId, lastPlayedAt: new Date() })
      .onConflictDoNothing()
      .returning()
      .then((libResult) => {
        if (libResult.length > 0) {
          db.update(worlds)
            .set({ downloadCount: sql`${worlds.downloadCount} + 1` })
            .where(eq(worlds.id, body.worldId))
            .catch(() => {});
        } else {
          touchLibraryLastPlayed(currentUser.id, body.worldId, new Date()).catch(() => {});
        }
      })
      .catch(() => {});
    addedToLibrary = true; // optimistic — worst case library refresh corrects
  }

  return c.json({ data: { ...session, addedToLibrary } }, 201);
});

/**
 * Import a session file (.yumina-session.json) as a NEW session.
 *
 * The file is somebody's transcript plus the state it ended on. It never
 * resumes their session: the importer gets a session of their own, seeded with
 * those messages and that state, and the original is not read or touched. Who
 * may play the card is decided by the server's own copy of it, never by the
 * file (lib/session-import.ts).
 */
sessionRoutes.post("/import", async (c) => {
  const currentUser = c.get("user");
  const body = await c.req.json<{ file?: unknown }>().catch(() => ({ file: undefined }));

  if (typeof body.file !== "string") {
    return c.json({ error: "A session file is required", code: "FILE_REQUIRED" }, 400);
  }

  const parsed = parseSessionTransfer(body.file);
  if (!parsed.ok || !parsed.data) {
    return c.json({ error: "That is not a Yumina session file", code: parsed.problem ?? "invalid" }, 400);
  }
  const file = parsed.data;

  const target = await loadImportTarget(
    { id: currentUser.id, limitedContentOnly: currentUser.limitedContentOnly },
    file.worldId,
  );
  if (target.refusal) {
    const refusal = target.refusal;
    const message = refusal.code === "LIMITED_CONTENT_ONLY"
      ? "Limitless content is not available for this account"
      : refusal.code === "WORLD_NOT_FOUND"
        ? "The card this session was played on is not available"
        : "This world is not available";
    return c.json({ error: message, code: refusal.code }, refusal.status);
  }
  const world = target.world;

  let session: typeof playSessions.$inferSelect;
  try {
    const worldDef = migrateWorldDefinition(world.schema as unknown as WorldDefinition);
    const activePersona = await resolvePersonaForWorld(currentUser.id, file.worldId);

    // The card's own opening state, used as the floor the file's state is laid
    // over and as the fallback when the file's state cannot be read at all.
    const stateManager = new GameStateManager(worldDef);
    applyPersonaMetadata(stateManager, activePersona ?? null, {
      username: currentUser.username,
      displayUsername: currentUser.displayUsername,
      name: currentUser.name,
      image: currentUser.image,
    });
    const openingState = stateManager.getSnapshot() as unknown as Record<string, unknown>;

    const seeded = importedState(worldDef, file.finalState, openingState);
    // The importer's identity replaces the exporter's: a story must not arrive
    // still addressed to someone else.
    const withViewer = new GameStateManager(worldDef, seeded as never);
    applyPersonaMetadata(withViewer, activePersona ?? null, {
      username: currentUser.username,
      displayUsername: currentUser.displayUsername,
      name: currentUser.name,
      image: currentUser.image,
    });
    const initialState = withViewer.getSnapshot() as unknown as Record<string, unknown>;

    const startedAt = new Date();
    session = await db.transaction(async (tx) => {
      const [createdSession] = await tx
        .insert(playSessions)
        .values({
          userId: currentUser.id,
          worldId: file.worldId,
          sessionPersona: captureSessionPersona(activePersona),
          state: initialState,
          runMemories: ensureActiveRunMemories(null, worldDef.worldbooks, initialState as unknown as GameState, startedAt.toISOString()) as unknown as Record<string, unknown>,
          name: importedSessionName(file, world.name ?? "", MAX_SESSION_NAME),
        })
        .returning();

      if (!createdSession) throw new Error("Session insert returned no row");

      const rows = importedMessages(file, createdSession.id, startedAt);
      if (rows.length > 0) await tx.insert(messages).values(rows);

      return createdSession;
    });
  } catch (err) {
    console.error("[SESSION] Failed to import session for world", file.worldId, err);
    return c.json({ error: "Failed to import this session — the server could not store it. Try again in a moment." }, 500);
  }

  if (world.status === "published") {
    db.insert(userLibrary)
      .values({ userId: currentUser.id, worldId: file.worldId, lastPlayedAt: new Date() })
      .onConflictDoNothing()
      .catch(() => {});
  }

  return c.json({ data: { ...session, importedMessageCount: file.messages.length, truncated: file.truncated === true } }, 201);
});

// GET /api/sessions — list user's sessions (optional ?worldId= filter)
sessionRoutes.get("/", async (c) => {
  const currentUser = c.get("user");
  const rd = await readOwn(currentUser.id);
  const worldIdFilter = c.req.query("worldId");
  const languageGroupFilter = c.req.query("languageGroupId");
  // `?worldId=` with nothing after it asked for one card's saves and named no
  // card. Answering with every session the player has turned a filter into a dump.
  if (worldIdFilter === "") return c.json({ data: [] });

  // Saves on a card its creator deleted are out of sight with it, and return with it (lib/world-trash.ts).
  const conditions = [eq(playSessions.userId, currentUser.id), worldLive];
  if (currentUser.limitedContentOnly) conditions.push(eq(worlds.ageRating, "all"), eq(worlds.isNsfw, false));
  if (worldIdFilter) {
    conditions.push(eq(playSessions.worldId, worldIdFilter));
  }
  if (languageGroupFilter) {
    conditions.push(eq(worlds.languageGroupId, languageGroupFilter));
  }
  // Hide studio playtest sessions from the user's library. Playtest sessions
  // are short-lived (deleted on panel unmount, fallback cron cleanup) — they
  // should never appear in the session picker even if one briefly leaks.
  conditions.push(eq(playSessions.ephemeral, false));

  const result = await rd
    .select({
      id: playSessions.id,
      name: playSessions.name,
      worldId: playSessions.worldId,
      worldName: worlds.name,
      worldStatus: worlds.status,
      worldLanguage: worlds.language,
      worldThumbnailUrl: worlds.thumbnailUrl,
      playtimeSeconds: playSessions.playtimeSeconds,
      parentSessionId: playSessions.parentSessionId,
      branchedFromMessageId: playSessions.branchedFromMessageId,
      pinnedAt: playSessions.pinnedAt,
      createdAt: playSessions.createdAt,
      updatedAt: playSessions.updatedAt,
    })
    .from(playSessions)
    .leftJoin(worlds, eq(playSessions.worldId, worlds.id))
    .where(and(...conditions))
    .orderBy(desc(playSessions.updatedAt));

  // Enrich with last message preview and message count
  const sessionIds = result.map((r) => r.id);

  // The save picker (one card's saves) tells unnamed saves apart by a line
  // from their recap or opening; the all-cards list has no use for it.
  const unnamedIds = worldIdFilter || languageGroupFilter
    ? result.filter((r) => !r.name?.trim()).map((r) => r.id)
    : [];

  // Fetch message stats AND child branch counts in parallel — one round-trip
  const [messageCounts, lastMessages, childCounts, subtitles] = sessionIds.length > 0
    ? await Promise.all([
        rd
          .select({
            sessionId: messages.sessionId,
            messageCount: count(),
          })
          .from(messages)
          .where(inArray(messages.sessionId, sessionIds))
          .groupBy(messages.sessionId),
        rd
          .selectDistinctOn([messages.sessionId], {
            sessionId: messages.sessionId,
            content: messages.content,
          })
          .from(messages)
          .where(inArray(messages.sessionId, sessionIds))
          .orderBy(messages.sessionId, desc(messages.createdAt)),
        // Count direct children per session for the tree UI. The userId
        // filter is defense-in-depth: sessionIds are already user-scoped
        // upstream, but keeping it here prevents a leak if that ever changes.
        rd
          .select({
            parentId: playSessions.parentSessionId,
            branchCount: count(),
          })
          .from(playSessions)
          .where(and(
            eq(playSessions.userId, currentUser.id),
            inArray(playSessions.parentSessionId, sessionIds),
          ))
          .groupBy(playSessions.parentSessionId),
        loadSaveSubtitles(rd, currentUser.id, unnamedIds),
      ])
    : [[], [], [], new Map<string, string>()];

  const countMap = new Map(messageCounts.map((s) => [s.sessionId, Number(s.messageCount)]));
  const previewMap = new Map(lastMessages.map((s) => [s.sessionId, s.content]));
  const childCountMap = new Map(childCounts.map((r) => [r.parentId, Number(r.branchCount)]));

  const statsMap = new Map(
    sessionIds.map((id) => [id, {
      messageCount: countMap.get(id) ?? 0,
      lastMessagePreview: previewMap.get(id) ?? null,
    }])
  );

  const resolved = result.map((r) => {
    const stats = statsMap.get(r.id);
    return {
      ...r,
      worldThumbnailUrl: resolveImageCdn(r.worldThumbnailUrl),
      messageCount: stats?.messageCount ?? 0,
      lastMessagePreview: stats?.lastMessagePreview
        ? stats.lastMessagePreview.slice(0, 80)
        : null,
      childBranchCount: childCountMap.get(r.id) ?? 0,
      subtitle: subtitles.get(r.id) ?? null,
    };
  });

  return c.json({ data: resolved });
});

// GET /api/sessions/search?worldId=|languageGroupId=&q= — the save picker's
// keyword search over every message of the player's saves of one card (or its
// language versions). Same saves as the list above. Each matching save: hit
// count, and for the first 50 its newest hits with snippet + #position; more
// hits of one save come from /:id/messages/search. Primary DB: the player's
// own, just-written transcripts.
sessionRoutes.get("/search", async (c) => {
  const currentUser = c.get("user");
  const worldId = c.req.query("worldId") || undefined;
  const languageGroupId = c.req.query("languageGroupId") || undefined;
  if (!worldId && !languageGroupId) return c.json({ error: "worldId or languageGroupId is required" }, 400);
  const rd = await readOwn(currentUser.id);
  const matches = await searchSaves(rd, {
    userId: currentUser.id,
    worldId,
    languageGroupId,
    limitedContentOnly: !!currentUser.limitedContentOnly,
  }, c.req.query("q") ?? "");
  return c.json({ data: matches });
});

// GET /api/sessions/recent-worlds — the five worlds the user played last, one
// row each. Seeds the drawer's "Recently played" when this browser has no
// local list (new device, cleared storage).
sessionRoutes.get("/recent-worlds", async (c) => {
  const currentUser = c.get("user");
  const rd = await readOwn(currentUser.id);
  const lastPlayedAt = sql<Date>`max(${playSessions.updatedAt})`;
  const rows = await rd
    .select({ id: worlds.id, name: worlds.name, thumbnailUrl: worlds.thumbnailUrl, lastPlayedAt })
    .from(playSessions)
    .innerJoin(worlds, eq(playSessions.worldId, worlds.id))
    .where(and(eq(playSessions.userId, currentUser.id), eq(playSessions.ephemeral, false), worldLive,
      ...(currentUser.limitedContentOnly ? [eq(worlds.ageRating, "all"), eq(worlds.isNsfw, false)] : [])))
    .groupBy(worlds.id)
    .orderBy(desc(lastPlayedAt))
    .limit(5);
  return c.json({ data: rows.map((r) => ({ ...r, thumbnailUrl: resolveImageCdn(r.thumbnailUrl) })) });
});

/**
 * Does the save already have a turn, by the test refreshSessionGreeting makes on
 * `state->>'turnCount'`: the value as Postgres prints it as text, then Number(...) > 0.
 */
function hasTakenTurn(state: unknown): boolean {
  const value = state && typeof state === "object" ? (state as { turnCount?: unknown }).turnCount : undefined;
  const text = value === undefined || value === null ? null
    : typeof value === "string" ? value : typeof value === "number" ? String(value) : JSON.stringify(value);
  return Number(text ?? 0) > 0;
}

// GET /api/sessions/:id — get session with messages
// GET /api/sessions/trash — Recently deleted: what this player deleted in the last 48 hours.
sessionRoutes.get("/trash", async (c) => {
  const currentUser = c.get("user");
  const rd = await readOwn(currentUser.id);
  const [batches, cards] = await Promise.all([
    listTrash(statement => rd.execute(statement), currentUser.id),
    listDeletedWorlds(statement => rd.execute(statement), currentUser.id),
  ]);
  // A deleted card of the player's own sits in the same list. It comes back whole, so it lists no save names.
  const items = [
    ...batches.map(item => ({ ...item, card: false })),
    ...cards.map(w => ({
      id: `${TRASHED_CARD_PREFIX}${w.id}`, worldId: w.id, worldName: w.name, thumbnailUrl: w.thumbnailUrl,
      saves: w.saves, messages: w.messages, names: [] as string[], fromLibrary: false, card: true,
      deletedAt: w.deletedAt, expiresAt: w.expiresAt,
    })),
  ].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
  return c.json({ data: items.map(item => ({ ...item, thumbnailUrl: resolveImageCdn(item.thumbnailUrl) })) });
});

sessionRoutes.get("/:id", async (c) => {
  const currentUser = c.get("user");
  // Play entry is latency-sensitive and should prefer consistent primary reads.
  const rd = db;
  const sessionId = c.req.param("id");

  let sessionRows = await rd
    .select()
    .from(playSessions)
    .where(
      and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id))
    );

  // Members of an open story room on this session read it (read-only: every
  // mutating route stays owner-only). They see the host's persona.
  let roomMember = false;
  if (sessionRows.length === 0 && await canReadSessionAsRoomMember(sessionId, currentUser.id)) {
    sessionRows = await rd.select().from(playSessions).where(eq(playSessions.id, sessionId));
    roomMember = sessionRows.length > 0;
  }

  if (sessionRows.length === 0) {
    return c.json({ error: "Session not found" }, 404);
  }

  // Reads that need only the session row start now and are awaited where they were used before, so a denied
  // viewer still gets the same 403 (a later failure of one of these never replaces it) and nothing is written early.
  // All three are plain reads; the .catch only keeps an unused rejection from going unhandled.
  const personaRead = resolvePersonaForSession(sessionRows[0]!);
  const storyRoomRead = findOpenRoomForSession(sessionId);
  // (Promise.resolve runs the query builder once; awaiting the builder itself twice would run it twice.)
  const hostAccountRead = roomMember
    ? Promise.resolve(rd.select({ name: user.name, username: user.username, displayUsername: user.displayUsername, image: user.image })
      .from(user).where(eq(user.id, sessionRows[0]!.userId)).limit(1))
    : null;
  for (const read of [personaRead, storyRoomRead, hostAccountRead]) read?.catch(() => {});

  // Fetch messages, world info, and branching context in a single round-trip.
  // All queries depend only on sessionRows[0], which is already loaded.
  //
  // The message load is a bounded recent window, NOT the full history. Mega
  // sessions (12k+ messages, 38MB of rows) made this endpoint serialize tens
  // of MB of JSON synchronously on the event loop — freezing BOTH replicas,
  // failing health checks, and taking the whole site down in waves (the
  // 2026-08-11 502/524 outage). The client pages older history on demand via
  // GET /sessions/:id/messages?before=…. `messageTotal` below tells it whether
  // earlier pages exist.
  // `api.club` below needs the club of the card's creator on every load. Read here, beside the reads that follow,
  // it costs no wait; read after them it was one more round trip for every player (a failed read is left out, and
  // the standing check then reads it itself).
  const openClubRead = openClubOfWorld(sessionRows[0]!.worldId).catch(() => undefined);
  const [messagePage, messageTotalRows, worldRows, parentRows, childBranchRows] = await Promise.all([
    loadMessagePage(rd, sessionId, SESSION_MESSAGES_WINDOW),
    rd
      .select({ value: count() })
      .from(messages)
      .where(eq(messages.sessionId, sessionId)),
    rd
      .select({
        world: worldRowColumns,
        viewerCanEdit: viewerCanEditSql(currentUser.id),
        // Ever held a tester seat (removed or not): see the read-only rule below.
        viewerWasTester: sql<boolean>`EXISTS (SELECT 1 FROM world_testers wt WHERE wt.world_id = ${worlds.id} AND wt.user_id = ${currentUser.id})`,
        // The follower gate (canReadFollowerWorld) and the tester play gate (passesTesterPlayGate), as the same
        // predicates on the same row of the primary, instead of two more round trips after this one.
        viewerInAudience: followerWorldAudienceSql(currentUser.id),
        viewerPassesTesterGate: testerPlayGateSql(currentUser.id),
      })
      .from(worlds)
      .where(and(eq(worlds.id, sessionRows[0]!.worldId), worldLive)),
    // Parent name (only if this session is itself a branch)
    sessionRows[0]!.parentSessionId
      ? rd
          .select({ id: playSessions.id, name: playSessions.name })
          .from(playSessions)
          .where(eq(playSessions.id, sessionRows[0]!.parentSessionId))
      : Promise.resolve([] as Array<{ id: string; name: string | null }>),
    // Direct children (other timelines forked off this session), oldest first
    rd
      .select({
        id: playSessions.id,
        name: playSessions.name,
        branchedFromMessageId: playSessions.branchedFromMessageId,
      })
      .from(playSessions)
      .where(eq(playSessions.parentSessionId, sessionId))
      .orderBy(asc(playSessions.createdAt)),
  ]);

  // A room member reads the host's story, not the host's notes to the AI or wallet (lib/message-page.ts).
  const sessionMessages = roomMember ? forRoomMember(messagePage.messages) : messagePage.messages;
  const messageTotal = messageTotalRows[0]?.value ?? sessionMessages.length;

  const world = worldRows[0]?.world ?? null;
  // Its card was deleted by its creator: the save is out of reach with it, and returns if the card does.
  if (!world) return c.json({ error: "Session not found" }, 404);
  // Creator or accepted editor collaborator (folded into the world load above).
  const viewerIsEditor = worldRows[0]?.viewerCanEdit === true;
  if (world && !viewerIsEditor && worldRows[0]?.viewerInAudience !== true) {
    return c.json({ error: "You no longer have access to this card.", code: "WORLD_ACCESS_ENDED" }, 403);
  }
  // A removed collaborator's old playtest of a never-published card: the card
  // is no longer theirs to open. (A tester taken off the list keeps the
  // read-only transcript below, and a story room's members read the host's.)
  if (world && !roomMember && draftAccessEnded(world, currentUser, viewerIsEditor || worldRows[0]?.viewerWasTester === true)) {
    return c.json({ error: "You no longer have access to this card.", code: "WORLD_ACCESS_ENDED" }, 403);
  }
  const parentSessionName = parentRows[0]?.name ?? null;
  const childBranches = childBranchRows;

  // Determine if this session should be read-only (unpublished world, not its
  // creator or one of its editors)
  const isCreator = world ? world.creatorId === currentUser.id : false;
  // The card's team (creator, editor collaborators) never reads it read-only.
  const isTeam = isCreator || viewerIsEditor;
  // The remaining reads depend only on what is loaded by now: started together, awaited in their old order.
  const activeTesterRead = world?.status === "unpublished" && !isTeam ? isActiveWorldTester(world.id, currentUser.id) : null;
  const pendingEditRead = world && viewerSeesWorkingCopy(world.status, world.creatorId, currentUser.id, viewerIsEditor)
    ? getPendingEdit(world.id) : null;
  for (const read of [activeTesterRead, pendingEditRead]) read?.catch(() => {});

  const sessionPersona = captureSessionPersona(await personaRead);

  // A tester taken off the list (or whose world stopped being testable) keeps
  // their transcript, read-only, exactly like a player of an unpublished world.
  const testingEnded = world && !isTeam ? worldRows[0]?.viewerPassesTesterGate !== true : false;
  // An unpublished card stays playable for its current testers (in development again).
  const unpublishedForViewer = world?.status === "unpublished" && !isTeam && !(await activeTesterRead!);
  const isReadOnly = world ? (unpublishedForViewer || testingEnded) && !isTeam : false;

  // Creator-only preview parity: when the creator plays/previews their OWN
  // published world and a material edit is held for review, the live
  // `worlds.schema` still serves the last-approved content. But the author's own
  // edits should take effect immediately for the author, so render the held
  // working copy here — mirroring the state-seed overlay at session creation
  // (see POST /api/sessions) and the prompt overlay in messages.ts. Without this
  // the rootComponent/entries render from the approved schema, so held edits
  // look like no-ops and the creator thinks their Studio edits silently failed.
  // Players and non-creators never hit this branch, so they keep getting the
  // live approved schema until an admin approves.
  let renderSchema = (world?.schema ?? null) as unknown as WorldDefinition | null;
  if (pendingEditRead) {
    const pend = await pendingEditRead;
    if (pend?.schema) renderSchema = pend.schema as unknown as WorldDefinition;
  }

  // Migrated once for the state, the asset scan and the opening refresh below (it was run for each; none of
  // them changes the definition, and the migration is deterministic).
  const renderDef = world && renderSchema ? migrateWorldDefinition(renderSchema as unknown as WorldDefinition) : null;
  // What the creator keeps for their club, as this save plays it: the player's standing, or in a story room its
  // lowest player's (lib/member-parts.ts). The state, the files to preload and the opening come from what is left.
  // A Studio playtest at a tier (POST above): the creator sees what that player gets, read once for the three uses here.
  const playAs = isTeam && renderDef ? await sessionPlayAs(sessionId, currentUser.id) : null;
  const clubView = world && renderDef ? await clubLockView(world, renderDef, currentUser.id, { team: isTeam, sessionId, playAs }) : null;
  const playDef = renderDef && clubView?.withheld
    ? withoutClubLocked(renderDef, clubView.locked, clubView.standing, await assetUrlsFor(clubView.locked))
    : renderDef;
  const normalizedState = playDef
    ? normalizeGameState(playDef, sessionRows[0]!.state)
    : (sessionRows[0]!.state as unknown as GameState);
  // a withheld variable's value waits in the save; it is not sent
  if (normalizedState?.metadata && "heldValues" in normalizedState.metadata) delete normalizedState.metadata.heldValues;
  const clubLocks = clubView && renderDef ? sessionClubLocks(clubView, renderDef, sessionRows[0]!.state as Partial<GameState>, world?.creatorId ?? null) : null;

  // A card that reaches play without precompiled code gets it stamped in the
  // background, so the next player's browser skips the compile.
  if (world && !isReadOnly && renderSchema === (world.schema as unknown as WorldDefinition)) {
    stampCompiledLater(world);
    // A big stamp still in the row moves to the CDN (lib/card-code/store.ts).
    moveCodeToCdnLater(world);
  }

  // If read-only, return a tombstone world (just metadata, no full schema).
  // Otherwise return the live row, overlaying the held working copy onto its
  // `schema` when the playtest-preview branch above chose the pending copy.
  // A player's copy carries the interface's compiled code without its source
  // (lib/card-code/source.ts); the creator, who may be seeing a held edit,
  // always gets the source.
  // A kept interface goes out compiled only, so it gets a compiled copy first.
  if (world && !isReadOnly) {
    // Swaps in a new schema object when it compiles, so the live copy must
    // stay the one chosen above rather than read as a held edit below.
    const usesLive = renderSchema === (world.schema as unknown as WorldDefinition);
    await compileKeptUiFor(world, currentUser.id, isTeam);
    if (usesLive) renderSchema = world.schema as unknown as WorldDefinition;
  }
  const worldData = isReadOnly && world
    ? { id: world.id, name: world.name, status: testingEnded ? "unpublished" : world.status, thumbnailUrl: world.thumbnailUrl }
    : world && renderSchema && renderSchema !== (world.schema as unknown as WorldDefinition)
      ? { ...world, schema: renderSchema as unknown as typeof world.schema }
      : world
        // Kept parts come out first, as the world read does, so only a kept
        // interface's minified copy can stand in for its source.
        ? { ...world, schema: playerSchema({ ...world, schema: redactSchemaFor(world, world.schema, currentUser.id, "play") }, { clientFormat: c.req.header(CARD_CODE_HEADER), clientRefs: c.req.header(CARD_CODE_REF_HEADER), isCreator }) }
        : world;
  // Entries the author kept never reach a player (lib/sealed-entries.ts); a
  // kept interface goes out compiled, so it keeps its compiled copy current.
  if (world && !isReadOnly) keepKeptUiStamped(world);
  if (world && worldData && "schema" in worldData) {
    (worldData as { schema: unknown }).schema = redactSchemaFor(world, worldData.schema, currentUser.id, "play");
    // Entries and folders the creator keeps for their club arrive blank, marked with the rank, to a player below it
    // (lib/member-parts.ts). A room member reads the host's save with their own standing.
    (worldData as { schema: unknown }).schema = await clubBlankSchema((worldData as { schema: unknown }).schema, world, currentUser.id, "play", { team: isTeam, playAs });
    // which parts they are is the creator's own setting
    if (!isTeam && "clubLocked" in worldData) (worldData as { clubLocked?: unknown }).clubLocked = null;
    // Whoever is sent the source compiles it, not a kept interface's minified copy.
    (worldData as { schema: unknown }).schema = withoutMinifiedStamp((worldData as { schema: unknown }).schema);
  }
  // Asset preload manifest — client emits <link rel="preload"> for priority,
  // <link rel="prefetch"> for deferred, BEFORE the sandbox iframe mounts. This
  // parallelizes CDN fetches with the iframe boot instead of serializing them
  // behind the MutationObserver pass. Suppressed for read-only tombstones
  // (we don't ship the schema in that case).
  const assetManifest = (!isReadOnly && playDef)
    ? scanAssets(playDef, sessionMessages)
    : { priority: [], deferred: [] };

  // refreshSessionGreeting returns null without writing once the save has a turn; its first step re-reads the
  // turn count. The row loaded above (primary) already has it, so a played save skips that read.
  const greeting = !isReadOnly && !roomMember && playDef && !hasTakenTurn(sessionRows[0]!.state)
    ? await refreshSessionGreeting(sessionId, currentUser.id, playDef) : null;
  if (greeting) {
    const index = sessionMessages.findIndex(message => message.id === greeting.id);
    if (index >= 0) sessionMessages[index] = { ...greeting, createdAt: greeting.createdAt?.toISOString() ?? null };
  }
  // The chat reattaches its story room from this (host after a reload, members on entry).
  const storyRoom = await storyRoomRead;
  const personaAccount = hostAccountRead ? (await hostAccountRead)[0] ?? {} : currentUser;
  applyPersonaMetadataToState(normalizedState, sessionPersona.persona, personaAccount);
  return c.json({
    data: {
      ...sessionRows[0]!,
      ...(roomMember ? { roomMember: true } : {}),
      ...(storyRoom ? { storyRoomCode: storyRoom.code } : {}),
      sessionPersona: { ...sessionPersona, selectionVersion: sessionRows[0]!.sessionPersona?.selectionVersion ?? "" },
      currentUser: {
        id: currentUser.id,
        name: currentUser.name,
        username: currentUser.username,
        displayUsername: currentUser.displayUsername,
        image: currentUser.image,
      },
      readOnly: isReadOnly,
      // What the card's interface may read as api.club (read-only; never a variable).
      club: await cardClubFor(world, currentUser.id, { team: isTeam, playAs, club: await openClubRead }),
      // The openings this player does not get, and whether the save stands in member content they no longer have.
      clubLocks: isReadOnly ? null : clubLocks,
      greeting,
      state: normalizedState as unknown as Record<string, unknown>,
      world: worldData,
      messages: sessionMessages,
      // Full history size — larger than messages.length when the inline window
      // was capped. The client uses it for turn counts and to decide whether a
      // "load earlier" affordance is needed.
      messageTotal,
      parentSessionName,
      childBranches,
      assetManifest,
    },
  });
});

// DELETE /api/sessions/:id
sessionRoutes.delete("/:id", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");

  const trashId = crypto.randomUUID();
  const result = await db.transaction(tx => deleteSessionsKeepingUsage(
    statement => tx.execute(statement), currentUser.id, { sessionId }, trashId,
  ));

  if (result.length === 0) {
    return c.json({ error: "Session not found" }, 404);
  }
  purgeExpiredTrash(statement => db.execute(statement)).catch(() => {});
  purgeDeletedWorlds(statement => db.execute(statement)).catch(() => {});

  return c.json({ data: { deleted: true, trashId } });
});

// POST /api/sessions/trash/:batchId/restore — put one delete back: its saves, and its library entry if it had one.
sessionRoutes.post("/trash/:batchId/restore", async (c) => {
  const currentUser = c.get("user");
  const batchId = c.req.param("batchId");
  if (batchId.startsWith(TRASHED_CARD_PREFIX)) {
    // One of their own cards. It was only hidden, so it returns with every save on it (lib/world-trash.ts).
    const worldId = batchId.slice(TRASHED_CARD_PREFIX.length);
    const card = await db.transaction(tx => restoreWorld(statement => tx.execute(statement), currentUser.id, worldId));
    if (!card) return c.json({ error: "Nothing to restore" }, 404);
    flagWrite(currentUser.id);
    return c.json({ data: { saves: 0, worldIds: [worldId], card: true } });
  }
  const restored = await db.transaction(tx =>
    restoreTrash(statement => tx.execute(statement), currentUser.id, batchId));
  if (!restored) return c.json({ error: "Nothing to restore" }, 404);
  flagWrite(currentUser.id);
  return c.json({ data: restored });
});

// PUT /api/sessions/:id/pin { pinned } — pin a save to the top of the picker.
// Leaves updatedAt alone: pinning is not playing.
sessionRoutes.put("/:id/pin", async (c) => {
  const currentUser = c.get("user");
  const body = await c.req.json<{ pinned?: unknown }>().catch(() => ({} as { pinned?: unknown }));
  if (typeof body.pinned !== "boolean") return c.json({ error: "pinned must be true or false" }, 400);
  // Narrow RETURNING through SQL: the full row carries the whole game state.
  const pinned = await db.execute<{ pinned_at: string | null }>(sql`
    UPDATE play_sessions SET pinned_at = ${body.pinned ? sql`(now() AT TIME ZONE 'UTC')` : sql`NULL`}
    WHERE id = ${c.req.param("id")} AND user_id = ${currentUser.id}
    RETURNING to_char(pinned_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS pinned_at
  `);
  const row = pinned.rows[0];
  if (!row) return c.json({ error: "Session not found" }, 404);
  return c.json({ data: { pinnedAt: row.pinned_at } });
});

/** Who the save last said the player is. Two fields, not the whole game state. */
async function savedIdentity(sessionId: string) {
  const [row] = await db.select({
    personaActive: sql<boolean>`COALESCE(${playSessions.state} -> 'metadata' ->> 'personaActive', 'false') = 'true'`,
    personaName: sql<string | null>`${playSessions.state} -> 'metadata' ->> 'personaName'`,
  }).from(playSessions).where(eq(playSessions.id, sessionId));
  return row ?? null;
}

// PUT /api/sessions/:id/persona — in-chat selection overrides only this save.
sessionRoutes.put("/:id/persona", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  if (!body || !(body.personaId === null || typeof body.personaId === "string")) {
    return c.json({ error: "personaId must be a string or null" }, 400);
  }
  if (body.expectedVersion !== undefined && (typeof body.expectedVersion !== "string" || body.expectedVersion.length > 64)) return c.json({ error: "Invalid persona version" }, 400);
  const result = await setSessionPersona(currentUser.id, sessionId, body.personaId, body.expectedVersion);
  if ("error" in result) return c.json({ error: result.error }, result.error === "Persona selection changed" ? 409 : 404);
  const greeting = await refreshSessionGreeting(sessionId, currentUser.id);
  // Preserve the legacy data.persona field for older clients.
  return c.json({ data: { greeting, ...result.data, ...personaIdentityReceipt(sessionId, { personaLocked: true, sessionPersona: result.data }, currentUser, await savedIdentity(sessionId)) } });

});

// PUT /api/sessions/:id/persona-lock — opt one session into or out of a fixed persona.
sessionRoutes.put("/:id/persona-lock", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body.locked !== "boolean") {
    return c.json({ error: "locked must be a boolean" }, 400);
  }
  if (body.locked && !(body.personaId === null || typeof body.personaId === "string")) {
    return c.json({ error: "personaId must be a string or null when locking" }, 400);
  }
  if (body.expectedVersion !== undefined && (typeof body.expectedVersion !== "string" || body.expectedVersion.length > 64)) return c.json({ error: "Invalid persona version" }, 400);
  const result = await setSessionPersonaLock(currentUser.id, sessionId, body.locked, body.personaId, body.expectedVersion);
  if ("error" in result) return c.json({ error: result.error }, result.error === "Persona selection changed" ? 409 : 404);
  const greeting = await refreshSessionGreeting(sessionId, currentUser.id);
  return c.json({ data: { ...personaIdentityReceipt(sessionId, result.data, currentUser, await savedIdentity(sessionId)), greeting } });
});

const isPlainRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

// PATCH /api/sessions/:id/state — update session state
sessionRoutes.patch("/:id/state", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");
  const raw = await c.req.json<{ state: Record<string, unknown> }>();

  // Build the world definition BEFORE taking the row lock. The world schema is
  // stable for the request, so fetching + migrating it (a multi-MB JSONB detoast
  // + CPU) INSIDE the FOR UPDATE would pin the connection + row lock across slow
  // work — a primary-pool-saturation driver. Only the state read-modify-write
  // below needs the lock. user_id is immutable, so checking ownership here is
  // equivalent to checking it inside the lock.
  const [meta] = await db
    .select({ worldId: playSessions.worldId, userId: playSessions.userId })
    .from(playSessions)
    .where(eq(playSessions.id, sessionId))
    .limit(1);
  // The owner, or a member of the session's open story room (variables only).
  const writer = meta ? await sessionStateWriter(meta, sessionId, currentUser.id) : null;
  if (!meta || !writer) {
    return c.json({ error: "Session not found" }, 404);
  }
  if (writer.kind === "rate-limited") {
    c.header("Retry-After", String(writer.retryAfter));
    return c.json({ error: "rate-limited", retryAfter: writer.retryAfter }, 429);
  }
  // Background work a member's press starts is the host's bill: none past the host's limit.
  const hostBilled = writer.kind === "owner" || !writer.overCap;
  const body: { state: Record<string, unknown> } = writer.kind === "owner"
    ? raw
    : { state: raw?.state?.variables && typeof raw.state.variables === "object" ? { variables: raw.state.variables } : {} };
  // Version-stamped cache of the parsed definition (lib/world-def-cache.ts):
  // this path ran ~1M times a week and each call detoasted the multi-MB world
  // schema. A creator playtesting their own published world still gets the held
  // WORKING COPY (see resolveSessionWorldSchema for why that matters).
  const worldDef = await loadSessionWorldDef(meta.worldId, meta.userId, { sessionId });
  if (!worldDef) {
    return c.json({ error: "World not found" }, 404);
  }

  // Row-level lock so a concurrent execute-action / message-turn / state-patch
  // can't read-modify-write the same session state and lose updates. Taken
  // NOWAIT and retried from Node (lib/session-lock.ts) so a patch that lands
  // mid-turn never pins a database connection while it waits.
  let result;
  try {
    result = await withSessionRowLock(sessionId, async (tx, row) => {
    const currentState = row.state;
    // The stored state normalized once, for every reader below (each used to build the same snapshot; none of
    // them changes it).
    const currentNormalized = normalizeGameState(worldDef, currentState);
    // 每个玩家各一份: a friend's values go to their own seat, never the host's or another friend's.
    if (writer.kind === "member" && isPlainRecord((body.state as { variables?: unknown }).variables)) {
      body.state = {
        variables: routeGuestWrite(worldDef, currentNormalized.variables,
          (body.state as { variables: Record<string, unknown> }).variables, currentUser.id, currentUser.name ?? ""),
      };
    }
    const mergedState = mergeGameStatePatch(worldDef, currentState, body.state);

    // 副本 run boundaries — the frontend's own gate flips travel THIS road
    // (在逃命 closes a dungeon by patching active-dungeon-id from the death
    // screen). Detected on the same lock so the ledger and the state that
    // moved it commit together.
    const runTransitions = detectRunTransitions(
      worldDef.worldbooks,
      currentNormalized,
      mergedState,
    );
    const transitioned = runTransitions.opened.length > 0 || runTransitions.closed.length > 0;
    // The run ledger rides on the same locked row (the lock helper carries state only). Only two things use it: a
    // module opening or closing here, and the generation handed to a worker this patch wakes (below, after the
    // commit: the same pure dueWorkers call, which with nothing closed gets no closed records). Most patches do
    // neither, so the ledger is read, still under the lock, only when one of them will. A dueWorkers that throws
    // reads it too, and throws again after the commit exactly as before.
    let wakesWorker = false;
    if (!transitioned && hostBilled) {
      try {
        wakesWorker = dueWorkers({ worldDef, prevState: currentNormalized, nextState: mergedState, closedRecords: [], turnCount: mergedState.turnCount }).length > 0;
      } catch {
        wakesWorker = true;
      }
    }
    let ledgerRow: RunMemories | null = null;
    if (transitioned || wakesWorker) {
      const memoryRows = await tx.execute(sql`SELECT run_memories FROM play_sessions WHERE id = ${sessionId}`);
      ledgerRow = (memoryRows.rows[0] as { run_memories?: RunMemories | null } | undefined)?.run_memories ?? null;
    }
    const lockedRow = { state: currentState, run_memories: ledgerRow };
    let closedRecords: ReturnType<typeof applyRunTransitions>["closedRecords"] = [];
    let nextRunMemories: Record<string, unknown> | undefined;
    if (transitioned) {
      // A patch has no message of its own — the boundary is the newest
      // message's timestamp for CLOSES (the run's last narrated moment) and
      // "now" for OPENS (the run's first message will come after this patch).
      const [lastMsg] = await tx
        .select({ createdAt: messages.createdAt })
        .from(messages)
        .where(eq(messages.sessionId, sessionId))
        .orderBy(desc(messages.createdAt))
        .limit(1);
      const closeBoundary = (lastMsg?.createdAt ?? new Date()).toISOString();
      const openBoundary = new Date().toISOString();
      const afterCloses = applyRunTransitions(
        ensureActiveRunMemories(lockedRow.run_memories, worldDef.worldbooks, currentNormalized, closeBoundary),
        { opened: [], closed: runTransitions.closed },
        closeBoundary,
      );
      const afterOpens = applyRunTransitions(
        afterCloses.memories,
        { opened: runTransitions.opened, closed: [] },
        openBoundary,
      );
      closedRecords = afterCloses.closedRecords;
      nextRunMemories = afterOpens.memories as unknown as Record<string, unknown>;
    }

    const updatedAt = new Date();
    // Not .returning(): that parsed the whole row back (the state just written, megabytes on some saves, plus the
    // run ledger and the memories) and sent it all out again on every patch. Clients read the id and the state;
    // the row is locked, so what was written is what is there.
    await tx
      .update(playSessions)
      .set({
        state: mergedState as unknown as Record<string, unknown>,
        ...(nextRunMemories !== undefined ? { runMemories: nextRunMemories } : {}),
        updatedAt,
      })
      .where(eq(playSessions.id, sessionId));
    const ledger = (nextRunMemories ?? lockedRow.run_memories) as { generation?: string } | null;
    return {
      data: { id: sessionId, userId: meta.userId, worldId: meta.worldId, state: mergedState as unknown as Record<string, unknown>, updatedAt },
      runGeneration: ledger?.generation, closedRecords, nextState: mergedState, prevState: currentNormalized,
    };
    }, c.req.header('X-Yumina-State-Acknowledgement') === 'required'
      ? { acknowledged: { userId: meta.userId, signal: c.req.raw.signal } } : undefined);
  } catch (err) {
    if (err instanceof SessionBusyError) {
      c.header("Retry-After", "2");
      return c.json({ error: "session_busy", retryAfterMs: err.retryAfterMs }, 409);
    }
    throw err;
  }
  if (result === SESSION_NOT_FOUND) return c.json({ error: "Session not found" }, 404);
  if (hostBilled) for (const record of result.closedRecords ?? []) {
    const book = (worldDef.worldbooks ?? []).find((wb) => wb.id === record.bookId);
    if (book) {
      scheduleRunSummary({
        sessionId,
        userId: meta.userId,
        worldName: worldDef.name,
        book,
        record,
      });
    }
  }
  if (hostBilled) for (const { book, cause } of dueWorkers({
    worldDef,
    prevState: result.prevState,
    nextState: result.nextState,
    closedRecords: result.closedRecords ?? [],
    turnCount: result.nextState?.turnCount,
  })) {
    scheduleWorkerRun({
      sessionId,
      userId: meta.userId,
      worldName: worldDef.name,
      worldDef,
      book,
      state: result.nextState,
      cause,
      expectedGeneration: result.runGeneration,
    });
  }
  if (body.state && typeof body.state === "object" && "variables" in body.state) {
    void publishRoomState(sessionId, (result.nextState as { variables?: unknown } | undefined)?.variables, currentUser.id);
  }
  return c.json({ data: result.data });
});

// POST /api/sessions/:id/context — inject one-shot context for next AI turn
sessionRoutes.post("/:id/context", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");
  const body = await c.req.json<{ message: string; role?: string }>();

  if (!body.message || typeof body.message !== "string") {
    return c.json({ error: "message is required" }, 400);
  }

  // Row-level lock so a concurrent execute-action / message-turn can't clobber
  // the pendingContext we append here. NOWAIT + retry from Node (see
  // lib/session-lock.ts) — never pins a connection while the row is held.
  let result;
  try {
    result = await withSessionRowLock(sessionId, async (tx, row) => {
      if (row.userId !== currentUser.id) return { notOwner: true as const };

      // Append to metadata.pendingContext in session state
      const state = row.state;
      const metadata = (state.metadata ?? {}) as Record<string, unknown>;
      const existing = (metadata.pendingContext ?? []) as Array<{ message: string; role: string }>;
      const updated = [...existing, { message: body.message, role: body.role ?? "system" }];

      await tx
        .update(playSessions)
        .set({
          state: {
            ...state,
            metadata: { ...metadata, pendingContext: updated },
          } as unknown as Record<string, unknown>,
          updatedAt: new Date(),
        })
        .where(eq(playSessions.id, sessionId));
      return { ok: true as const };
    });
  } catch (err) {
    if (err instanceof SessionBusyError) {
      c.header("Retry-After", "2");
      return c.json({ error: "session_busy", retryAfterMs: err.retryAfterMs }, 409);
    }
    throw err;
  }

  if (result === SESSION_NOT_FOUND || "notOwner" in result) return c.json({ error: "Session not found" }, 404);
  return c.json({ ok: true });
});

// POST /api/sessions/:id/execute-action — fire an action:fired event from a
// custom-UI action button. Server-authoritative: evaluates reactions with the
// real ruleState (cooldowns / max-fire), applies + chains effects, persists.
// Silent state mutation only — returns updated variables / notifications / audio.
sessionRoutes.post("/:id/execute-action", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");
  const body = await c.req.json<{ actionId?: string; params?: unknown; clock?: unknown; state?: unknown }>().catch(() => null);
  // A clock tick (behaviours that run every N seconds) instead of a button.
  const clock = typeof body?.clock === "number" && Number.isFinite(body.clock) && body.clock >= 1 ? Math.floor(body.clock) : null;
  if (!body || (clock === null && (typeof body.actionId !== "string" || !body.actionId))) {
    return c.json({ error: "actionId is required" }, 400);
  }
  // What the button passed in (商品, 价格): plain values only.
  const params = body.params && typeof body.params === "object" && !Array.isArray(body.params)
    ? Object.fromEntries(Object.entries(body.params as Record<string, unknown>).slice(0, 30)
        .filter(([, v]) => typeof v === "string" || typeof v === "number" || typeof v === "boolean")
        .map(([k, v]) => [k.slice(0, 60), typeof v === "string" ? v.slice(0, 500) : v]))
    : null;
  // The card's variable writes made just before the press, the same body a
  // PATCH /state would carry (variables only). Saved under the same lock, ahead
  // of the behavior, so the press costs one request instead of a save and then
  // the press. The reply says it saved them; a client that hears nothing saves
  // them the old way.
  const stateVariables = clock === null && body?.state && typeof body.state === "object" && !Array.isArray(body.state)
    && isPlainRecord((body.state as { variables?: unknown }).variables)
    ? (body.state as { variables: Record<string, unknown> }).variables
    : null;

  // Build the world definition BEFORE the row lock (see /state note above): the
  // world detoast + migrate is slow and stable, so keeping it out of the FOR
  // UPDATE avoids pinning the connection + row lock across it. Only the
  // reaction-chain state read-modify-write needs the lock.
  const [meta] = await db
    .select({ worldId: playSessions.worldId, userId: playSessions.userId })
    .from(playSessions)
    .where(eq(playSessions.id, sessionId))
    .limit(1);
  // The owner, or a member of the session's open story room pressing a button
  // on the card's screen. The clock is the owner's alone: one tick per room.
  const writer = meta ? await sessionStateWriter(meta, sessionId, currentUser.id) : null;
  if (!meta || !writer || (writer.kind !== "owner" && clock !== null)) {
    return c.json({ error: "Session not found" }, 404);
  }
  if (writer.kind === "rate-limited") {
    c.header("Retry-After", String(writer.retryAfter));
    return c.json({ error: "rate-limited", retryAfter: writer.retryAfter }, 429);
  }
  // Background work a member's press starts is the host's bill: none past the host's limit.
  const hostBilled = writer.kind === "owner" || !writer.overCap;
  // Cached parsed definition — see the /state handler above.
  const worldDef = await loadSessionWorldDef(meta.worldId, meta.userId, { sessionId });
  if (!worldDef) {
    return c.json({ error: "World not found" }, 404);
  }

  let result;
  try {
    // Row-level lock so concurrent actions / messages don't clobber state.
    // NOWAIT + retry from Node (lib/session-lock.ts).
    result = await withSessionRowLock(sessionId, async (tx, row) => {
    const currentState = row.state;
    const memoryRows = await tx.execute(sql`SELECT run_memories FROM play_sessions WHERE id = ${sessionId}`);
    const lockedActionRow = { state: currentState, run_memories: (memoryRows.rows[0] as { run_memories?: RunMemories | null } | undefined)?.run_memories ?? null };
    // Before anything changed: what run boundaries and background workers compare against.
    const gameState = normalizeGameState(worldDef, currentState);
    // The writes first, merged exactly as PATCH /state merges them (a friend's go to their own seat).
    const startState = stateVariables
      ? mergeGameStatePatch(worldDef, currentState, {
          variables: writer.kind === "member"
            ? routeGuestWrite(worldDef, gameState.variables, stateVariables, currentUser.id, currentUser.name ?? "")
            : stateVariables,
        })
      : gameState;

    const stateManager = new GameStateManager(worldDef, startState);
    const runResult = runReactionChain(
      reactionEvaluator,
      stateManager,
      [clock !== null ? { type: "clock:every", seconds: clock } : { ...buildActionFiredEvent(body.actionId!), ...(params ? { params } : {}) }],
      worldDef.reactions ?? [],
      worldDef.rules ?? [],
      {
        worldbooks: worldDef.worldbooks,
        // 每个玩家各一份: a press changes the presser's own values; the clock is everyone's.
        players: clock !== null ? "all" : writer.kind === "owner" ? "host" : { userId: currentUser.id, name: currentUser.name ?? undefined },
      },
    );

    // A fired reaction may stash one-shot context (tell-ai) for the AI to read
    // on the player's NEXT message — it does not start a turn on its own.
    appendPendingContext(stateManager, runResult.contextMessages);

    const finalState = stateManager.getSnapshot();

    // 副本 run boundaries — a fired behavior can flip a runScoped gate too.
    const runTransitions = detectRunTransitions(worldDef.worldbooks, gameState, finalState);
    let closedRecords: ReturnType<typeof applyRunTransitions>["closedRecords"] = [];
    let nextRunMemories: Record<string, unknown> | undefined;
    if (runTransitions.opened.length > 0 || runTransitions.closed.length > 0) {
      const [lastMsg] = await tx
        .select({ createdAt: messages.createdAt })
        .from(messages)
        .where(eq(messages.sessionId, sessionId))
        .orderBy(desc(messages.createdAt))
        .limit(1);
      const closeBoundary = (lastMsg?.createdAt ?? new Date()).toISOString();
      const afterCloses = applyRunTransitions(
        ensureActiveRunMemories(lockedActionRow.run_memories, worldDef.worldbooks, gameState, closeBoundary),
        { opened: [], closed: runTransitions.closed },
        closeBoundary,
      );
      const afterOpens = applyRunTransitions(
        afterCloses.memories,
        { opened: runTransitions.opened, closed: [] },
        new Date().toISOString(),
      );
      closedRecords = afterCloses.closedRecords;
      nextRunMemories = afterOpens.memories as unknown as Record<string, unknown>;
    }

    await tx
      .update(playSessions)
      .set({
        state: finalState as unknown as Record<string, unknown>,
        ...(nextRunMemories !== undefined ? { runMemories: nextRunMemories } : {}),
        updatedAt: new Date(),
      })
      .where(eq(playSessions.id, sessionId));

    return {
      data: {
        variables: finalState.variables,
        state: finalState,
        changes: runResult.changes,
        notifications: runResult.notifications,
        audio: runResult.audioEffects,
        firedIds: runResult.firedIds,
        ...(stateVariables ? { stateSaved: true } : {}),
      },
      closedRecords,
      prevState: gameState,
      nextState: finalState,
      expectedGeneration: (nextRunMemories as RunMemories | undefined)?.generation ?? lockedActionRow.run_memories?.generation,
    };
    });
  } catch (err) {
    if (err instanceof SessionBusyError) {
      c.header("Retry-After", "2");
      return c.json({ error: "session_busy", retryAfterMs: err.retryAfterMs }, 409);
    }
    throw err;
  }
  if (result === SESSION_NOT_FOUND) return c.json({ error: "Session not found" }, 404);
  if (hostBilled) for (const record of result.closedRecords ?? []) {
    const book = (worldDef.worldbooks ?? []).find((wb) => wb.id === record.bookId);
    if (book) {
      scheduleRunSummary({
        sessionId,
        userId: meta.userId,
        worldName: worldDef.name,
        book,
        record,
      });
    }
  }
  if (hostBilled) for (const { book, cause } of dueWorkers({
    worldDef,
    prevState: result.prevState,
    nextState: result.nextState,
    closedRecords: result.closedRecords ?? [],
    turnCount: result.nextState?.turnCount,
  })) {
    scheduleWorkerRun({
      sessionId,
      userId: meta.userId,
      worldName: worldDef.name,
      worldDef,
      book,
      state: result.nextState,
      cause,
      expectedGeneration: result.expectedGeneration,
    });
  }
  if (stateVariables || (result.data.changes?.length ?? 0) > 0) void publishRoomState(sessionId, result.data.variables, currentUser.id);
  return c.json({ data: result.data });
});

// POST /api/sessions/:id/quiet-tick — the open game's clock. Asks the card's
// quiet stations (worker trigger { on: "quiet" }) whether this stretch of
// silence is worth a line. Cheap when nothing is due: one session read.
sessionRoutes.post("/:id/quiet-tick", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");
  const [meta] = await db
    .select({ worldId: playSessions.worldId, userId: playSessions.userId })
    .from(playSessions)
    .where(eq(playSessions.id, sessionId))
    .limit(1);
  if (!meta || meta.userId !== currentUser.id) {
    return c.json({ error: "Session not found" }, 404);
  }
  const worldDef = await loadSessionWorldDef(meta.worldId, currentUser.id, { sessionId });
  if (!worldDef) return c.json({ error: "World not found" }, 404);
  const body = await c.req.json<{ scene?: unknown; call?: unknown }>().catch(() => ({} as { scene?: unknown; call?: unknown }));
  // `call`: the player's screen calling one AI by id or name (trigger "ui").
  const call = typeof body.call === "string" ? body.call.slice(0, 200) : null;
  const result = await runQuietTick({ sessionId, userId: currentUser.id, world: worldDef, scene: normalizeLiveScene(body.scene), call });
  // An AI kept for the creator's club above this player's rank: say so, rather than that there is none.
  if (call && !result.ran && result.reason === "none") {
    const locked = await lockedAiCall(meta.worldId, currentUser.id, call, { sessionId });
    if (locked) return c.json({ data: { ran: false, reason: "club_only", ai: { id: locked.id }, rankId: locked.rankId, rankName: locked.rankName } satisfies QuietTickResult });
  }
  return c.json({ data: result });
});

// POST /api/sessions/:id/player-state — 跨存档保留: the open game saves the
// values of variables that persist for this player (lib/player-state.ts).
sessionRoutes.post("/:id/player-state", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");
  const [meta] = await db
    .select({ worldId: playSessions.worldId, userId: playSessions.userId })
    .from(playSessions)
    .where(eq(playSessions.id, sessionId))
    .limit(1);
  if (!meta || meta.userId !== currentUser.id) return c.json({ error: "Session not found" }, 404);
  const worldDef = await loadSessionWorldDef(meta.worldId, currentUser.id, { sessionId });
  if (!worldDef) return c.json({ error: "World not found" }, 404);
  const body = await c.req.json<{ values?: unknown }>().catch(() => ({} as { values?: unknown }));
  if (!body.values || typeof body.values !== "object" || Array.isArray(body.values)) return c.json({ error: "values must be an object" }, 400);
  const saved = await savePlayerValues(currentUser.id, meta.worldId, worldDef, body.values as Record<string, unknown>);
  return c.json({ data: { saved: Object.keys(saved) } });
});

// POST /api/sessions/:id/ai-call — the card's screen calls one of its AIs
// (api.callAi(name, input)) and gets the answer back: text, the fields it was
// asked for, and whatever the answer changed (lib/ai-call.ts).
sessionRoutes.post("/:id/ai-call", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");
  const [meta] = await db
    .select({ worldId: playSessions.worldId, userId: playSessions.userId })
    .from(playSessions)
    .where(eq(playSessions.id, sessionId))
    .limit(1);
  if (!meta || meta.userId !== currentUser.id) {
    return c.json({ error: "Session not found" }, 404);
  }
  const worldDef = await loadSessionWorldDef(meta.worldId, currentUser.id, { sessionId });
  if (!worldDef) return c.json({ error: "World not found" }, 404);
  const body = await c.req.json<{ ai?: unknown; input?: unknown; scene?: unknown }>().catch(() => ({} as { ai?: unknown; input?: unknown; scene?: unknown }));
  if (typeof body.ai !== "string" || !body.ai.trim()) return c.json({ error: "Name the AI to call" }, 400);
  const input = typeof body.input === "string" ? body.input : body.input === undefined || body.input === null ? "" : JSON.stringify(body.input);
  // The request's own signal goes with it: a screen that has moved on (api.callAi's `signal`) or a
  // closed tab stops the model, and an answer that arrives after that is not written anywhere.
  const result = await runAiCall({ sessionId, userId: currentUser.id, world: worldDef, ai: body.ai.slice(0, 200), input, scene: normalizeLiveScene(body.scene), signal: c.req.raw.signal });
  // An AI kept for the creator's club above this player's rank answers "club_only", never "not found", so the
  // card's screen can offer the club (lib/member-parts.ts).
  if (!result.ok && result.reason === "not-found") {
    const locked = await lockedAiCall(meta.worldId, currentUser.id, body.ai.slice(0, 200), { sessionId });
    if (locked) return c.json({ data: { ok: false, reason: "club_only", ai: { id: locked.id }, rankId: locked.rankId, rankName: locked.rankName } satisfies AiCallResult });
  }
  return c.json({ data: result });
});

// POST /api/sessions/:id/memory — the card's screen adds a line to a memory
// the card declares for the game to write to (api.addToMemory(id, line)). No
// model runs; an AI that names the memory reads its last lines (lib/ai-call.ts).
sessionRoutes.post("/:id/memory", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");
  const [meta] = await db
    .select({ worldId: playSessions.worldId, userId: playSessions.userId })
    .from(playSessions)
    .where(eq(playSessions.id, sessionId))
    .limit(1);
  if (!meta || meta.userId !== currentUser.id) {
    return c.json({ error: "Session not found" }, 404);
  }
  const worldDef = await loadSessionWorldDef(meta.worldId, currentUser.id, { sessionId });
  if (!worldDef) return c.json({ error: "World not found" }, 404);
  const body = await c.req.json<{ memory?: unknown; line?: unknown }>().catch(() => ({} as { memory?: unknown; line?: unknown }));
  if (typeof body.memory !== "string" || !body.memory.trim()) return c.json({ error: "Name the memory to add to" }, 400);
  const line = body.line && typeof body.line === "object" && !Array.isArray(body.line) ? (body.line as { who?: unknown; text?: unknown; data?: unknown }) : { text: body.line };
  const result = await addSessionMemoryLine({ sessionId, userId: currentUser.id, world: worldDef, memory: body.memory.slice(0, 128), line });
  return c.json({ data: result });
});

// POST /api/sessions/:id/group-reply — the next voice of a group chat. The
// open game asks after each answer lands, until the room has had its say.
sessionRoutes.post("/:id/group-reply", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");
  const [meta] = await db
    .select({ worldId: playSessions.worldId, userId: playSessions.userId })
    .from(playSessions)
    .where(eq(playSessions.id, sessionId))
    .limit(1);
  if (!meta || meta.userId !== currentUser.id) {
    return c.json({ error: "Session not found" }, 404);
  }
  const worldDef = await loadSessionWorldDef(meta.worldId, currentUser.id, { sessionId });
  if (!worldDef) return c.json({ error: "World not found" }, 404);
  const body = await c.req.json<{ model?: unknown; scene?: unknown }>().catch(() => ({} as { model?: unknown; scene?: unknown }));
  const result = await runGroupReply({
    sessionId,
    userId: currentUser.id,
    world: worldDef,
    model: typeof body.model === "string" ? body.model : null,
    scene: normalizeLiveScene(body.scene),
  });
  return c.json({ data: result });
});

// POST /api/sessions/:id/extract-memories — extract persistent memories from session
sessionRoutes.post("/:id/extract-memories", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");

  const sessionRows = await db
    .select()
    .from(playSessions)
    .where(
      and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id))
    );

  if (sessionRows.length === 0) {
    return c.json({ error: "Session not found" }, 404);
  }

  const session = sessionRows[0]!;
  await resolvePersonaForSession(session);

  // Need an OpenAI key for the extraction model
  const keyRows = await db
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.userId, currentUser.id), eq(apiKeys.provider, "openai")));

  if (keyRows.length === 0) {
    // Try openrouter as fallback
    const orKeys = await db
      .select()
      .from(apiKeys)
      .where(and(eq(apiKeys.userId, currentUser.id), eq(apiKeys.provider, "openrouter")));

    if (orKeys.length === 0) {
      return c.json({ error: "API key required for memory extraction" }, 400);
    }

    const apiKey = decryptApiKey(orKeys[0]!.encryptedKey, orKeys[0]!.keyIv, orKeys[0]!.keyTag);
    if (!apiKey) return c.json({ error: "Failed to decrypt API key" }, 500);
    const memories = await extractMemories(sessionId, session.worldId, currentUser.id, apiKey);
    return c.json({ data: { extracted: memories.length, memories } });
  }

  const apiKey = decryptApiKey(keyRows[0]!.encryptedKey, keyRows[0]!.keyIv, keyRows[0]!.keyTag);
  if (!apiKey) return c.json({ error: "Failed to decrypt API key" }, 500);
  const memories = await extractMemories(sessionId, session.worldId, currentUser.id, apiKey);
  return c.json({ data: { extracted: memories.length, memories } });
});

// GET /api/sessions/:id/memories — get persistent memories for this world+user
// GET /api/sessions/:id/values — the variables as they stand now, and nothing
// else. A turn whose background AIs write values reads them again with this
// once they are likely done (the full GET /:id carries the message window).
sessionRoutes.get("/:id/values", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");
  let [row] = await db
    .select({ state: playSessions.state, updatedAt: playSessions.updatedAt })
    .from(playSessions)
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id)))
    .limit(1);
  if (!row && await canReadSessionAsRoomMember(sessionId, currentUser.id)) {
    [row] = await db.select({ state: playSessions.state, updatedAt: playSessions.updatedAt }).from(playSessions).where(eq(playSessions.id, sessionId)).limit(1);
  }
  if (!row) return c.json({ error: "Session not found" }, 404);
  const variables = (row.state as { variables?: Record<string, unknown> } | null)?.variables ?? {};
  return c.json({ data: { variables, updatedAt: row.updatedAt } });
});

sessionRoutes.get("/:id/memories", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");

  const sessionRows = await db
    .select()
    .from(playSessions)
    .where(
      and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id))
    );

  if (sessionRows.length === 0) {
    return c.json({ error: "Session not found" }, 404);
  }

  const memories = await loadWorldMemories(sessionRows[0]!.worldId, currentUser.id);
  return c.json({ data: memories });
});

// PATCH /api/sessions/:id — rename session
sessionRoutes.patch("/:id", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");
  const body = await c.req.json<{ name?: string }>();

  if (body.name && body.name.length > MAX_SESSION_NAME) {
    return c.json({ error: `Session name must be ${MAX_SESSION_NAME} characters or fewer` }, 400);
  }
  const trimmed = body.name?.trim().slice(0, MAX_SESSION_NAME) || null;

  const result = await db
    .update(playSessions)
    .set({ name: trimmed, updatedAt: new Date() })
    .where(
      and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id))
    )
    .returning();

  if (result.length === 0) {
    return c.json({ error: "Session not found" }, 404);
  }

  return c.json({ data: result[0] });
});

// Revert a session to a specific message (delete everything after it).
// Extracted from the Hono route so it can be unit-tested directly, exactly
// like branchSession. The route below is a thin wrapper.
//   messageId omitted → revert the last assistant+user exchange.
export async function revertSession(args: {
  userId: string;
  /** The caller's site role: an admin keeps reading drafts they review. */
  userRole?: string;
  sessionId: string;
  messageId?: string;
  /** persist:"player" values the open game sent along (see playerValuesForRewind). */
  playerValues?: unknown;
}): Promise<{
  status: number;
  body: {
    /** variablesRestored is false when no snapshot survives at or before the
     *  target, so the live variables were kept instead of rewound. */
    data?: { state: Record<string, unknown>; messages: unknown[]; messageTotal: number; variablesRestored: boolean };
    error?: string;
    code?: "WORLD_ACCESS_ENDED";
  };
}> {
  const { userId, sessionId } = args;

  // Verify ownership
  const sessionRows = await db
    .select()
    .from(playSessions)
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, userId)));

  if (sessionRows.length === 0) {
    return { status: 404, body: { error: "Session not found" } };
  }

  const session = sessionRows[0]!;
  // Resolve before the timeline transaction: the shared resolver reads through
  // the primary connection, which must not be acquired again from inside tx.
  const currentPersona = await resolvePersonaForSession(session);
  // The live audience (follower + tester gate, which also ends a never-published
  // card for someone no longer working on it); editor collaborators pass.
  const worldRows = await db.select({ world: worldRowColumns, viewerCanEdit: viewerCanEditSql(userId), viewerCanReadFollowers: worldPlayAccessSql(userId) }).from(worlds).where(eq(worlds.id, session.worldId));
  if (worldRows[0] && !worldRows[0].viewerCanReadFollowers && worldRows[0].viewerCanEdit !== true) {
    return { status: 403, body: { error: "You no longer have access to this card.", code: "WORLD_ACCESS_ENDED" } };
  }
  if (worldRows.length === 0) return { status: 404, body: { error: "World not found" } };

  // Creator's (or an editor's) revert must normalize against the held working copy (not live),
  // or working-copy-only setup vars get stripped. See resolveSessionWorldSchema.
  const rawWorldDef = (await resolveSessionWorldSchema(worldRows[0]!.world, workingCopyViewerId(worldRows[0]!.world, userId, worldRows[0]!.viewerCanEdit === true))) as unknown as WorldDefinition;
  const worldDef = migrateWorldDefinition(rawWorldDef);
  // 跨存档保留: read before the transaction (it uses the primary connection).
  const keptPlayerValues = await playerValuesForRewind(userId, session.worldId, worldDef, args.playerValues);

  const result = await db.transaction(async (tx) => {
    // The timeline boundary, its messages and its memory ledger must move
    // together. A background worker waits on this same session row lock.
    const [session] = await tx.select().from(playSessions)
      .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, userId))).for("update");
    if (!session) return { status: 404, body: { error: "Session not found" } };

    // Timeline metadata only: do not load every stored swipe/state into Node.
    const allMessages = await tx
      .select({ id: messages.id, role: messages.role, createdAt: messages.createdAt,
        compacted: messages.compacted, summaryceptionCompacted: messages.summaryceptionCompacted })
      .from(messages)
      .where(eq(messages.sessionId, sessionId))
      .orderBy(asc(messages.createdAt), asc(messages.id));

    if (allMessages.length === 0) {
      return { status: 400, body: { error: "No messages to revert" } };
    }

    let targetIdx: number;

    if (args.messageId) {
      // Revert to a specific message — keep this message, delete everything after
      targetIdx = allMessages.findIndex((m) => m.id === args.messageId);
      if (targetIdx === -1) {
        return { status: 404, body: { error: "Message not found" } };
      }
    } else {
      // No messageId — revert the last exchange (find second-to-last assistant, or greeting)
      // Find the last assistant message
      let lastAssistantIdx = -1;
      for (let i = allMessages.length - 1; i >= 0; i--) {
        if (allMessages[i]!.role === "assistant") {
          lastAssistantIdx = i;
          break;
        }
      }
      if (lastAssistantIdx === -1) {
        return { status: 400, body: { error: "No assistant message to revert" } };
      }

      // Target = the user message before the last assistant, or the message before the last pair
      // Effectively, find the message right before the user+assistant pair
      const userBeforeIdx = lastAssistantIdx > 0 && allMessages[lastAssistantIdx - 1]!.role === "user"
        ? lastAssistantIdx - 1
        : lastAssistantIdx;

      // Target is the message BEFORE the pair we want to delete
      targetIdx = userBeforeIdx - 1;

      if (targetIdx < 0) {
        // Nothing left — will reinitialize from world defaults
        targetIdx = -1;
      }
    }

    // Delete all messages after the target
    const toDelete = targetIdx >= 0 ? allMessages.slice(targetIdx + 1) : allMessages;

    if (toDelete.length === 0) {
      return { status: 400, body: { error: "Nothing to revert" } };
    }

    const idsToDelete = toDelete.map((m) => m.id);
    await tx.delete(messages).where(inArray(messages.id, idsToDelete));

    // Find the state to restore. Walk backwards from the target message to the
    // most recent stateSnapshot. Only assistant messages carry a snapshot — user
    // messages never do — so reverting onto a user message must fall back to the
    // preceding assistant turn's snapshot, NOT to world defaults (which would
    // silently wipe every variable back to its default). Mirrors branchSession's
    // backward walk so revert and branch restore state identically.
    let restoredState: Record<string, unknown> | null = null;
    let variablesRestored = true;
    if (targetIdx >= 0) {
      // The tail has been deleted in this transaction, so the newest surviving
      // snapshot is the backward walk's result. Still bound the read to the
      // retained target (resolved in PostgreSQL to keep microsecond precision)
      // so a row appended by a concurrent writer can never be picked up.
      const targetId = allMessages[targetIdx]!.id;
      const target = sql`(SELECT created_at, id FROM messages WHERE session_id = ${sessionId} AND id = ${targetId})`;
      const [snapshot] = await tx.select({ id: messages.id, stateSnapshot: messages.stateSnapshot })
        .from(messages)
        .where(and(eq(messages.sessionId, sessionId), isNotNull(messages.stateSnapshot),
          sql`(${messages.createdAt}, ${messages.id}) <= ${target}`))
        .orderBy(desc(messages.createdAt), desc(messages.id)).limit(1);
      if (snapshot) {
        // Past the retention window the snapshot is a sparse checkpoint: roll
        // it forward through the replies between it and the target. Only the
        // active swipe's ledger is read, not the swipes' text.
        const replies = await tx.select({
          role: messages.role,
          stateChanges: sql<unknown>`COALESCE(
            NULLIF(${messages.swipes} -> COALESCE(${messages.activeSwipeIndex}, 0) -> 'stateChanges', 'null'::jsonb),
            ${messages.stateChanges})`,
        }).from(messages)
          .where(and(eq(messages.sessionId, sessionId), eq(messages.role, "assistant"),
            sql`(${messages.createdAt}, ${messages.id}) > (SELECT created_at, id FROM messages
              WHERE session_id = ${sessionId} AND id = ${snapshot.id})`,
            sql`(${messages.createdAt}, ${messages.id}) <= ${target}`))
          .orderBy(asc(messages.createdAt), asc(messages.id));
        restoredState = rewindState([{ role: "assistant", stateSnapshot: snapshot.stateSnapshot }, ...replies]);
      }
    }

    if (!restoredState) {
      if (targetIdx >= 0 && session.state) {
        // The target message survives but its snapshot (and every older one) was
        // dropped by the per-session snapshot cap (history pruned before
        // checkpoints existed). Don't zero the player's variables — fall back to
        // the live session state, mirroring branchSession's fallback, and tell
        // the client the variables did not move.
        restoredState = session.state as Record<string, unknown>;
        variablesRestored = false;
      } else {
        // Full reset (no target), or a session that genuinely has no state —
        // re-initialize from world defaults.
        const stateManager = new GameStateManager(worldDef);
        restoredState = stateManager.getSnapshot() as unknown as Record<string, unknown>;
      }
    }

    restoredState = normalizeGameState(worldDef, restoredState) as unknown as Record<string, unknown>;
    // 跨存档保留: variables that persist for the player keep their current values.
    restoredState = withPlayerValues(worldDef, restoredState as unknown as GameState, keptPlayerValues) as unknown as Record<string, unknown>;

    // Setup-scoped choices (e.g. the pre-game cast the player picked) are session
    // config, not narrative state — a revert must not reset them to world defaults.
    // Carry them forward from the live session state over the restored snapshot.
    restoredState = preserveSetupScopedVariables(
      worldDef.variables,
      session.state as { variables?: Record<string, unknown> } | null,
      restoredState,
    );

    // Restoring social history creates a fresh incarnation; late old replies cannot enter it.
    restoredState = renewSocialEpoch(restoredState, randomUUID());
    const [account] = await tx.select().from(user).where(eq(user.id, userId));
    applyPersonaMetadataToState(restoredState, currentPersona, account ?? {});

    // Extensions stop their queued jobs and reset their derived per-session state
    // (summaries, memory). The story summary is always dropped on revert (then
    // re-derived iff over the trigger); session memory / summaryception keep when
    // still valid. The fields merge into this one atomic update with the state.
    // The lag-one rule (memory must not cover the newest surviving reply, or
    // regenerating that reply reads its own facts back) is enforced inside the
    // memory rebuild itself — see memoryLagGuard and the session-memory hook.
    // This call site no longer passes a hint for it.
    const invalidation = collectExtensionInvalidation({
      reason: "session-revert",
      sessionId,
      userId,
      session,
      removedMessages: toDelete.map((m) => ({
        id: m.id,
        compacted: m.compacted,
        summaryceptionCompacted: m.summaryceptionCompacted,
      })),
    });

    const boundaryAt = (allMessages[targetIdx]?.createdAt ?? new Date()).toISOString();
    const runMemories = restoreRunMemories(
      targetIdx < 0 ? null : session.runMemories as RunMemories | null,
      worldDef.worldbooks,
      restoredState as unknown as GameState,
      boundaryAt,
      randomUUID(),
    );
    // Update session state + clear stale generated context
    await tx
      .update(playSessions)
      .set({
        state: restoredState,
        runMemories: runMemories as unknown as Record<string, unknown>,
        ...invalidation.sessionFields,
        updatedAt: new Date(),
      })
      .where(eq(playSessions.id, sessionId));

    const page = await loadMessagePage(tx, sessionId, SESSION_MESSAGES_WINDOW);
    return { status: 200, body: { data: {
      state: restoredState, messages: page.messages, messageTotal: targetIdx + 1, variablesRestored,
    } }, invalidation };
  });
  if ("invalidation" in result) await result.invalidation?.runAfter();
  return { status: result.status, body: result.body };
}

// POST /api/sessions/:id/revert — revert to a specific message (delete everything after it)
// Body: { messageId?: string } — if omitted, reverts the last assistant+user exchange
sessionRoutes.post("/:id/revert", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");
  const body = (await c.req.json().catch(() => ({}))) as { messageId?: string; playerValues?: unknown };

  const result = await revertSession({
    userId: currentUser.id,
    userRole: currentUser.role ?? undefined,
    sessionId,
    messageId: body.messageId,
    playerValues: body.playerValues,
  });
  return c.json(result.body, result.status as 200 | 400 | 403 | 404);
});

// POST /api/sessions/:id/restart — full reset: clear messages, state, memories, re-insert greeting
sessionRoutes.post("/:id/restart", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");

  // Verify ownership
  const sessionRows = await db
    .select()
    .from(playSessions)
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id)));

  if (sessionRows.length === 0) {
    return c.json({ error: "Session not found" }, 404);
  }

  const session = sessionRows[0]!;
  await resolvePersonaForSession(session);

  // Load world definition
  const worldRows = await db.select({ world: worldRowColumns, viewerCanEdit: viewerCanEditSql(currentUser.id), viewerCanReadFollowers: worldPlayAccessSql(currentUser.id) }).from(worlds).where(eq(worlds.id, session.worldId));
  if (worldRows.length === 0) return c.json({ error: "World not found" }, 404);
  // The live audience (follower + tester gate, which also ends a never-published
  // card for someone no longer working on it); editor collaborators pass.
  if (!worldRows[0]!.viewerCanReadFollowers && worldRows[0]!.viewerCanEdit !== true) {
    return c.json({ error: "You no longer have access to this card.", code: "WORLD_ACCESS_ENDED" }, 403);
  }

  // Creator's (or an editor's) restart rebuilds greeting + state from the held working copy
  // (not live), so working-copy-only vars/greetings apply. See resolveSessionWorldSchema.
  const rawWorldDef = (await resolveSessionWorldSchema(worldRows[0]!.world, workingCopyViewerId(worldRows[0]!.world, currentUser.id, worldRows[0]!.viewerCanEdit === true))) as unknown as WorldDefinition;
  // A restart starts on an opening this player (or the room's lowest player) has: one kept for the club below
  // their rank is no swipe, and a save that was on it starts on the first one they have (lib/member-parts.ts).
  const worldDef = await clubFilterDef(migrateWorldDefinition(rawWorldDef), worldRows[0]!.world, currentUser.id, { team: worldRows[0]!.viewerCanEdit === true, sessionId });
  // 跨存档保留: a restart is a new playthrough, which starts from what the
  // player kept (as a new chat does), not from the defaults.
  const restartBody = (await c.req.json().catch(() => ({}))) as { playerValues?: unknown };
  const keptPlayerValues = await playerValuesForRewind(currentUser.id, session.worldId, worldDef, restartBody.playerValues);

  // Prepare the new opening before locking and replacing the old timeline.
  const stateManager = new GameStateManager(worldDef);
  for (const [k, v] of Object.entries(keptPlayerValues)) stateManager.set(k, v as never);
  const resetPersona = await resolvePersonaForSession(session);
  applyPersonaMetadata(stateManager, resetPersona ?? null, {
    username: currentUser.username,
    displayUsername: currentUser.displayUsername,
    name: currentUser.name,
    image: currentUser.image,
  });
  const baseInitialState = stateManager.getSnapshot();

  // Greeting "scenario presets" — mirror the session-create path so a RESTART
  // also seeds each opening's initialVariables (and stamps activeGreetingId).
  // Without this, restart gave every swipe the same base snapshot, so switching
  // openings changed neither the frontend variables nor the AI's <game-state>.
  const promptBuilder = new PromptBuilder();
  const restartGreetingEntries = promptBuilder.buildGreetingEntries(worldDef);
  const snapshotForGreeting = (g: WorldEntry | undefined): GameState => {
    if (!g) return baseInitialState;
    const sm = new GameStateManager(worldDef);
    applyPersonaMetadata(sm, resetPersona ?? null, {
      username: currentUser.username,
      displayUsername: currentUser.displayUsername,
      name: currentUser.name,
      image: currentUser.image,
    });
    for (const [k, v] of Object.entries(g.initialVariables ?? {})) sm.set(k, v);
    for (const [k, v] of Object.entries(keptPlayerValues)) sm.set(k, v as never);
    const snap = sm.getSnapshot();
    snap.activeGreetingId = g.id;
    return snap;
  };
  // The active (first) opening's snapshot becomes the live session state.
  const initialState = snapshotForGreeting(restartGreetingEntries[0]);

  // 5. Reset session state + clear extension-derived context. A restart is a
  // fresh run — the extensions' invalidation fields wipe summaries/memory in
  // this same atomic update, and runAfter unmarks compacted messages + clears
  // summaryception snippets (without this, the old story's snippets kept
  // injecting the previous playthrough into the new prompts).
  const restartInvalidation = collectExtensionInvalidation({ reason: "session-restart", sessionId });
  const greetings = restartGreetingEntries.map((entry, index) => promptBuilder.buildGreetings(worldDef, snapshotForGreeting(entry))[index]!);
  const restarted = await db.transaction(async (tx) => {
    const [locked] = await tx.select({ id: playSessions.id }).from(playSessions)
      .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id))).for("update");
    if (!locked) return null;
    const existingMsgs = await tx.select().from(messages).where(eq(messages.sessionId, sessionId)).orderBy(asc(messages.createdAt));
    const firstAssistant = greetings.length ? existingMsgs.find((m) => m.role === "assistant") : undefined;
    await tx.delete(messages).where(firstAssistant
      ? and(eq(messages.sessionId, sessionId), ne(messages.id, firstAssistant.id))
      : eq(messages.sessionId, sessionId));
    await tx.delete(worldMemories)
      .where(and(eq(worldMemories.worldId, session.worldId), eq(worldMemories.userId, currentUser.id)));
    const startedAt = firstAssistant?.createdAt ?? new Date();
    await tx
      .update(playSessions)
      .set({
        state: initialState as unknown as Record<string, unknown>,
        ...restartInvalidation.sessionFields,
        runMemories: restoreRunMemories(null, worldDef.worldbooks, initialState, startedAt.toISOString(), randomUUID()) as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      })
      .where(eq(playSessions.id, sessionId));

    // 6. Update existing greeting in-place or insert new one (with multi-greeting swipes)
    let greetingMessage = null;
    if (greetings.length > 0) {
      // Each swipe carries its OWN opening's snapshot (base + that opening's
      // initialVariables + activeGreetingId), aligned index-for-index with the
      // greeting strings — so switching openings applies that route's variables.
      const swipes = greetings.map((content, i) => ({
        content,
        stateSnapshot: snapshotForGreeting(restartGreetingEntries[i]) as unknown as Record<string, unknown>,
        createdAt: new Date().toISOString(),
      }));
      if (firstAssistant) {
        await tx
          .update(messages)
          .set({
            content: greetings[0]!,
            swipes,
            activeSwipeIndex: 0,
            stateSnapshot: initialState as unknown as Record<string, unknown>,
          })
          .where(eq(messages.id, firstAssistant.id));
        greetingMessage = { ...firstAssistant, content: greetings[0]!, swipes, activeSwipeIndex: 0, stateSnapshot: initialState as unknown as Record<string, unknown> };
      } else {
        const result = await tx
          .insert(messages)
          .values({
            sessionId,
            role: "assistant",
            content: greetings[0]!,
            stateSnapshot: initialState as unknown as Record<string, unknown>,
            swipes,
            activeSwipeIndex: 0,
            createdAt: startedAt,
          })
          .returning();
        greetingMessage = result[0] ?? null;
      }
    }
    return { greetingMessage };
  });
  if (!restarted) return c.json({ error: "Session not found" }, 404);
  await restartInvalidation.runAfter();

  return c.json({
    data: {
      state: initialState,
      messages: restarted.greetingMessage ? [restarted.greetingMessage] : [],
    },
  });
});

// ─── Branching ──────────────────────────────────────────────────────

// node-postgres encodes the Bind message's parameter count as an int16, so a
// single multi-row INSERT breaks the wire protocol past 65,535 bound values
// (pg reports it as "bind message has N parameter formats but 0 parameters").
// Message rows bind ~18 columns each, which made branching fail for every
// session past ~3.6k messages. Same total work, split into protocol-safe
// chunks inside the caller's transaction.
const INSERT_CHUNK_ROWS = 1_000;
function chunkRows<T>(rows: T[], size = INSERT_CHUNK_ROWS): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

export async function branchSession(args: {
  userId: string;
  /** The caller's site role: an admin keeps reading drafts they review. */
  userRole?: string;
  sessionId: string;
  messageId: string;
  /** The new chat's name (cleaned by cleanSaveName); without one it is "<parent> · 分支 N". */
  name?: string | null;
  /** persist:"player" values the open game sent along (see playerValuesForRewind). */
  playerValues?: unknown;
}): Promise<{
  status: 201 | 400 | 403 | 404 | 500;
  body: {
    data?: {
      sessionId: string; name: string | null; parentSessionId: string | null; branchedFromMessageId: string | null;
      /** False when no snapshot survives at or before the branch point (the parent's live variables were kept). */
      variablesRestored: boolean;
    };
    error?: string;
    code?: "WORLD_ACCESS_ENDED";
  };
}> {
  // Verify ownership
  const sessionRows = await db
    .select()
    .from(playSessions)
    .where(and(eq(playSessions.id, args.sessionId), eq(playSessions.userId, args.userId)));

  if (sessionRows.length === 0) {
    return { status: 404, body: { error: "Session not found" } };
  }

  const parent = sessionRows[0]!;

  // Load all parent messages in order
  const allMessages = await db
    .select()
    .from(messages)
    .where(eq(messages.sessionId, args.sessionId))
    .orderBy(asc(messages.createdAt));

  const branchIdx = allMessages.findIndex((m) => m.id === args.messageId);
  if (branchIdx === -1) {
    return { status: 404, body: { error: "Message not found in this session" } };
  }

  const messagesToCopy = allMessages.slice(0, branchIdx + 1);

  // Pre-generate the branch's message ids so cross-references that point at
  // PARENT message ids — the session-memory processed pointer and the cloned
  // snippets' source-message ids — can be remapped onto the branch's own rows.
  const idMap = new Map(messagesToCopy.map((m) => [m.id, randomUUID()]));

  // Determine the state at the branch point: the latest stateSnapshot at or
  // before it, rolled forward to it when that snapshot is a sparse checkpoint
  // (same rewind as revertSession). With none left, keep the parent's live
  // state and tell the client the variables did not move.
  const rewound = rewindState(messagesToCopy.map((m) => ({
    role: m.role,
    stateSnapshot: m.stateSnapshot as Record<string, unknown> | null,
    stateChanges: activeStateChanges(m),
  })));
  const branchState: Record<string, unknown> = rewound ?? parent.state as Record<string, unknown>;

  // Load world def to normalize the branch state against the current schema
  // (variables the world no longer declares get dropped; missing defaults are
  // filled in). This keeps branches valid even when the world has evolved
  // since the pivot message was recorded.
  // The live audience (follower + tester gate, which also ends a never-published
  // card for someone no longer working on it); editor collaborators pass.
  const worldRows = await db.select({ world: worldRowColumns, viewerCanEdit: viewerCanEditSql(args.userId), viewerCanReadFollowers: worldPlayAccessSql(args.userId) }).from(worlds).where(eq(worlds.id, parent.worldId));
  if (worldRows[0] && !worldRows[0].viewerCanReadFollowers && worldRows[0].viewerCanEdit !== true) {
    return { status: 403, body: { error: "You no longer have access to this card.", code: "WORLD_ACCESS_ENDED" } };
  }
  if (worldRows.length === 0) {
    return { status: 404, body: { error: "World not found" } };
  }
  // Branch normalizes against the working copy when the creator (or an editor)
  // has a held edit, so working-copy-only vars survive the branch. See resolveSessionWorldSchema.
  const branchSchema = await resolveSessionWorldSchema(worldRows[0]!.world, workingCopyViewerId(worldRows[0]!.world, args.userId, worldRows[0]!.viewerCanEdit === true));
  const worldDef = migrateWorldDefinition(branchSchema as unknown as WorldDefinition);
  // 跨存档保留: variables that persist for the player keep their current
  // values in the branch; only the story's own variables go back.
  const keptPlayerValues = await playerValuesForRewind(args.userId, parent.worldId, worldDef, args.playerValues);
  const normalizedState = withPlayerValues(worldDef, normalizeGameState(worldDef, branchState), keptPlayerValues);

  // ── Summary/compaction consistency (Q2, 2026-06-10) ──────────────────────
  // Invariant: every compacted=true message in the BRANCH must be covered by
  // the BRANCH's summary — compacted messages are excluded from prompt
  // assembly on the assumption the summary replaces them.
  //
  //   parent:  [m1 m2 m3 m4]ᶜᵒᵐᵖᵃᶜᵗᵉᵈ m5 m6 m7     summary covers m1-m4
  //   branch @ m6  → summary valid (covers only copied messages)   → KEEP
  //   branch @ m2  → summary describes m3,m4 the branch never had  → DROP
  //                  + reset compacted flags so m1,m2 re-enter prompts
  //
  // Check both flags and coverage: manual summaries can cover raw messages
  // without marking them compacted. Unknown legacy coverage is dropped.
  // Same rule for the summaryception variant, which additionally must CLONE
  // its snippet rows — before this, branches copied summaryceptionCompacted
  // flags but never the snippets, leaving a silent context hole on every
  // summaryception branch.
  const compactedBeyondBranch = allMessages.some((m, i) => i > branchIdx && m.compacted);
  // Manual regeneration may summarize raw rows without setting compacted.
  // Both the coverage pointer and flags must fit inside the copied prefix.
  const keepSummary = hasStorySummary(parent.summary) && !compactedBeyondBranch
    && parent.summaryCoversUntilMessageId != null && idMap.has(parent.summaryCoversUntilMessageId);
  const summaryceptionBeyondBranch = allMessages.some((m, i) => i > branchIdx && m.summaryceptionCompacted);
  const parentSnippets = await db
    .select()
    .from(summaryceptionSnippets)
    .where(eq(summaryceptionSnippets.sessionId, args.sessionId));
  // Keeping flags without their snippets would be the pre-existing hole; flags
  // without ANY snippets (legacy broken branches) get healed to raw messages.
  const keepSummaryception = !summaryceptionBeyondBranch && parentSnippets.length > 0;

  // Structured session memory is a rolling latest-state pointer (no range
  // gating), valid in the branch iff the turn it last processed is among the
  // copied messages — its facts derive only from turns up to that message. The
  // pointer references a PARENT message id, so it's remapped to the clone in the
  // insert below. A mid-flight update is fine: the job moved the pointer to the
  // turn it is folding when it started, so a copied pointer still proves the
  // stored (older) memory describes copied turns only (same rule as
  // invalidateForRevert — revert and branch must agree).
  // The pointer MAY be the branch tip itself (branching at the exact turn the
  // memory last folded): kept anyway — wiping destroyed the whole accumulated
  // memory for a one-exchange lag-one bend, the same tradeoff the revert path
  // makes; a swipe/edit of a covered tip stamps the stale-confession.
  const memProcId = parent.sessionMemoryProcessedMessageId;
  const keepSessionMemory =
    parent.sessionMemory != null &&
    memProcId != null &&
    idMap.has(memProcId);

  const parentPersona = captureSessionPersona(await resolvePersonaForSession(parent));
  const [account] = await db.select().from(user).where(eq(user.id, args.userId));
  applyPersonaMetadataToState(normalizedState, parentPersona.persona, account ?? {});
  const parentDisplayName = parent.name ?? "session";

  // Wrap the three writes (session + messages + memories) in one transaction
  // so a mid-operation failure can't leave an orphan branch row with no
  // messages behind. touchLibraryLastPlayed stays outside — it's bookkeeping
  // and must not roll back the branch on a library-update hiccup.
  const newSession = await db.transaction(async (tx) => {
    // Serialize concurrent branch attempts for the same parent session so
    // branch numbering is computed after the previous insert commits.
    await tx.execute(sql`
      SELECT pg_advisory_xact_lock(
        hashtext(${args.userId}),
        hashtext(${args.sessionId})
      )
    `);

    // The caller's name, else generate one — "<parent name> · 分支 N"
    let branchName = cleanSaveName(args.name);
    if (!branchName) {
      const existingBranches = await tx
        .select({ count: count() })
        .from(playSessions)
        .where(eq(playSessions.parentSessionId, args.sessionId));
      const branchNumber = (existingBranches[0]?.count ?? 0) + 1;
      branchName = `${parentDisplayName} · 分支 ${branchNumber}`;
    }

    const [inserted] = await tx
      .insert(playSessions)
      .values({
        userId: args.userId,
        worldId: parent.worldId,
        sessionPersona: parentPersona,
        personaLocked: parent.personaLocked,
        state: normalizedState as unknown as Record<string, unknown>,
        runMemories: restoreRunMemories(
          parent.runMemories as RunMemories | null,
          worldDef.worldbooks,
          normalizedState,
          (messagesToCopy.at(-1)?.createdAt ?? new Date()).toISOString(),
          randomUUID(),
        ) as unknown as Record<string, unknown>,
        summary: keepSummary ? parent.summary : null,
        summaryCoversUntilMessageId: keepSummary ? idMap.get(parent.summaryCoversUntilMessageId!)! : null,
        summaryUpdatedAt: keepSummary ? parent.summaryUpdatedAt : null,
        summaryTokenCount: keepSummary ? parent.summaryTokenCount : null,
        summaryModel: parent.summaryModel,
        stateGuardEnabled: parent.stateGuardEnabled,
        stateGuardModel: parent.stateGuardModel,
        summaryceptionModel: parent.summaryceptionModel,
        summaryImplementation: parent.summaryImplementation,
        summaryMode: parent.summaryMode,
        summaryIncluded: parent.summaryIncluded,
        summaryTriggerTokens: parent.summaryTriggerTokens,
        summaryRecentTailTokens: parent.summaryRecentTailTokens,
        summaryceptionIncluded: parent.summaryceptionIncluded,
        sessionMemoryIncluded: parent.sessionMemoryIncluded,
        sessionMemoryModel: parent.sessionMemoryModel,
        // Keep structured session memory only when valid for the branch (see
        // keepSessionMemory). Carry its bookkeeping so the branch's memory is
        // self-consistent; the processed pointer is remapped to the cloned id.
        sessionMemory: keepSessionMemory ? parent.sessionMemory : null,
        sessionMemoryProcessedMessageId: keepSessionMemory ? idMap.get(memProcId!)! : null,
        sessionMemorySourceHash: keepSessionMemory ? parent.sessionMemorySourceHash : null,
        sessionMemoryUpdatedAt: keepSessionMemory ? parent.sessionMemoryUpdatedAt : null,
        sessionMemoryStaleAt: keepSessionMemory ? parent.sessionMemoryStaleAt : null,
        // The player's own pinned notes are session config, not derived state:
        // a branch continues the same story, so it inherits them unconditionally.
        sessionMemoryPinned: parent.sessionMemoryPinned,
        name: branchName,
        parentSessionId: args.sessionId,
        branchedFromMessageId: args.messageId,
      })
      .returning();

    if (!inserted) {
      throw new Error("Failed to insert branch session");
    }

    // What the card itself saved (sessionStorage: contact lists, in-card chats) as it stood at the branch point:
    // up to the next message of the parent, or as it is now when the branch is taken from the last message.
    await copySessionStorageToBranch(tx, args.sessionId, inserted.id, allMessages[branchIdx + 1]?.createdAt ?? null);

    // Session lore is configuration-style state: a branch receives a
    // point-in-time copy and then diverges independently from its parent.
    const parentLore = await tx
      .select()
      .from(sessionLoreEntries)
      .where(eq(sessionLoreEntries.sessionId, args.sessionId));
    if (parentLore.length > 0) {
      await tx.insert(sessionLoreEntries).values(parentLore.map((entry) => ({
        id: randomUUID(),
        sessionId: inserted.id,
        kind: entry.kind,
        baseEntryId: entry.baseEntryId,
        name: entry.name,
        content: entry.content,
        enabled: entry.enabled,
        alwaysSend: entry.alwaysSend,
        keywords: entry.keywords,
        matchWholeWords: entry.matchWholeWords,
      })));
    }

    // Clone messages with fresh ids
    if (messagesToCopy.length > 0) {
      const messageRows =
        messagesToCopy.map((m) => ({
          id: idMap.get(m.id)!,
          sessionId: inserted.id,
          role: m.role,
          content: m.content,
          status: m.status,
          errorMessage: m.errorMessage,
          stateChanges: m.stateChanges as Record<string, unknown> | null,
          swipes: m.swipes as Array<{
            content: string;
            stateChanges?: Record<string, unknown>;
            stateSnapshot?: Record<string, unknown>;
            createdAt: string;
            model?: string;
            tokenCount?: number;
          }>,
          activeSwipeIndex: m.activeSwipeIndex ?? 0,
          model: m.model,
          tokenCount: m.tokenCount,
          generationTimeMs: m.generationTimeMs,
          // Flags only survive when their covering summary/snippets do —
          // otherwise the message must re-enter prompt assembly as raw text.
          compacted: keepSummary ? m.compacted : false,
          summaryceptionCompacted: keepSummaryception ? m.summaryceptionCompacted : false,
          stateSnapshot: m.stateSnapshot as Record<string, unknown> | null,
          attachments: m.attachments as Array<{ type: string; mimeType: string; name: string; url: string }> | null,
          createdAt: m.createdAt ?? new Date(),
        }));
      for (const chunk of chunkRows(messageRows)) {
        await tx.insert(messages).values(chunk);
      }
    }

    // Clone summaryception snippets when their compacted flags survived —
    // the snippets ARE the summary content those flags point at.
    if (keepSummaryception) {
      const snippetRows = parentSnippets.map((s) => ({
        ...s,
        id: randomUUID(),
        sessionId: inserted.id,
        // Source ids referenced PARENT message rows; remap to the clones so
        // coverage stays anchored to messages that exist in the branch (the
        // source ordinals still bound the range if a legacy id is unmapped).
        sourceStartMessageId: s.sourceStartMessageId ? idMap.get(s.sourceStartMessageId) ?? null : null,
        sourceEndMessageId: s.sourceEndMessageId ? idMap.get(s.sourceEndMessageId) ?? null : null,
      }));
      for (const chunk of chunkRows(snippetRows)) {
        await tx.insert(summaryceptionSnippets).values(chunk);
      }
    }

    // Clone session-scoped memories (sessionId IS NULL memories are world-global and remain shared)
    const parentMemories = await tx
      .select()
      .from(worldMemories)
      .where(and(eq(worldMemories.sessionId, args.sessionId), eq(worldMemories.userId, args.userId)));

    if (parentMemories.length > 0) {
      await tx.insert(worldMemories).values(
        parentMemories.map((mem) => ({
          worldId: mem.worldId,
          userId: mem.userId,
          content: mem.content,
          category: mem.category,
          importance: mem.importance,
          sessionId: inserted.id,
        }))
      );
    }

    return inserted;
  });

  // Bookkeeping: touch userLibrary lastPlayedAt (outside the transaction)
  await touchLibraryLastPlayed(args.userId, parent.worldId, new Date());

  // Rebuild dropped session memory for the new branch from its copied
  // transcript, so it's populated when the user opens the branch instead of
  // empty until later turns rebuild it. Kept memory was copied intact above and
  // needs no regen. The story summary is NOT regenerated on fork: the branch's
  // copied prefix is identical to the parent up to the fork point, so a kept
  // summary still fits and a dropped one re-forms via threshold compaction.
  regenerateDroppedMemoryTiers({
    sessionId: newSession.id,
    userId: args.userId,
    session: newSession,
    keptSessionMemory: keepSessionMemory,
    regenerateStorySummary: false,
  });

  return {
    status: 201,
    body: {
      data: {
        sessionId: newSession.id,
        name: newSession.name,
        parentSessionId: newSession.parentSessionId,
        branchedFromMessageId: newSession.branchedFromMessageId,
        variablesRestored: rewound !== null,
      },
    },
  };
}

// POST /api/sessions/:id/branch — fork a new session from a specific message
// Body: { messageId: string; name?: string; playerValues?: object }
sessionRoutes.post("/:id/branch", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");
  const body = (await c.req.json().catch(() => ({}))) as { messageId?: string; name?: unknown; playerValues?: unknown };

  if (!body.messageId) {
    return c.json({ error: "messageId is required" }, 400);
  }

  const result = await branchSession({
    userId: currentUser.id,
    userRole: currentUser.role ?? undefined,
    sessionId,
    messageId: body.messageId,
    name: cleanSaveName(body.name),
    playerValues: body.playerValues,
  });
  return c.json(result.body, result.status);
});

// GET /api/sessions/:id/branch-context — return current/parent/siblings/children
// as a pre-computed branch tree slice. Used by the BranchPopover and any
// sandbox card that wants to render its own branch manager.
sessionRoutes.get("/:id/branch-context", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");
  const rd = await readOwn(currentUser.id);

  const currentRows = await rd
    .select({
      id: playSessions.id,
      name: playSessions.name,
      parentSessionId: playSessions.parentSessionId,
      branchedFromMessageId: playSessions.branchedFromMessageId,
      createdAt: playSessions.createdAt,
      updatedAt: playSessions.updatedAt,
    })
    .from(playSessions)
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id)));

  if (currentRows.length === 0) {
    return c.json({ error: "Session not found" }, 404);
  }
  const current = currentRows[0]!;

  const [parentRows, siblingRows, childRows] = await Promise.all([
    current.parentSessionId
      ? rd
          .select({
            id: playSessions.id,
            name: playSessions.name,
            parentSessionId: playSessions.parentSessionId,
            branchedFromMessageId: playSessions.branchedFromMessageId,
            createdAt: playSessions.createdAt,
            updatedAt: playSessions.updatedAt,
          })
          .from(playSessions)
          .where(and(
            eq(playSessions.id, current.parentSessionId),
            eq(playSessions.userId, currentUser.id),
          ))
      : Promise.resolve([] as Array<{
          id: string;
          name: string | null;
          parentSessionId: string | null;
          branchedFromMessageId: string | null;
          createdAt: Date;
          updatedAt: Date;
        }>),
    current.parentSessionId
      ? rd
          .select({
            id: playSessions.id,
            name: playSessions.name,
            parentSessionId: playSessions.parentSessionId,
            branchedFromMessageId: playSessions.branchedFromMessageId,
            createdAt: playSessions.createdAt,
            updatedAt: playSessions.updatedAt,
          })
          .from(playSessions)
          .where(and(
            eq(playSessions.parentSessionId, current.parentSessionId),
            ne(playSessions.id, sessionId),
            eq(playSessions.userId, currentUser.id),
          ))
          .orderBy(asc(playSessions.createdAt))
      : Promise.resolve([] as Array<{
          id: string;
          name: string | null;
          parentSessionId: string | null;
          branchedFromMessageId: string | null;
          createdAt: Date;
          updatedAt: Date;
        }>),
    rd
      .select({
        id: playSessions.id,
        name: playSessions.name,
        parentSessionId: playSessions.parentSessionId,
        branchedFromMessageId: playSessions.branchedFromMessageId,
        createdAt: playSessions.createdAt,
        updatedAt: playSessions.updatedAt,
      })
      .from(playSessions)
      .where(and(
        eq(playSessions.parentSessionId, sessionId),
        eq(playSessions.userId, currentUser.id),
      ))
      .orderBy(asc(playSessions.createdAt)),
  ]);

  const allIds = [
    current.id,
    ...parentRows.map((r) => r.id),
    ...siblingRows.map((r) => r.id),
    ...childRows.map((r) => r.id),
  ];

  const counts = allIds.length > 0
    ? await rd
        .select({ sessionId: messages.sessionId, count: count() })
        .from(messages)
        .where(inArray(messages.sessionId, allIds))
        .groupBy(messages.sessionId)
    : [];
  const countMap = new Map(counts.map((r) => [r.sessionId, Number(r.count)]));

  type BranchNode = {
    id: string;
    name: string | null;
    parentSessionId: string | null;
    branchedFromMessageId: string | null;
    messageCount: number;
    updatedAt: string;
    createdAt: string;
  };

  const toNode = (row: {
    id: string;
    name: string | null;
    parentSessionId: string | null;
    branchedFromMessageId: string | null;
    createdAt: Date | null;
    updatedAt: Date | null;
  }): BranchNode => ({
    id: row.id,
    name: row.name,
    parentSessionId: row.parentSessionId,
    branchedFromMessageId: row.branchedFromMessageId,
    messageCount: countMap.get(row.id) ?? 0,
    updatedAt: (row.updatedAt ?? new Date(0)).toISOString(),
    createdAt: (row.createdAt ?? new Date(0)).toISOString(),
  });

  return c.json({
    data: {
      current: toNode(current),
      parent: parentRows[0] ? toNode(parentRows[0]) : null,
      siblings: siblingRows.map(toNode),
      children: childRows.map(toNode),
    },
  });
});

// ─── Checkpoints ────────────────────────────────────────────────────

/** A save name a card (or player) gave: trimmed, capped like a chat name; null when blank. */
export function cleanSaveName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  return raw.replace(/\s+/g, " ").trim().slice(0, MAX_SESSION_NAME) || null;
}

// POST /api/sessions/:id/checkpoints — create checkpoint
// Body (optional): { name?: string } — without one it is "Checkpoint #N".
sessionRoutes.post("/:id/checkpoints", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");
  const body = (await c.req.json().catch(() => ({}))) as { name?: unknown };

  // Verify ownership
  const sessionRows = await db
    .select()
    .from(playSessions)
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id)));

  if (sessionRows.length === 0) {
    return c.json({ error: "Session not found" }, 404);
  }

  const session = sessionRows[0]!;
  await resolvePersonaForSession(session);

  // Snapshot all messages
  const allMessages = await db
    .select()
    .from(messages)
    .where(eq(messages.sessionId, sessionId))
    .orderBy(asc(messages.createdAt));

  // The card's own name, else auto-name: "Checkpoint #N"
  let name = cleanSaveName(body.name);
  if (!name) {
    const [existing] = await db
      .select({ count: count() })
      .from(checkpoints)
      .where(eq(checkpoints.sessionId, sessionId));
    name = `Checkpoint #${(existing?.count ?? 0) + 1}`;
  }

  const result = await db
    .insert(checkpoints)
    .values({
      sessionId,
      name,
      messages: allMessages as unknown as Array<Record<string, unknown>>,
      state: session.state as Record<string, unknown>,
      summary: session.summary,
    })
    .returning();

  return c.json({
    data: {
      ...result[0]!,
      messageCount: allMessages.length,
    },
  }, 201);
});

// GET /api/sessions/:id/checkpoints — list checkpoints for session
sessionRoutes.get("/:id/checkpoints", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");

  // Verify ownership
  const sessionRows = await db
    .select()
    .from(playSessions)
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id)));

  if (sessionRows.length === 0) {
    return c.json({ error: "Session not found" }, 404);
  }

  const result = await db
    .select()
    .from(checkpoints)
    .where(eq(checkpoints.sessionId, sessionId))
    .orderBy(desc(checkpoints.createdAt));

  // Return lightweight list (without full message snapshots)
  const list = result.map((cp) => ({
    id: cp.id,
    name: cp.name,
    messageCount: (cp.messages as unknown[]).length,
    createdAt: cp.createdAt,
  }));

  return c.json({ data: list });
});

// PATCH /api/sessions/:id/checkpoints/:checkpointId — rename checkpoint
// Body: { name: string } (blank is refused; a save always has a name).
sessionRoutes.patch("/:id/checkpoints/:checkpointId", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");
  const checkpointId = c.req.param("checkpointId");
  const body = (await c.req.json().catch(() => ({}))) as { name?: unknown };
  const name = cleanSaveName(body.name);
  if (!name) return c.json({ error: "name is required" }, 400);

  const [owned] = await db
    .select({ id: playSessions.id })
    .from(playSessions)
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id)));
  if (!owned) return c.json({ error: "Session not found" }, 404);

  const [renamed] = await db
    .update(checkpoints)
    .set({ name })
    .where(and(eq(checkpoints.id, checkpointId), eq(checkpoints.sessionId, sessionId)))
    .returning();
  if (!renamed) return c.json({ error: "Checkpoint not found" }, 404);
  return c.json({ data: { id: renamed.id, name: renamed.name } });
});

// POST /api/sessions/:id/checkpoints/:checkpointId/restore — restore checkpoint
// Body (optional): { playerValues?: object } — see playerValuesForRewind.
sessionRoutes.post("/:id/checkpoints/:checkpointId/restore", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");
  const checkpointId = c.req.param("checkpointId");
  const body = (await c.req.json().catch(() => ({}))) as { playerValues?: unknown };

  // Verify ownership
  const sessionRows = await db
    .select()
    .from(playSessions)
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id)));

  if (sessionRows.length === 0) {
    return c.json({ error: "Session not found" }, 404);
  }

  // Load checkpoint
  const cpRows = await db
    .select()
    .from(checkpoints)
    .where(and(eq(checkpoints.id, checkpointId), eq(checkpoints.sessionId, sessionId)));

  if (cpRows.length === 0) {
    return c.json({ error: "Checkpoint not found" }, 404);
  }

  await resolvePersonaForSession(sessionRows[0]!);
  const checkpoint = cpRows[0]!;
  const snapshotMessages = checkpoint.messages as unknown as Array<Record<string, unknown>>;
  const worldRows = await db.select({ world: worldRowColumns, viewerCanEdit: viewerCanEditSql(currentUser.id), viewerCanReadFollowers: worldPlayAccessSql(currentUser.id) }).from(worlds).where(eq(worlds.id, sessionRows[0]!.worldId));
  if (worldRows.length === 0) return c.json({ error: "World not found" }, 404);
  // The live audience (follower + tester gate, which also ends a never-published
  // card for someone no longer working on it); editor collaborators pass.
  if (!worldRows[0]!.viewerCanReadFollowers && worldRows[0]!.viewerCanEdit !== true) {
    return c.json({ error: "You no longer have access to this card.", code: "WORLD_ACCESS_ENDED" }, 403);
  }

  // Creator's (or an editor's) checkpoint restore normalizes against the held working copy so
  // working-copy-only vars aren't stripped. See resolveSessionWorldSchema.
  const cpSchema = await resolveSessionWorldSchema(worldRows[0]!.world, workingCopyViewerId(worldRows[0]!.world, currentUser.id, worldRows[0]!.viewerCanEdit === true));
  const worldDef = migrateWorldDefinition(cpSchema as unknown as WorldDefinition);
  // 跨存档保留: variables that persist for the player keep their current
  // values; only the story's own variables go back to the save.
  const kept = await playerValuesForRewind(currentUser.id, sessionRows[0]!.worldId, worldDef, body.playerValues);
  const restoredState = renewSocialEpoch(withPlayerValues(worldDef, normalizeGameState(worldDef, checkpoint.state), kept), randomUUID());
  applyPersonaMetadataToState(restoredState, await resolvePersonaForSession(sessionRows[0]!), currentUser);

  const invalidation = collectExtensionInvalidation({ reason: "checkpoint-restore", sessionId });
  let restored: boolean;
  try {
  restored = await db.transaction(async (tx) => {
    // Media writes lock the owner before taking the session's foreign-key lock.
    // Use the same order so an image upload cannot deadlock with this restore.
    await sessionMedia.lockOwner(tx, currentUser.id);
    const [locked] = await tx.select({ id: playSessions.id }).from(playSessions)
      .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id))).for("update");
    if (!locked) return false;
    await sessionMedia.restore(tx, currentUser.id, sessionId, checkpointId);
    await restoreSessionStorage(tx, sessionId, checkpointId);
    // Delete all current messages
    await tx.delete(messages).where(eq(messages.sessionId, sessionId));

    // Re-insert messages from snapshot
    const restoredRows: Array<Record<string, unknown> & { createdAt: Date }> = snapshotMessages.map((m) => ({
      ...m,
      createdAt: m.createdAt ? new Date(m.createdAt as string) : new Date(),
    }));
    if (snapshotMessages.length > 0) {
      const rows = restoredRows.map((m) => ({
        id: m.id as string,
        sessionId,
        role: m.role as "user" | "assistant" | "system",
        content: m.content as string,
        stateChanges: (m.stateChanges ?? null) as Record<string, unknown> | null,
        swipes: (Array.isArray(m.swipes) ? m.swipes : []) as Array<{
          content: string;
          stateChanges?: Record<string, unknown>;
          stateSnapshot?: Record<string, unknown>;
          createdAt: string;
          model?: string;
          tokenCount?: number;
        }>,
        activeSwipeIndex: (m.activeSwipeIndex as number) ?? 0,
        model: (m.model as string) ?? null,
        tokenCount: (m.tokenCount as number) ?? null,
        generationTimeMs: (m.generationTimeMs as number) ?? null,
        compacted: (m.compacted as boolean) ?? false,
        stateSnapshot: (m.stateSnapshot ?? null) as Record<string, unknown> | null,
        attachments: (m.attachments ?? null) as Array<{ type: string; mimeType: string; name: string; url: string }> | null,
        createdAt: m.createdAt,
      }));
      for (const chunk of chunkRows(rows)) await tx.insert(messages).values(chunk);
    }

    // Restore session state + summary. Checkpoints CAPTURE the story summary,
    // so this route restores those fields itself; the extensions' invalidation
    // fields (reason: checkpoint-restore) drop what checkpoints don't capture —
    // summaryception snippets and structured session memory — in the same
    // atomic update, or prompts would inject content from the pre-restore
    // timeline.
    const boundaryAt = new Date(restoredRows.length
      ? Math.max(...restoredRows.map((row) => row.createdAt.getTime()))
      : Date.now()).toISOString();
    const runMemories = rebuildRunMemories(worldDef.worldbooks, restoredRows,
      new GameStateManager(worldDef).getSnapshot(), restoredState, randomUUID(), boundaryAt);
    await tx
      .update(playSessions)
      .set({
        state: restoredState as unknown as Record<string, unknown>,
        ...invalidation.sessionFields,
        runMemories: runMemories as unknown as Record<string, unknown>,
        summary: checkpoint.summary,
        summaryUpdatedAt: checkpoint.summary ? new Date() : null,
        summaryStatus: "idle",
        summaryError: null,
        summarySourceHash: null,
        summaryCoversUntilMessageId: null,
        summaryTokenCount: checkpoint.summary ? Math.ceil(checkpoint.summary.length / 4) : null,
        updatedAt: new Date(),
      })
      .where(eq(playSessions.id, sessionId));
    return true;
  });
  } catch (error) {
    if (error instanceof MediaError) return c.json({ error: error.code, code: error.code }, error.status);
    throw error;
  }
  if (!restored) return c.json({ error: "Session not found" }, 404);
  await invalidation.runAfter();

  // Return restored messages + state
  const restoredMessages = await db
    .select()
    .from(messages)
    .where(eq(messages.sessionId, sessionId))
    .orderBy(asc(messages.createdAt));

  return c.json({
    data: {
      state: restoredState,
      messages: restoredMessages,
    },
  });
});

// DELETE /api/sessions/:id/checkpoints/:checkpointId — delete checkpoint
sessionRoutes.delete("/:id/checkpoints/:checkpointId", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("id");
  const checkpointId = c.req.param("checkpointId");

  // Verify ownership
  const sessionRows = await db
    .select()
    .from(playSessions)
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id)));

  if (sessionRows.length === 0) {
    return c.json({ error: "Session not found" }, 404);
  }

  const result = await db
    .delete(checkpoints)
    .where(and(eq(checkpoints.id, checkpointId), eq(checkpoints.sessionId, sessionId)))
    .returning();

  if (result.length === 0) {
    return c.json({ error: "Checkpoint not found" }, 404);
  }

  return c.json({ data: { deleted: true } });
});

// DELETE /api/worlds/:worldId/memories — clear all memories for a world
sessionRoutes.delete("/worlds/:worldId/memories", async (c) => {
  const currentUser = c.get("user");
  const worldId = c.req.param("worldId");

  await db
    .delete(worldMemories)
    .where(
      and(eq(worldMemories.worldId, worldId), eq(worldMemories.userId, currentUser.id))
    );

  return c.json({ data: { cleared: true } });
});

type PlaytimeEvent = "resume" | "tick" | "pause" | "stop";

let playDaysWarned=false;
/** A failed play-day write is logged once per process; the tick itself goes on. */
function warnPlayDaysOnce(error:unknown){
  if(playDaysWarned)return;
  playDaysWarned=true;
  console.error("[levels] user_play_days write failed (once per process; the tick went on. Is scripts/2026-11-30-economy-phase1.sql applied?):",error instanceof Error?error.message:error);
}

// Playtime decisions and capture commit under the same session-row lock.
sessionRoutes.post("/:id/playtime", async (c) => {
  const currentUser=c.get("user"),sessionId=c.req.param("id");
  const body=await c.req.json().catch(()=>({})) as {event?:unknown;leaseId?:unknown;recentInput?:unknown;recoverElapsed?:unknown};
  if(!["resume","tick","pause","stop"].includes(String(body.event)))return c.json({error:"Invalid playtime event"},400);
  if(typeof body.leaseId!=="string"||!body.leaseId.trim()||body.leaseId.length>200)return c.json({error:"leaseId is required"},400);
  const leaseId=body.leaseId.trim(),event=body.event as "resume"|"tick"|"pause"|"stop";
  let worldId:string|null=null;
  let observedAt=0;
  try {
    const result=await db.transaction(async tx=>{
      // The 250 ms lock wait rides on the locking statement itself: set_config(…, true) is SET LOCAL (it holds for
      // the rest of this transaction and ends with it), and a filter is evaluated on the row before FOR UPDATE takes
      // (or waits for) its lock, so the wait is bounded exactly as when SET LOCAL ran first. One round trip less.
      const [session]=await tx.select({id:playSessions.id,worldId:playSessions.worldId,leaseId:playSessions.playtimeLeaseId,ephemeral:playSessions.ephemeral,
        seenAt:playSessions.playtimeLastSeenAt,syncedAt:playSessions.lastHeartbeatAt,lastTurnAt:playSessions.updatedAt}).from(playSessions)
        .where(and(eq(playSessions.id,sessionId),eq(playSessions.userId,currentUser.id),sql`set_config('lock_timeout', '250ms', true) IS NOT NULL`)).for("update");
      if(!session)return null;
      worldId=session.worldId;
      const now=new Date();
      observedAt=+now;
      let decision=playtimeDecision(session,event,leaseId,now,body.recoverElapsed===true);
      if(!decision.accepted)return decision;
      // One world at a time: with other sessions of this player open now, only the one last played in is credited
      // (lib/playtime-policy.ts). The others keep their lease and their clock moves on, so nothing is owed later.
      // The world (for the play-day rules below) comes in the same read, after the lock as before.
      let playedWorld:{creatorId:string|null;status:string}|undefined;
      if(decision.deltaSeconds>0){
        const read=await tx.execute(sql`SELECT NULL::text AS other_id, NULL::timestamp AS other_turn_at, w.creator_id, w.status
          FROM worlds w WHERE w.id = ${session.worldId}
          UNION ALL (SELECT o.id, o.updated_at, NULL, NULL FROM play_sessions o
            WHERE o.user_id = ${currentUser.id} AND o.id <> ${sessionId} AND o.playtime_lease_id IS NOT NULL
              AND o.playtime_last_seen_at > ${new Date(+now-PLAYTIME_LIVE_MS).toISOString()} LIMIT 50)`);
        const rows=read.rows as {other_id:string|null;other_turn_at:string|null;creator_id:string|null;status:string|null}[];
        const worldRow=rows.find(r=>r.other_id===null);
        if(!session.ephemeral&&worldRow)playedWorld={creatorId:worldRow.creator_id,status:worldRow.status!};
        // Mapped as the column maps it, so ties on the last turn break exactly as before.
        const othersOpen=rows.filter(r=>r.other_id!==null).map(r=>({id:r.other_id!,
          lastTurnAt:r.other_turn_at===null?null:playSessions.updatedAt.mapFromDriverValue(r.other_turn_at) as Date}));
        if(!playtimeCounts({id:session.id,lastTurnAt:session.lastTurnAt},othersOpen)){
          decision={...decision,deltaSeconds:0,reason:"another-session-counts"};
          playedWorld=undefined;
        }
      }
      // The session row, the lifetime queue and the analytics interval are independent writes to three tables:
      // one statement (data-modifying CTEs) instead of three.
      const sessionUpdate=tx.update(playSessions).set({
        playtimeLeaseId:decision.active?leaseId:null,
        playtimeLastSeenAt:decision.active?now:null,
        lastHeartbeatAt:decision.active?decision.syncedAt:null,
        ...(decision.deltaSeconds>0?{playtimeSeconds:sql`${playSessions.playtimeSeconds} + ${decision.deltaSeconds}`}:{})
      }).where(eq(playSessions.id,sessionId));
      if(decision.deltaSeconds>0){
        const alongside=[sql`lifetime AS (${enqueueLifetimePlaytime(currentUser.id,decision.deltaSeconds)})`];
        if(process.env.ANALYTICS_CAPTURE_ENABLED==="true"){
          // Store exactly the awarded seconds, including UTC midnight crossings.
          // Overlapping sessions are unioned per person by warehouse reports.
          const end=decision.syncedAt ?? now;
          const start=new Date(+end-decision.deltaSeconds*1000);
          const id=`${sessionId}:${leaseId}:${session.syncedAt!.toISOString()}`;
          if (process.env.DISCOVERY_MEASUREMENT_ENABLED === "true") {
            const consumerEligible = playCounts({ephemeral:session.ephemeral,world:playedWorld,userId:currentUser.id});
            alongside.push(sql`interval_row AS (INSERT INTO analytics_play_intervals (id,user_id,world_id,started_at,ended_at,session_id,consumer_eligible)
              VALUES (${id},${currentUser.id},${session.worldId},${start.toISOString()},${end.toISOString()},${session.id},${consumerEligible}) ON CONFLICT (id) DO NOTHING)`);
          } else {
            alongside.push(sql`interval_row AS (INSERT INTO analytics_play_intervals (id,user_id,world_id,started_at,ended_at)
              VALUES (${id},${currentUser.id},${session.worldId},${start.toISOString()},${end.toISOString()}) ON CONFLICT (id) DO NOTHING)`);
          }
        }
        await tx.execute(sql`WITH tick AS (${sessionUpdate.getSQL()}), ${sql.join(alongside,sql`, `)} SELECT 1`);
      } else await sessionUpdate;
      // Counted, active play also adds to the player's quest day for the account level (lib/play-days.ts) and,
      // with the same credited seconds, to their day in this world for the creator pool (lib/world-play-days.ts):
      // no recompute here. Hosted only (a local install has no user_play_days), and inside a savepoint: a failure
      // there (a lock wait past 250 ms on the player's day row, shared by all their tabs, or a database without
      // the table yet) rolls back only this part and never fails the tick. Nothing runs after it, so the savepoint
      // is left for COMMIT to release instead of spending a round trip on RELEASE.
      if(decision.deltaSeconds>0&&playedWorld&&!IS_LOCAL_EDITION&&playCountsForLevel({ephemeral:session.ephemeral,world:playedWorld,userId:currentUser.id})
        &&playIsActive({lastTurnAt:session.lastTurnAt,recentInput:body.recentInput===true,now})){
        // Play in your own published world counts toward your level, never toward your world's pool.
        const own=!playCounts({ephemeral:session.ephemeral,world:playedWorld,userId:currentUser.id});
        const credit=decision;
        await (async()=>{
          await tx.execute(sql`SAVEPOINT play_days`);
          try{
            if(own){const levelOnly=addPlaySecondsSql(currentUser.id,credit.syncedAt ?? now,credit.deltaSeconds);if(levelOnly)await tx.execute(levelOnly);}
            else await addCountedPlay(tx,currentUser.id,session.worldId,credit.syncedAt ?? now,credit.deltaSeconds);
          }catch(error){
            await tx.execute(sql`ROLLBACK TO SAVEPOINT play_days`);
            throw error;
          }
        })().catch(error=>warnPlayDaysOnce(error));
      }
      return decision;
    });
    if(!result)return c.json({error:"Session not found"},404);
    if(process.env.ANALYTICS_CAPTURE_ENABLED==="true" && result.accepted && worldId && redis?.status==="ready") {
      // Analytics never delays the playtime response. Missing Redis/input
      // evidence fails closed; the next accepted tick can recover capture.
      const world=worldId,at=observedAt;
      const key="analytics:engagement:v1:"+createHash("sha256").update(sessionId+":"+leaseId).digest("hex");
      void redis.eval(PLAY_ENGAGEMENT_LUA,1,key,at,result.deltaSeconds,event==="tick"&&body.recentInput===true?"1":"0")
        .then(async qualified=>{
          if(Number(qualified)!==1)return;
          const id=`engaged:${sessionId}:${Math.floor(at/60000)}`;
          await db.execute(sql`INSERT INTO analytics_activity(id,user_id,world_id,occurred_at,surface,action)
            VALUES (${id},${currentUser.id},${world},${new Date(at).toISOString()},'play','foreground-engaged-60s') ON CONFLICT(id) DO NOTHING`);
        }).catch(error=>captureServerError("ugc-engagement-capture",error));
    }
    if(result.accepted&&event==="resume"&&worldId)await touchLibraryLastPlayed(currentUser.id,worldId,new Date());
    return c.json({data:result});
  }catch(error){
    let cause:unknown=error;
    for(let depth=0;cause&&depth<5;depth++){
      const e=cause as {code?:string;cause?:unknown};
      if(e.code==="55P03")return c.json({data:{accepted:false,active:event!=="pause"&&event!=="stop",reason:"tick-contended",deltaSeconds:0}});
      cause=e.cause;
    }
    throw error;
  }
});

export { sessionRoutes };
