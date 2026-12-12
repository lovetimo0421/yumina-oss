import { stationSampling } from "./station-sampling.js";
import { and, desc, eq } from "drizzle-orm";
import { appendPendingContext } from "./pending-context.js";
import {
  buildMessageAIEvent,
  GameStateManager,
  ReactionEvaluator,
  resolveStation,
  runReactionChain,
  type GameEvent,
  type GameState,
  type ModuleStation,
  type WorldDefinition,
  buildAiCallPrompt,
  extractJson,
  findCalledAi,
  randomFields,
  routeFields,
  validateFields,
  mayChange,
  writesOf,
  type AiCallAnswer,
} from "@yumina/engine";

// The parts of a called AI with no database in them live in the engine (room/ai-call.ts).
export { buildAiCallPrompt, extractJson, findCalledAi, randomFields, routeFields, validateFields };
export type { AiCallAnswer };
import { db } from "../db/index.js";
import { messages, playSessions } from "../db/schema.js";
import { normalizeGameState } from "./game-state.js";
import type { ChatMessage } from "./llm/types.js";
import { applyModelRedirect } from "./llm/model-redirects.js";
import { generateStorySummaryText } from "./session-compaction.js";
import { worldAiModel } from "./role-model.js";
import { thinSnapshotForStorage } from "./snapshot.js";
import { SESSION_NOT_FOUND, withSessionRowLock } from "./session-lock.js";
import type { LiveScene } from "./live-scene.js";
import { stripStageNotes } from "./quiet-station.js";
import { textPrefix } from "./text-prefix.js";
import type { BackgroundConsentNeeded } from "@yumina/shared";

/**
 * A card's own AI call, as data (the 自定义 AI).
 *
 * Cards on the platform write the same AI plumbing by hand again and again: a
 * phone contact with its own thread, a forum that answers in JSON, an
 * opponent that may only pick a legal move — each with its own timeout,
 * retry and fallback. Here that plumbing is one runner driven by the AI's
 * station: what it sees, the prompt pieces that hold right now, the answer's
 * fields and where each goes, and what to do when the model fails. The card
 * calls it (`api.callAi(name, input)`) and gets the answer back.
 */

const reactionEvaluator = new ReactionEvaluator();
const THREAD_KEEP = 20;

export type AiCallResult =
  | { ok: false; reason: "none" | "busy" | "cooldown" | "not-found" }
  /** The player has not allowed this card's AIs to spend mushies (or said
   *  "not this time"): nothing ran, and the client asks them now. */
  | { ok: false; reason: "consent"; consent: BackgroundConsentNeeded }
  | {
      ok: true;
      ai: { id: string; name: string };
      answer: AiCallAnswer;
      /** Where the words went: "story", "none", or an interface channel. */
      say: string;
      message: { id: string; role: "assistant"; content: string; createdAt: string } | null;
      state: GameState;
      changes: Array<{ variableId: string; oldValue: unknown; newValue: unknown }>;
      storyEvents: string[];
      firedIds: string[];
      notifications: unknown[];
    };

