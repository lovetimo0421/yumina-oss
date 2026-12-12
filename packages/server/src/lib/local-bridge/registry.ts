/**
 * Local-bridge hub — routes one LLM turn out to the player's own browser, which
 * forwards it to a model running on their machine and streams the tokens back.
 *
 * Why a hub at all: the chat pipeline calls an `LLMProvider` and expects an
 * async iterable of chunks. A local model can't be reached from our servers
 * (the player's `localhost` is their machine, not our container), so the
 * browser has to be the courier. This module is the piece that lets a
 * server-side `for await` over LocalBridgeProvider's stream be fed by
 * two unrelated HTTP requests from that browser.
 *
 * Two hops, both of which may land on different instances:
 *
 *   LocalBridgeProvider stream          browser GET /poll (SSE)
 *          │ dispatchJob                        │ takeConnection
 *          ▼                                    ▼
 *      ┌────────────────── this module ──────────────────┐
 *      │  pending[requestId]  ◄── chunks ──  connections[userId] │
 *      └─────────────────────────────────────────────────┘
 *          ▲                                    ▲
 *          │ pushChunk/finish/fail              │ job event
 *      browser POST /chunk                  browser runs the model
 *
 * Cross-instance delivery goes over Redis pub/sub (`redisSub` already exists
 * for exactly this). With no REDIS_URL — dev, or a single-instance deploy —
 * everything resolves in-process and the Redis path is simply never taken.
 *
 * NOT a queue: a job is delivered to a live connection or it fails fast. A
 * player whose tab is closed has no local model available, and silently
 * parking their turn until they come back is worse than telling them now.
 *
 * A job the server stops waiting for (the player pressed stop, the request
 * went away, the tab went quiet past the inactivity timeout, or the model
 * wrote nothing for NO_OUTPUT_TIMEOUT_MS while the tab kept saying it was
 * working) is CANCELLED:
 * the tab is told on its poll stream so it aborts the runtime request, and any
 * report that still arrives for it is dropped and answered with
 * `cancelled: true`, which also stops a tab that missed the poll message.
 * Without this the player's model kept generating a reply nobody would read,
 * and the next turn queued behind it.
 */

import { randomUUID } from "node:crypto";
import { redis, redisSub } from "../redis.js";

/** Wire payload the browser forwards verbatim to the local OpenAI-compatible endpoint. */
export interface BridgeJobPayload {
  /** Bare model id as the local runtime knows it — no `local/` prefix. */
  model: string;
  messages: Array<{ role: string; content: unknown }>;
  max_tokens?: number;
  response_format?: { type: 'json_object' };
  temperature?: number;
  top_p?: number;
  top_k?: number;
  min_p?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  /** Ollama's `think`: true only when the player turned thinking on for this turn (see LocalBridgeProvider). */
  think?: boolean;
  /**
   * The thinking level the player chose, sent only when thinking is on. The
   * browser knows what the runtime and model accept, so it turns this into the
   * right shape (Ollama's `think`, LM Studio's `reasoning_effort`) or drops it.
   */
  reasoning_effort?: "low" | "medium" | "high";
  /**
   * Context window to run the local model at. The runtime's own default is
   * often far below what we packed (Ollama shipped 32k while our prompt
   * budget assumed 262k), and everything past it is dropped SILENTLY — off the
   * front, which is exactly where the persona and lorebook live. The browser
   * passes this through as `num_ctx` / equivalent so the runtime either fits
   * the prompt or fails loudly.
   */
  num_ctx?: number;
}

export interface BridgeJob {
  requestId: string;
  payload: BridgeJobPayload;
}

/** What the browser sends back, one batch at a time. */
export type BridgeEvent =
  /** `reasoning` is the model's thinking from the same batch, kept apart from the story text. */
  | { kind: "chunk"; requestId: string; delta: string; reasoning?: string }
  | { kind: "done"; requestId: string; stopReason?: string; usage?: { promptTokens: number; completionTokens: number } }
  | { kind: "error"; requestId: string; message: string };

/**
 * What the browser may report: an event for the turn, or a bare sign that it
 * is still working on it. `working` comes while the runtime has written
 * nothing lately (loading the model, reading a long prompt) so a slow start
 * isn't taken for a dead tab. It only counts as activity; the turn never sees it.
 */
export type BridgeReport = BridgeEvent | { kind: "working"; requestId: string };

