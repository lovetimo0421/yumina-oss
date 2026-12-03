import { Hono } from "hono";
import { and, desc, eq } from "drizzle-orm";
import { PLAY_MODELS, RETIRED_PLAY_MODEL_IDS, applyModelRedirect } from "@yumina/shared";
import { db } from "../../db/index.js";
import { messages, playSessions, user } from "../../db/schema.js";
import { detectRefusal } from "../llm/refusal-detector.js";
import type { AppEnv } from "../types.js";

/**
 * The assistant playing the card the way a player does.
 *
 * Nothing here imitates the game: a throwaway (ephemeral) session is made
 * through the real sessions route, and every move goes through the real turn
 * route — prompt, the card's own model, parsing, effects, behaviours, memory.
 * Both are called in-process as the creator, so a playtest costs what the
 * creator's own turns cost and sees exactly what a player would.
 */

export interface PlaytestTurn {
  player: string;
  reply: string;
  /** Variables that changed this turn, as the turn route reports them. */
  stateChanges?: unknown;
  firedIds?: string[];
  notifications?: unknown[];
  injectedEntryIds?: string[];
  /** The model that wrote the reply, as the turn route reports it. */
  model?: string;
  /** The story model declined to write the turn (a policy refusal). The
   *  turn route flags it; the detector also catches a reply it did not flag. */
  refusal?: boolean;
  error?: string;
}

export interface PlaytestResult {
  sessionId: string;
  /** The play model the moves were sent with. */
  model?: string;
  turns: PlaytestTurn[];
  /** Variable values after the last turn. */
  finalState?: unknown;
}

type Routes = { routes: Array<{ method: string; path: string; handler: (...args: never[]) => unknown }> };

async function loadRoutes() {
  // Imported lazily: the turn route is large and pulls in most of the server.
  const [{ sessionRoutes }, { messageRoutes }] = await Promise.all([
    import("../../routes/sessions.js"),
    import("../../routes/messages.js"),
  ]);
  return { sessionRoutes: sessionRoutes as unknown as Routes, messageRoutes: messageRoutes as unknown as Routes };
}

/** One route, called in-process as `userId` (auth middleware skipped, its
 *  result supplied). Every handler registered for the path runs in order. */
