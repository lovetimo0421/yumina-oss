import { stationSampling } from "./station-sampling.js";
import { and, desc, eq } from "drizzle-orm";
import { appendPendingContext } from "./pending-context.js";
import {
  buildMessageAIEvent,
  computeActiveWorldbookIds,
  filterAiEffects,
  GameStateManager,
  ReactionEvaluator,
  ResponseParser,
  resolveStation,
  runReactionChain,
  workerModules,
  type GameEvent,
  type GameState,
  type WorldDefinition,
  type Worldbook,
  applyReplyRules,
  MAX_QUIET_TOKENS, QUIET_EVENT_REPEAT_MS, QUIET_HISTORY_TAIL, QUIET_SILENT,
  quietSpeakers, calledSpeaker, worldHasQuietStations, dueQuietSpeaker, buildQuietPrompt, type QuietSpeaker,
} from "@yumina/engine";
import { db } from "../db/index.js";
import { messages, playSessions } from "../db/schema.js";
import { normalizeGameState } from "./game-state.js";
import type { ChatMessage } from "./llm/types.js";
import { applyModelRedirect } from "./llm/model-redirects.js";
import { generateStorySummaryText } from "./session-compaction.js";
import { worldAiModel } from "./role-model.js";
import { thinSnapshotForStorage } from "./snapshot.js";
import { SESSION_NOT_FOUND, withSessionRowLock } from "./session-lock.js";
import { liveSceneMessage, takeStoryEvents, type LiveScene } from "./live-scene.js";
import { stripStageNotes } from "@yumina/engine";

// Kept as this module's export: the function lives in the engine (room/voices.ts).
export { stripStageNotes };

/**
 * Quiet stations — the AIs on a card that speak when nothing has happened.
 *
 * Every other AI call on Yumina hangs off the player pressing send. A card that
 * says "every moment you stay in the mine, the corrosion rises" was promising
 * something no part of the platform could keep. A quiet station is a worker
 * whose trigger is time: while its module is active and the story has been
 * still for N seconds, it is asked whether this moment is worth a line. It
 * answers with narration (and value directives, through the same AI write
 * filter as any reply) or with `[silent]`.
 *
 * The clock is the player's open game: the client asks `quiet-tick` every few
 * seconds while the page is visible. Nothing runs for a closed tab, so nothing
 * is spent on a player who left.
 */

// Who can speak up, who is due and what each is asked live in the engine (room/quiet.ts), so a
// world played outside the site has the same quiet AIs. Here: the session row, the model call,
// the message it becomes.
export { quietSpeakers, calledSpeaker, worldHasQuietStations, dueQuietSpeaker, buildQuietPrompt, type QuietSpeaker };
const EVENT_REPEAT_MS = QUIET_EVENT_REPEAT_MS;
const HISTORY_TAIL = QUIET_HISTORY_TAIL;
const SILENT = QUIET_SILENT;
const responseParser = new ResponseParser();
const reactionEvaluator = new ReactionEvaluator();

export type QuietTickResult =
  | { ran: false; reason: "none" | "not-due" | "busy" }
  | { ran: true; spoke: false; speaker: { id: string; name: string } }
  | {
      ran: true;
      /** False when it only moved values: the corrosion rises without a word. */
      spoke: boolean;
      speaker: { id: string; name: string };
      message: { id: string; role: "assistant"; content: string; createdAt: string } | null;
      state: GameState;
      changes: Array<{ variableId: string; oldValue: unknown; newValue: unknown }>;
      changeTrace: unknown;
      storyEvents: string[];
      firedIds: string[];
      notifications: unknown[];
    };