/** A live browser poll connection on THIS instance. */
interface Connection {
  id: string;
  userId: string;
  send: (job: BridgeJob) => void;
  /** Tell the tab to stop a job; absent for callers that can't (tests, old shapes). */
  cancel?: (requestId: string) => void;
  /** Set when the socket drops so we stop handing it work. */
  closed: boolean;
}

/** A generateStream() call on THIS instance waiting to be fed. */
interface Pending {
  requestId: string;
  queue: BridgeEvent[];
  /** Resolves the iterator's current await, if it is parked. */
  wake: (() => void) | null;
  settled: boolean;
  /** Last time the tab said anything about this job, `working` included. */
  lastActivity: number;
  /** Last time the model actually wrote something (or the job started). */
  lastOutput: number;
}

const connections = new Map<string, Connection[]>();
const pending = new Map<string, Pending>();

/**
 * Jobs abandoned recently, by requestId → when we stop remembering. Kept on
 * every instance (cancels fan out like everything else) so a late report is
 * recognised wherever its POST lands.
 */
const cancelled = new Map<string, number>();
/** Longer than any report could trail a cancel; ids are random UUIDs, so forgetting is safe. */
const CANCELLED_TTL_MS = 10 * 60_000;
const MAX_CANCELLED = 5_000;

function rememberCancelled(requestId: string): void {
  const now = Date.now();
  // Insertion order is expiry order, so the stale ones are at the front.
  for (const [id, expiresAt] of cancelled) {
    if (expiresAt > now && cancelled.size < MAX_CANCELLED) break;
    cancelled.delete(id);
  }
  cancelled.set(requestId, now + CANCELLED_TTL_MS);
}

function isCancelled(requestId: string): boolean {
  const expiresAt = cancelled.get(requestId);
  if (expiresAt === undefined) return false;
  if (expiresAt > Date.now()) return true;
  cancelled.delete(requestId);
  return false;
}

const CHANNEL = "yumina:local-bridge";

/**
 * How long a turn may go without a single token before we give up.
 *
 * Generous on purpose: a cold local model loads 17GB off disk before it emits
 * anything (measured ~60s on an NVMe laptop), and a long prompt then prefills
 * for another few seconds. A cloud timeout would fire during normal startup.
 */
const INACTIVITY_TIMEOUT_MS = 180_000;

/**
 * How long a turn may go without the model writing anything, even while the
 * tab keeps saying it is still working (a `working` report).
 *
 * Only the model's silence counts: every chunk, thinking included, restarts
 * the clock, so a model that is streaming is never cut off however long its
 * reply runs. What this catches is a runtime that hangs before (or between)
 * tokens while the tab stays open and alive. Fifteen minutes is far past a
 * cold load plus a long prefill on a slow machine, which take minutes; a
 * model slower than that to start is not playable anyway.
 */
export const NO_OUTPUT_TIMEOUT_MS = 15 * 60_000;

// ── Redis fan-out ────────────────────────────────────────────────────────────

let subscribed = false;

/** Idempotent — safe to call from route setup and from tests. */
export function initLocalBridge(): void {
  if (subscribed || !redisSub) return;
  subscribed = true;
  redisSub.subscribe(CHANNEL).catch((err) => {
    console.warn("[LocalBridge] subscribe failed:", err instanceof Error ? err.message : err);
  });
  redisSub.on("message", (channel, raw) => {
    if (channel !== CHANNEL) return;
    let msg: unknown;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    routeRemote(msg as RemoteMessage);
  });
}

type RemoteMessage =
  | { type: "job"; userId: string; job: BridgeJob }
  | { type: "event"; event: BridgeReport }
  | { type: "cancel"; userId: string; requestId: string };

function routeRemote(msg: RemoteMessage): void {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "job") {
    // Another instance took a turn for a user whose browser is connected here.
    void takeRemoteJob(msg.userId, msg.job);
  } else if (msg.type === "event") {
    // The browser's POST landed on another instance; the waiting iterator is here.
    applyEventLocally(msg.event);
  } else if (msg.type === "cancel") {
    // The turn was abandoned elsewhere; the tab may be polling here.
    cancelLocally(msg.userId, msg.requestId);
  }
}

const CLAIM_TTL_MS = 10 * 60_000;

/** First instance to claim a published job hands it to its tab; the rest stand down. */
async function claimJob(requestId: string): Promise<boolean> {
  if (!redis) return true;
  try {
    return (await redis.set(`bridge:claim:${requestId}`, "1", "PX", CLAIM_TTL_MS, "NX")) === "OK";
  } catch {
    return true; // no Redis to ask: deliver, as before the claim existed
  }
}