async function call(routes: Routes, method: "POST" | "DELETE", pattern: string, url: string, who: AppEnv["Variables"]["user"], body?: unknown) {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => { c.set("user", who); await next(); });
  const handlers = routes.routes.filter((r) => r.method === method && r.path === pattern).map((r) => r.handler);
  if (handlers.length === 0) throw new Error(`No ${method} ${pattern} route`);
  (app.on as unknown as (m: string, p: string, ...h: unknown[]) => void)(method, pattern, ...handlers);
  return app.request(url, {
    method,
    ...(body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
}

/** The `done` (or `error`) event of a turn's SSE stream. */
function readTurn(text: string): { done?: Record<string, unknown>; error?: string } {
  let error: string | undefined;
  for (const frame of text.split(/\r?\n\r?\n/)) {
    const event = /^event: ?(.+)$/m.exec(frame)?.[1]?.trim();
    const data = /^data: ?(.+)$/m.exec(frame)?.[1];
    if (!event || !data) continue;
    try {
      const parsed = JSON.parse(data) as Record<string, unknown>;
      if (event === "done") return { done: parsed };
      if (event === "error") error = typeof parsed.error === "string" ? parsed.error : typeof parsed.message === "string" ? parsed.message : data;
    } catch {
      if (event === "error") error = data;
    }
  }
  return { error: error ?? "The turn ended without a reply" };
}

export async function runPlaytest(opts: {
  userId: string;
  worldId: string;
  moves: string[];
  /** Continue this earlier playtest (the creator's own ephemeral session of this card) instead of starting one. */
  sessionId?: string;
  /** Player model, independent of the Studio assistant model. */
  model?: string;
  /** After each turn: the panel follows along. */
  onTurn?: (info: { sessionId: string; index: number; total: number; turn: PlaytestTurn }) => Promise<void> | void;
  /** Before the first move: the session exists, the opening is on screen. */
  onSession?: (sessionId: string) => Promise<void> | void;
  shouldStop?: () => boolean;
}): Promise<PlaytestResult> {
  const [row] = await db.select().from(user).where(eq(user.id, opts.userId)).limit(1);
  if (!row) throw new Error("Creator not found");
  const aiConfig = row.preferences?.aiConfig as { selectedModel?: unknown } | undefined;
  const rawModel = opts.model ?? aiConfig?.selectedModel;
  const selectedModel = typeof rawModel === "string" ? rawModel.trim() : "";
  // Never let an omitted model silently select the premium global default when running turns.
  // A 0-move call (screenshot_ui inspecting the opening screen) makes no LLM call, so a new
  // creator who has not picked a play model yet can still see their card's screen.
  if (opts.moves.length > 0 && !selectedModel) {
    throw new Error("Choose a play model before running an automatic playtest.");
  }
  const who = row as unknown as AppEnv["Variables"]["user"];
  const { sessionRoutes, messageRoutes } = await loadRoutes();

  let sessionId: string | undefined;
  if (opts.sessionId) {
    // Continue an earlier playtest: only the creator's own throwaway session of this card.
    const [own] = await db.select({ id: playSessions.id }).from(playSessions)
      .where(and(eq(playSessions.id, opts.sessionId), eq(playSessions.userId, opts.userId),
        eq(playSessions.worldId, opts.worldId), eq(playSessions.ephemeral, true))).limit(1);
    if (!own) throw new Error("That playtest is not this card's, or it has ended; start a new one (leave session_id out).");
    sessionId = own.id;
  } else {
    const created = await call(sessionRoutes, "POST", "/", "/", who, { worldId: opts.worldId, ephemeral: true });
    const createdBody = await created.json().catch(() => null) as { data?: { id?: string }; error?: string } | null;
    sessionId = createdBody?.data?.id;
    if (!created.ok || !sessionId) throw new Error(createdBody?.error ?? `Could not start a playtest (${created.status})`);
  }
  await opts.onSession?.(sessionId);

  const turns: PlaytestTurn[] = [];
  let finalState: unknown;
  for (const [index, move] of opts.moves.entries()) {
    if (opts.shouldStop?.()) break;
    const response = await call(messageRoutes, "POST", "/sessions/:sessionId/messages", `/sessions/${sessionId}/messages`, who, { content: move, model: selectedModel });
    let turn: PlaytestTurn;
    if (!response.ok || !(response.headers.get("content-type") ?? "").includes("text/event-stream")) {
      const failure = await response.json().catch(() => null) as { error?: string } | null;
      turn = { player: move, reply: "", error: failure?.error ?? `Turn failed (${response.status})` };
    } else {
      const { done, error } = readTurn(await response.text());
      const reply = typeof done?.content === "string" ? done.content : "";
      turn = done
        ? {
            player: move,
            reply,
            stateChanges: done.stateChanges,
            firedIds: Array.isArray(done.firedIds) ? done.firedIds as string[] : undefined,
            notifications: Array.isArray(done.notifications) ? done.notifications : undefined,
            injectedEntryIds: Array.isArray(done.injectedEntryIds) ? done.injectedEntryIds as string[] : undefined,
            ...(typeof done.model === "string" && { model: done.model }),
            ...((done.refusal === true || detectRefusal(reply)) && { refusal: true }),
          }
        : { player: move, reply: "", error };
      if (done?.state !== undefined) finalState = done.state;
    }
    turns.push(turn);
    await opts.onTurn?.({ sessionId, index, total: opts.moves.length, turn });
    // A turn that failed (no credits, no key, the model down) will fail again,
    // and a model that refused once refuses the next move of the same story too.
    if (turn.error || turn.refusal) break;
  }
  return { sessionId, model: selectedModel, turns, finalState };
}

/**
 * A model the assistant asked a playtest to use, checked against the Play
 * catalog before any turn is sent: an exact id, a retired id's successor, or
 * a model's name as the creator says it ("GLM 4.6", "glm4.6"). Nothing given
 * is not an error: the playtest then uses the creator's own play model.
 * Billing is not decided here: the turn route bills the chosen model like a
 * player's turn, and refuses one the creator's plan cannot run.
 */
export function resolvePlaytestModel(raw: unknown): { model?: string; error?: string } {
  if (raw === undefined || raw === null || (typeof raw === "string" && !raw.trim())) return {};
  if (typeof raw !== "string") return { error: "model must be a model id from the model list, such as \"z-ai/glm-4.6\"." };
  const asked = raw.trim().slice(0, 200);
  const redirected = applyModelRedirect(asked);
  const usable = PLAY_MODELS.filter((m) => !RETIRED_PLAY_MODEL_IDS.has(m.id));
  if (usable.some((m) => m.id === redirected)) return { model: redirected };
  if (RETIRED_PLAY_MODEL_IDS.has(redirected)) return { error: `model: "${asked}" has been retired and can no longer play. Choose another play model.` };
  // Spaces, dashes and case are how people say a model, not part of its name.
  const squash = (text: string) => text.toLowerCase().replace(/[\s_-]+/g, "");
  const query = squash(asked);
  const tail = (id: string) => id.slice(id.lastIndexOf("/") + 1);
  const named = usable.filter((m) => squash(m.name) === query || squash(tail(m.id)) === query);
  if (named.length === 1) return { model: named[0]!.id };
  const close = (named.length > 1 ? named : usable.filter((m) => squash(m.name).includes(query) || squash(tail(m.id)).includes(query)))
    .slice(0, 4).map((m) => `"${m.id}" (${m.name})`);
  return { error: `model: "${asked}" is not a play model on Yumina${close.length ? `. Did you mean ${close.join(", ")}?` : "."} Use an exact id from the model list, or leave model out to use the creator's own play model.` };
}

/** The refused turn of a playtest, said plainly: which model, and what to do instead. */
export function refusalNote(result: Pick<PlaytestResult, "model" | "turns">): string | null {
  const index = result.turns.findIndex((turn) => turn.refusal);
  if (index < 0) return null;
  return refusedByNote(result.turns[index]!.model ?? result.model, `turn ${index + 1}`);
}

/** What the assistant is told when the story model refused, wherever it saw it. */
export function refusedByNote(model: string | undefined, where: string): string {
  const name = model ?? "the play model";
  return `REFUSED: the story model ${name} refused to write ${where} (a content-policy refusal, not a bug in the card and not a timeout). `
    + `Retrying, regenerating or playing on with ${name} will not get past it. Stop playing: tell the creator that ${name} refused, `
    + "and that they can pick another play model, or that you can play again with playtest's model argument set to another model. "
    + "Meanwhile go on with checks that need no story text (validate_world, simulate_behaviors, a screenshot without moves).";
}

/**
 * Whether the newest reply of a playtest session is a refusal: what a press
 * in the screenshot browser cannot report, since the page itself sent that
 * turn. Reads the creator's own fresh session, so the primary.
 */
export async function latestReplyRefusal(sessionId: string): Promise<{ model?: string } | null> {
  const [row] = await db.select({ content: messages.content, swipes: messages.swipes, active: messages.activeSwipeIndex, model: messages.model })
    .from(messages)
    .where(and(eq(messages.sessionId, sessionId), eq(messages.role, "assistant")))
    .orderBy(desc(messages.createdAt))
    .limit(1);
  if (!row) return null;
  const swipe = row.swipes?.[row.active ?? 0];
  if (swipe?.refusal !== true && !detectRefusal(swipe?.content ?? row.content)) return null;
  return { model: swipe?.model ?? row.model ?? undefined };
}

/** What the assistant reads back: enough to judge each turn, short enough
 *  not to flood its context. */
export function summarizePlaytest(result: PlaytestResult): string {
  const lines: string[] = [`Playtest session ${result.sessionId}: ${result.turns.length} turn(s)${result.model ? ` with ${result.model}` : ""}.`];
  result.turns.forEach((turn, i) => {
    lines.push(`\n--- Turn ${i + 1} ---`);
    lines.push(`Player: ${turn.player}`);
    if (turn.error) { lines.push(`ERROR: ${turn.error}`); return; }
    const reply = turn.reply.length > 1200 ? `${turn.reply.slice(0, 1200)}… (${turn.reply.length} chars)` : turn.reply;
    if (turn.refusal) { lines.push(`Reply (REFUSED by ${turn.model ?? result.model ?? "the play model"}): ${reply}`); return; }
    lines.push(`Reply: ${reply}`);
    if (turn.stateChanges !== undefined) lines.push(`Variable changes: ${JSON.stringify(turn.stateChanges).slice(0, 600)}`);
    if (turn.firedIds?.length) lines.push(`Behaviors fired: ${turn.firedIds.join(", ")}`);
    if (turn.notifications?.length) lines.push(`Notifications: ${JSON.stringify(turn.notifications).slice(0, 300)}`);
    if (turn.injectedEntryIds?.length) lines.push(`Lore used: ${turn.injectedEntryIds.join(", ")}`);
  });
  if (result.finalState !== undefined) lines.push(`\nState after the last turn: ${JSON.stringify(result.finalState).slice(0, 800)}`);
  const refused = refusalNote(result);
  if (refused) lines.push(`\n${refused}`);
  return lines.join("\n");
}