export async function runAiCall(args: {
  sessionId: string;
  userId: string;
  world: WorldDefinition;
  ai: string;
  input?: string | null;
  scene?: LiveScene | null;
}): Promise<AiCallResult> {
  const { sessionId, userId, world } = args;
  // Long enough for a whole review (1984's referee hands over ~5,000
  // characters on a busy morning), short enough to bound the prompt.
  const input = textPrefix(args.input ?? "", 16000);
  const [session] = await db
    .select({ state: playSessions.state, summaryModel: playSessions.summaryModel })
    .from(playSessions)
    .where(eq(playSessions.id, sessionId))
    .limit(1);
  if (!session) return { ok: false, reason: "none" };
  const state = normalizeGameState(world, session.state as Record<string, unknown>);
  const book = findCalledAi(world, state, args.ai);
  const station = book ? resolveStation(book) : null;
  if (!book || !station) return { ok: false, reason: "not-found" };
  const full = book.station!;
  const name = full.name?.trim() || book.name;

  const calls = (state.metadata?.aiCalls as Record<string, string> | undefined) ?? {};
  const now = Date.now();
  if (full.cooldownSec && now - (Date.parse(calls[book.id] ?? "") || 0) < full.cooldownSec * 1000) return { ok: false, reason: "cooldown" };

  const historyN = full.sees?.history ?? 0;
  const history = historyN > 0
    ? (await db
        .select({ role: messages.role, content: messages.content, status: messages.status })
        .from(messages)
        .where(eq(messages.sessionId, sessionId))
        .orderBy(desc(messages.createdAt), desc(messages.id))
        .limit(historyN))
        .filter((m) => m.status !== "failed" && (m.role === "user" || m.role === "assistant"))
        .reverse()
    : [];
  const threads = (state.metadata?.aiThreads as Record<string, Array<{ in: string; out: string }>> | undefined) ?? {};
  const thread = full.sees?.ownThread ? (threads[book.id] ?? []).slice(-THREAD_KEEP) : [];

  // Claim the call before the model runs: one at a time per AI, and the
  // cooldown starts now, so a double tap is one call.
  const calledAt = new Date(now).toISOString();
  const claimed = await withSessionRowLock(sessionId, async (tx, row) => {
    const current = normalizeGameState(world, row.state);
    const latest = (current.metadata?.aiCalls as Record<string, string> | undefined) ?? {};
    if (latest[book.id] !== calls[book.id]) return false;
    const manager = new GameStateManager(world, current);
    manager.setMetadata("aiCalls", { ...latest, [book.id]: calledAt });
    await tx.update(playSessions).set({ state: manager.getSnapshot() as unknown as Record<string, unknown> }).where(eq(playSessions.id, sessionId));
    return true;
  }).catch(() => false);
  if (claimed !== true) return { ok: false, reason: "busy" };

  const model = applyModelRedirect(await worldAiModel(userId, full.model, session.summaryModel));
  const fields = full.output ?? [];
  const prompt = buildAiCallPrompt({ world, state, book, station: full, input, history, thread, scene: args.scene ?? null });
  const timeoutMs = (full.onError?.timeoutSec ?? 25) * 1000;
  const retries = full.onError?.retries ?? 1;

  let answer: AiCallAnswer | null = null;
  let needsConsent = false as boolean;
  let messagesForTry = prompt;
  for (let attempt = 0; attempt <= retries && !answer && !needsConsent; attempt++) {
    const signal = AbortSignal.timeout(timeoutMs);
    const raw = await generateStorySummaryText({
      signal, userId, sessionId, model, prompt: messagesForTry, endpoint: "module-worker", ...stationSampling(full, 800),
      ...(!fields.length && full.answer === "json" ? { responseFormat: { type: "json_object" as const } } : {}),
    }).catch((err) => {
      // Not a model failure: the player has to say yes first. Answering with
      // the fallback line here hid that, and the card looked broken.
      if (err instanceof Error && err.message === "CONSENT_NEEDED") { needsConsent = true; return ""; }
      console.error(`[AiCall] ${sessionId} ${book.id} try ${attempt + 1} failed:`, err instanceof Error ? err.message : err);
      return "";
    });
    if (!raw.trim()) continue;
    if (!fields.length && full.answer === "json") {
      // Handed back as the model wrote it (fences off): the interface reads it.
      const text = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
      if (text) answer = { text, fields: {}, fallback: false };
      continue;
    }
    if (!fields.length) {
      const text = stripStageNotes(raw);
      if (text) answer = { text, fields: {}, fallback: false };
      continue;
    }
    const checked = validateFields(fields, extractJson(raw));
    if (checked.ok) {
      const spoken = fields.find((f) => f.to?.kind === "say");
      answer = { text: spoken ? String(checked.fields[spoken.name] ?? "") : "", fields: checked.fields, fallback: false };
    } else {
      // Ask once more, saying what was wrong — the repair a hand-written card does.
      messagesForTry = [...prompt, { role: "assistant", content: raw.slice(0, 2000) }, { role: "user", content: `That answer was not usable (${checked.reason}). Reply again with ONLY the JSON object, exactly the fields asked.` }];
    }
  }
  if (needsConsent) {
    // Nothing ran, so the cooldown it claimed is handed back.
    await withSessionRowLock(sessionId, async (tx, row) => {
      const current = normalizeGameState(world, row.state);
      const latest = { ...((current.metadata?.aiCalls as Record<string, string> | undefined) ?? {}) };
      if (latest[book.id] !== calledAt) return;
      if (calls[book.id] === undefined) delete latest[book.id];
      else latest[book.id] = calls[book.id]!;
      const manager = new GameStateManager(world, current);
      manager.setMetadata("aiCalls", latest);
      await tx.update(playSessions).set({ state: manager.getSnapshot() as unknown as Record<string, unknown> }).where(eq(playSessions.id, sessionId));
    }).catch(() => undefined);
    return { ok: false, reason: "consent", consent: { feature: "cardAi", model, estCredits: null, hasFreeOption: false } };
  }
  if (!answer) {
    const lines = (full.onError?.fallback ?? []).map((l) => l.trim()).filter(Boolean);
    const line = lines.length ? lines[Math.floor(Math.random() * lines.length)]! : "";
    answer = { text: line, fields: full.onError?.randomChoice ? randomFields(fields, line) : {}, fallback: true };
    if (full.onError?.randomChoice) {
      const spoken = fields.find((f) => f.to?.kind === "say");
      if (spoken) answer.text = String(answer.fields[spoken.name] ?? line);
    }
  }

  // An AI that names what it may change writes only that (station.writes.variables).
  const named = writesOf(world, book.id);
  const routed = routeFields(fields, answer.fields, (id) => mayChange(world, named, id));
  if (routed.skipped.length > 0) console.log(`[AiCall] ${sessionId} ${book.id}: ${routed.skipped.length} field(s) not written, outside what it may change: ${routed.skipped.join(", ")}`);
  const say = full.say?.trim() || "story";
  const toStory = say === "story" && !!answer.text.trim();
  const threadOut = fields.length && !answer.fallback ? JSON.stringify(answer.fields) : answer.text;

  const result = await withSessionRowLock(sessionId, async (tx, row) => {
    const current = normalizeGameState(world, row.state);
    const manager = new GameStateManager(world, current);
    // The creator routed these fields here: they are written as asked,
    // whatever the AI may write on its own turn.
    const changes = manager.applyEffects(routed.effects);
    manager.drainRejectedWrites();
    if (full.sees?.ownThread) {
      const all = (current.metadata?.aiThreads as Record<string, Array<{ in: string; out: string }>> | undefined) ?? {};
      manager.setMetadata("aiThreads", { ...all, [book.id]: [...(all[book.id] ?? []), { in: input, out: threadOut }].slice(-THREAD_KEEP) });
    }
    const events: GameEvent[] = [
      ...(toStory ? [buildMessageAIEvent(answer!.text)] : []),
      ...changes.map((c) => ({ type: "state:changed" as const, variableId: c.variableId, oldValue: c.oldValue, newValue: c.newValue })),
    ];
    const rules = runReactionChain(reactionEvaluator, manager, events, world.reactions ?? [], world.rules ?? [], { worldbooks: world.worldbooks });
    appendPendingContext(manager, rules.contextMessages);
    const finalState = manager.getSnapshot();
    const allChanges = [...changes, ...rules.changes];
    const snapshot = thinSnapshotForStorage(finalState as unknown as Record<string, unknown>);
    const [inserted] = toStory
      ? await tx.insert(messages).values({
          sessionId,
          role: "assistant",
          content: answer!.text,
          stateChanges: allChanges.length > 0 ? (allChanges as unknown as Record<string, unknown>) : null,
          stateSnapshot: snapshot,
          model,
          swipes: [{ content: answer!.text, rawContent: answer!.text, stateSnapshot: snapshot, createdAt: new Date().toISOString(), model }],
        }).returning()
      : [];
    await tx.update(playSessions).set({ state: finalState as unknown as Record<string, unknown>, updatedAt: new Date() }).where(and(eq(playSessions.id, sessionId)));
    return {
      message: inserted ? { id: inserted.id, role: "assistant" as const, content: answer!.text, createdAt: (inserted.createdAt ?? new Date()).toISOString() } : null,
      state: finalState,
      changes: allChanges,
      firedIds: rules.firedIds,
      notifications: rules.notifications,
    };
  }).catch((err) => {
    console.error(`[AiCall] ${sessionId} ${book.id} apply failed:`, err instanceof Error ? err.message : err);
    return null;
  });
  if (!result || result === SESSION_NOT_FOUND) return { ok: false, reason: "busy" };
  console.log(`[AiCall] ${sessionId} ${book.id} ${answer.fallback ? "fallback" : "answered"} → ${say}`);
  return { ok: true, ai: { id: book.id, name }, answer, say, storyEvents: routed.events, ...result };
}