/**
 * A job published by the instance running the turn. Every instance holding a
 * connection for this player hears it, so two tabs on two instances (or one
 * tab's old and new connection across a deploy) each ran it: the GPU did the
 * work twice and both token streams landed in the same reply, interleaved.
 * Only the instance that claims the job delivers it.
 */
export async function takeRemoteJob(
  userId: string,
  job: BridgeJob,
  claim: (requestId: string) => Promise<boolean> = claimJob,
): Promise<boolean> {
  if (!hasLocalConnection(userId)) return false;
  if (!(await claim(job.requestId))) return false;
  return deliverLocally(userId, job);
}

function publish(msg: RemoteMessage): void {
  if (!redis) return;
  redis.publish(CHANNEL, JSON.stringify(msg)).catch((err) => {
    console.warn("[LocalBridge] publish failed:", err instanceof Error ? err.message : err);
  });
}

// ── Connections (browser side) ───────────────────────────────────────────────

/**
 * Register a live poll connection. Returns a disposer for the route to call on close.
 * `cancel` tells the tab to abort a job the server has stopped waiting for.
 */
export function addConnection(
  userId: string,
  send: (job: BridgeJob) => void,
  cancel?: (requestId: string) => void,
): () => void {
  const conn: Connection = { id: randomUUID(), userId, send, ...(cancel && { cancel }), closed: false };
  const list = connections.get(userId) ?? [];
  list.push(conn);
  connections.set(userId, list);

  return () => {
    conn.closed = true;
    const current = connections.get(userId);
    if (!current) return;
    const next = current.filter((c) => c.id !== conn.id);
    if (next.length === 0) connections.delete(userId);
    else connections.set(userId, next);
  };
}

/** Whether this user has a browser ready to run turns (this instance only). */
export function hasLocalConnection(userId: string): boolean {
  return (connections.get(userId) ?? []).some((c) => !c.closed);
}

function deliverLocally(userId: string, job: BridgeJob): boolean {
  const list = connections.get(userId) ?? [];
  // Most recent connection wins: a reloaded tab leaves a stale one behind for
  // as long as it takes the old socket to notice it's dead.
  for (let i = list.length - 1; i >= 0; i--) {
    const conn = list[i]!;
    if (conn.closed) continue;
    try {
      conn.send(job);
      return true;
    } catch {
      conn.closed = true;
    }
  }
  return false;
}

/**
 * Remember the job as abandoned and tell this user's tabs here to stop it.
 * Every live connection hears it, not just the newest: the job may have gone
 * to a tab that has since reconnected, and a tab not running it ignores it.
 */
function cancelLocally(userId: string, requestId: string): void {
  rememberCancelled(requestId);
  for (const conn of connections.get(userId) ?? []) {
    if (conn.closed || !conn.cancel) continue;
    try {
      conn.cancel(requestId);
    } catch {
      /* socket gone — nothing left to stop on that side */
    }
  }
}

/** Abandon a job on every instance. */
function cancelJob(userId: string, requestId: string): void {
  cancelLocally(userId, requestId);
  publish({ type: "cancel", userId, requestId });
}

// ── Advertised models ────────────────────────────────────────────────────────

/**
 * What the player's machine currently has loaded, as reported when their
 * browser connects. Cached in Redis (short TTL) so the model picker works from
 * any instance, with an in-process copy for the no-Redis case.
 *
 * TTL rather than explicit invalidation because the truth lives on someone
 * else's computer: they can pull or delete a model with us none the wiser, and
 * a stale list that self-heals in five minutes beats one that never does.
 */
export interface AdvertisedModel {
  id: string;
  name?: string;
  contextLength?: number;
  /**
   * The player's tab says this model can think (detected or set by hand).
   * Only builds that can show local thinking send it, which is what lets the
   * server turn thinking on without an older tab hanging on a long think.
   */
  thinks?: boolean;
  /**
   * The reply length cap the player set for this model in their settings, in
   * tokens. Absent means the default (LOCAL_MAX_OUTPUT_TOKENS).
   */
  maxOutput?: number;
}

const MODELS_TTL_SECONDS = 300;
const localModels = new Map<string, { models: AdvertisedModel[]; expiresAt: number }>();

export function setAdvertisedModels(userId: string, models: AdvertisedModel[]): void {
  localModels.set(userId, { models, expiresAt: Date.now() + MODELS_TTL_SECONDS * 1000 });
  redis
    ?.set(`bridge:models:${userId}`, JSON.stringify(models), "EX", MODELS_TTL_SECONDS)
    .catch(() => { /* cache miss just means an empty picker */ });
}