export async function runQuietTick(args: { sessionId: string; userId: string; world: WorldDefinition; scene?: LiveScene | null; call?: string | null }): Promise<QuietTickResult> {
  const { sessionId, userId, world } = args;
  const scene = args.scene ?? null;
  const call = args.call?.trim() || null;
  if (!call && !worldHasQuietStations(world)) return { ran: false, reason: "none" };

  const [session] = await db
    .select({ state: playSessions.state, summaryModel: playSessions.summaryModel })
    .from(playSessions)
    .where(eq(playSessions.id, sessionId))
    .limit(1);
  if (!session) return { ran: false, reason: "none" };
  const state = normalizeGameState(world, session.state as Record<string, unknown>);
  const asked = call ? calledSpeaker(world, state, call) : null;
  if (call && !asked) return { ran: false, reason: "none" };
  const speakers = asked ? [asked] : quietSpeakers(world, state);
  if (speakers.length === 0) return { ran: false, reason: "none" };

  const tail = await db
    .select({ role: messages.role, content: messages.content, status: messages.status, createdAt: messages.createdAt })
    .from(messages)
    .where(eq(messages.sessionId, sessionId))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(HISTORY_TAIL);
  // A reply still streaming is the opposite of quiet.
  if (tail.some((m) => m.status === "streaming")) return { ran: false, reason: "busy" };
  const lastMessageAt = tail[0]?.createdAt?.getTime() ?? 0;
  const lastRuns = (state.metadata?.quietRuns as Record<string, string> | undefined) ?? {};
  const now = Date.now();
  const due = asked ? { speaker: asked, quietFor: now - lastMessageAt } : dueQuietSpeaker({ speakers, lastRuns, lastMessageAt, now });
  if (!due) return { ran: false, reason: "not-due" };

  const { speaker } = due;
  const station = resolveStation(speaker.book);
  const model = applyModelRedirect(await worldAiModel(userId, station?.model, session.summaryModel));
  const history = tail
    .filter((m) => m.status !== "failed" && (m.role === "user" || m.role === "assistant"))
    .reverse();
  const askedAt = new Date(now).toISOString();
  const who = { id: speaker.book.id, name: speaker.book.name };

  // Claim the turn before the model call, so two open tabs ask once.
  const claimed = await withSessionRowLock(sessionId, async (tx, row) => {
    const current = normalizeGameState(world, row.state);
    const runs = (current.metadata?.quietRuns as Record<string, string> | undefined) ?? {};
    if (runs[speaker.book.id] !== lastRuns[speaker.book.id]) return false;
    const manager = new GameStateManager(world, current);
    manager.setMetadata("quietRuns", { ...runs, [speaker.book.id]: askedAt });
    await tx.update(playSessions)
      .set({ state: manager.getSnapshot() as unknown as Record<string, unknown> })
      .where(eq(playSessions.id, sessionId));
    return true;
  }).catch(() => false);
  if (claimed !== true) return { ran: false, reason: "busy" };

  const raw = await generateStorySummaryText({
    userId,
    sessionId,
    model,
    prompt: buildQuietPrompt({
      world, state, speaker, history, quietSeconds: Math.round(due.quietFor / 1000), scene,
    }),
    endpoint: "module-worker",
    ...stationSampling(station, MAX_QUIET_TOKENS),
  }).catch((err) => {
    console.error(`[Quiet] ${sessionId} ${speaker.book.id} failed:`, err instanceof Error ? err.message : err);
    return "";
  });
  const outcome = (what: string) => console.log(`[Quiet] ${sessionId} ${speaker.book.id} ${what} (${raw.length} chars)${process.env.NODE_ENV === "production" ? "" : ` ${JSON.stringify(raw.slice(0, 120))}`}`);
  if (!raw.trim() || SILENT.test(raw)) { outcome("silent"); return { ran: true, spoke: false, speaker: who }; }

  const parsed = responseParser.parse(raw, undefined, { world });
  // 回复处理 applies to an AI that cuts in, the same as to the narrator.
  const ruled = applyReplyRules(world, parsed.cleanText);
  parsed.effects.push(...ruled.effects);
  const storyEvents = takeStoryEvents(parsed.effects, world, scene);
  storyEvents.push(...ruled.events);
  const text = stripStageNotes(ruled.text);
  const says = text && !SILENT.test(text) ? text : "";
  // Nothing to say and nothing to change is silence. Values without words is
  // a real answer: time passed and the corrosion rose.
  if (!says && parsed.effects.length === 0 && storyEvents.length === 0) { outcome("silent after cleanup"); return { ran: true, spoke: false, speaker: who }; }

  const result = await withSessionRowLock(sessionId, async (tx, row) => {
    // The player may have spoken while this was thinking. Then the moment
    // passed: a line about the silence would land after the conversation.
    const [latest] = await tx
      .select({ createdAt: messages.createdAt })
      .from(messages)
      .where(and(eq(messages.sessionId, sessionId)))
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(1);
    if ((latest?.createdAt?.getTime() ?? 0) > lastMessageAt) return null;

    const current = normalizeGameState(world, row.state);
    const manager = new GameStateManager(world, current);
    // A station that keeps seeing the same scene keeps asking for the same
    // event. Once is the event; the repeats are the knock that never stops.
    const firedAt = (current.metadata?.storyEventsAt as Record<string, string> | undefined) ?? {};
    const nowMs = Date.now();
    storyEvents.splice(0, storyEvents.length, ...storyEvents.filter((name) => nowMs - (Date.parse(firedAt[name] ?? "") || 0) >= EVENT_REPEAT_MS));
    if (storyEvents.length > 0) {
      manager.setMetadata("storyEventsAt", { ...firedAt, ...Object.fromEntries(storyEvents.map((name) => [name, new Date(nowMs).toISOString()])) });
    }
    const filtered = filterAiEffects(world, manager.getSnapshot(), parsed.effects, { judgeRan: false, by: speaker.book.id });
    const changes = manager.applyEffects(filtered.kept);
    manager.drainRejectedWrites();
    const events: GameEvent[] = [
      ...(says ? [buildMessageAIEvent(says)] : []),
      ...changes.map((c) => ({ type: "state:changed" as const, variableId: c.variableId, oldValue: c.oldValue, newValue: c.newValue })),
    ];
    const rules = runReactionChain(reactionEvaluator, manager, events, world.reactions ?? [], world.rules ?? [], { worldbooks: world.worldbooks });
    appendPendingContext(manager, rules.contextMessages);
    const finalState = manager.getSnapshot();
    const allChanges = [...changes, ...rules.changes];
    const snapshot = thinSnapshotForStorage(finalState as unknown as Record<string, unknown>);
    // Stored like any reply: plain text. The parser already took a speaker tag
    // off (replies never persist one), and the chat shows text as written.
    const content = says;
    const [inserted] = says
      ? await tx.insert(messages).values({
          sessionId,
          role: "assistant",
          content,
          stateChanges: allChanges.length > 0 ? (allChanges as unknown as Record<string, unknown>) : null,
          stateSnapshot: snapshot,
          model,
          swipes: [{
            content,
            rawContent: raw,
            stateChanges: allChanges.length > 0 ? (allChanges as unknown as Record<string, unknown>) : undefined,
            stateSnapshot: snapshot,
            createdAt: new Date().toISOString(),
            model,
          }],
        }).returning()
      : [];
    await tx.update(playSessions)
      .set({ state: finalState as unknown as Record<string, unknown>, updatedAt: new Date() })
      .where(eq(playSessions.id, sessionId));
    // Same shape the playtest's "this turn" column reads after a reply.
    const changeTrace = {
      version: 1 as const,
      sources: [
        ...changes.map(() => ({ kind: "ai" as const })),
        ...rules.changes.map((_, i) => {
          const ids = rules.changeCauses[i] ?? [];
          return ids.length > 0 ? { kind: "rule" as const, ids } : { kind: "settle" as const };
        }),
      ],
      dropped: [],
      rejected: [],
      aiWrote: [...new Set(filtered.kept.map((e) => e.variableId.split(/[.[]/)[0]!))],
      judge: [],
    };
    return {
      message: inserted ? { id: inserted.id, role: "assistant" as const, content, createdAt: (inserted.createdAt ?? new Date()).toISOString() } : null,
      state: finalState,
      changes: allChanges,
      changeTrace,
      storyEvents,
      ...(ruled.channels.length > 0 ? { replyChannels: ruled.channels } : {}),
      firedIds: rules.firedIds,
      notifications: rules.notifications,
    };
  }).catch(() => null);
  if (!result || result === SESSION_NOT_FOUND) { outcome("moment passed"); return { ran: true, spoke: false, speaker: who }; }
  outcome(result.message ? "spoke" : `changed ${result.changes.length} value(s) without a word`);
  return { ran: true, spoke: result.message !== null, speaker: who, ...result };
}