export async function getAdvertisedModels(userId: string): Promise<AdvertisedModel[]> {
  const local = localModels.get(userId);
  if (local && local.expiresAt > Date.now()) return local.models;
  localModels.delete(userId);

  if (!redis) return [];
  try {
    const raw = await redis.get(`bridge:models:${userId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AdvertisedModel[]) : [];
  } catch {
    return [];
  }
}

// ── Events (browser → waiting iterator) ──────────────────────────────────────

function applyEventLocally(event: BridgeReport): boolean {
  const entry = pending.get(event.requestId);
  if (!entry || entry.settled) return false;
  const now = Date.now();
  entry.lastActivity = now;
  // Nothing to pass on and nothing to wake for: the waiting loop reads
  // lastActivity when its timer comes round.
  if (event.kind === "working") return true;
  entry.queue.push(event);
  entry.lastOutput = now;
  if (event.kind !== "chunk") entry.settled = true;
  entry.wake?.();
  return true;
}

/**
 * Called by the chunk/done/error routes. Applies locally when the waiting
 * iterator lives here, otherwise fans out over Redis so the instance holding
 * it can.
 *
 * Returns "cancelled" when nobody is waiting for this job any more, so the
 * route can tell the tab to stop generating.
 */
export function submitEvent(event: BridgeReport): "ok" | "cancelled" {
  if (isCancelled(event.requestId)) return "cancelled";
  if (applyEventLocally(event)) return "ok";
  publish({ type: "event", event });
  return "ok";
}

// ── Dispatch (provider side) ─────────────────────────────────────────────────

export class NoLocalBridgeError extends Error {
  constructor() {
    super("No local model is connected. Open Yumina in a browser tab on the computer running your model.");
    this.name = "NoLocalBridgeError";
  }
}

/**
 * Hand one turn to the player's browser and yield its output.
 *
 * Throws NoLocalBridgeError synchronously when nothing is connected anywhere —
 * the caller turns that into a player-readable message rather than a stall.
 */
export async function* dispatchJob(
  userId: string,
  payload: BridgeJobPayload,
  signal?: AbortSignal,
): AsyncGenerator<BridgeEvent> {
  const requestId = randomUUID();
  const startedAt = Date.now();
  const entry: Pending = { requestId, queue: [], wake: null, settled: false, lastActivity: startedAt, lastOutput: startedAt };
  pending.set(requestId, entry);

  const job: BridgeJob = { requestId, payload };
  let dispatched = false;

  try {
    if (!deliverLocally(userId, job)) {
      if (!redis) throw new NoLocalBridgeError();
      // Another instance may hold the connection. We can't know without asking,
      // so publish and let the inactivity timeout decide if nobody answers.
      publish({ type: "job", userId, job });
    }
    dispatched = true;

    while (true) {
      if (signal?.aborted) return;

      const next = entry.queue.shift();
      if (next) {
        yield next;
        if (next.kind !== "chunk") return;
        continue;
      }

      const now = Date.now();
      const idleFor = now - entry.lastActivity;
      if (idleFor >= INACTIVITY_TIMEOUT_MS) {
        yield {
          kind: "error",
          requestId,
          message:
            "Your computer didn't respond. Check that the tab running your local model is still open and the model is loaded.",
        };
        return;
      }
      const silentFor = now - entry.lastOutput;
      if (silentFor >= NO_OUTPUT_TIMEOUT_MS) {
        yield {
          kind: "error",
          requestId,
          message:
            `Your local model wrote nothing for ${NO_OUTPUT_TIMEOUT_MS / 60_000} minutes, so the turn was stopped. Check that your model app is still running, or try a smaller model or a shorter context.`,
        };
        return;
      }

      await waitForActivity(entry, Math.min(INACTIVITY_TIMEOUT_MS - idleFor, NO_OUTPUT_TIMEOUT_MS - silentFor), signal);
    }
  } finally {
    pending.delete(requestId);
    // Ended before the tab said done or error: timed out, aborted, or the
    // caller stopped reading. Stop the player's model too.
    if (dispatched && !entry.settled) cancelJob(userId, requestId);
  }
}

/** Park until a chunk arrives, the deadline passes, or the client goes away. */
function waitForActivity(entry: Pending, timeoutMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      entry.wake = null;
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, Math.max(50, timeoutMs));
    entry.wake = finish;
    signal?.addEventListener("abort", finish, { once: true });
  });
}
