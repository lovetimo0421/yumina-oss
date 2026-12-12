/**
 * Active-stream registry — graceful deploys for in-flight LLM generations.
 *
 *   ┌──────────────┐  registerStream(ac)   ┌──────────────────┐
 *   │ SSE handler  │──────────────────────▶│  activeStreams   │
 *   │ (msg/agent/  │   unregister() in     │  Set<Controller> │
 *   │  dm/side)    │◀──────  finally  ─────│                  │
 *   └──────────────┘                       └────────┬─────────┘
 *                                                   │ SIGTERM
 *                                                   ▼
 *                       drainStreams(50s): poll until empty, then
 *                       abort stragglers with SHUTDOWN_ABORT_REASON
 *
 * Railway's web service gets 90s between SIGTERM and SIGKILL (drainingSeconds
 * in .railway/railway.ts). We drain up to ~50s so most generations finish
 * naturally, then abort the rest with a DISTINCT reason. Handlers branch on
 * that reason: a client abort (explicit stop endpoint / mid-stream credit
 * exhaustion) skips persistence, while a shutdown abort logs usage and sends
 * the client a clean SERVER_RESTART error instead of a dead connection.
 * After signaling abort, shutdown waits up to 10s for handlers to persist.
 * A plain SSE disconnect (mobile tab suspend, network drop) does NOT abort:
 * the generation finishes server-side and persists, and the client's
 * connection-loss recovery poll picks the reply up (2026-08-06 content-loss
 * fix).
 *
 * NOTE: there is deliberately NO inactivity watchdog here — the providers
 * already enforce stream-inactivity timeouts (lib/llm/constants.ts, 600s for
 * thinking models / 90s short). A route-level timer would cut off reasoning
 * models that legitimately pause output while thinking.
 */

export const SHUTDOWN_ABORT_REASON = "server-shutdown";
export const USER_STOP_ABORT_REASON = "user-stop";

const activeStreams = new Set<AbortController>();

// Session-keyed view of the same controllers. Client disconnects no longer
// abort generation (the turn finishes and persists so suspended mobile tabs
// stop losing replies) — so an EXPLICIT stop needs a server-side path: the
// stop endpoint looks the stream up by session and aborts it with
// USER_STOP_ABORT_REASON (which handlers treat as a client abort: discard,
// don't charge).
const sessionStreams = new Map<string, AbortController>();

/**
 * Generations a deploy waits longer for: a reply from the player's own local
 * model. It is written on their computer, often over 10-20 minutes, so the
 * 50-second drain cut every one a deploy met. The old instance stays up for
 * them (new requests already go to the new one; the tab's token reports reach
 * this instance through the bridge's Redis fan-out), bounded by `slowWaitMs`
 * in drainStreams, which must stay under Railway's drainingSeconds.
 */
const slowStreams = new Set<AbortController>();

/** Register a generation's AbortController. Returns the deregister fn — call it in the handler's finally. */
export function registerStream(ac: AbortController, sessionId?: string, opts: { slowDrain?: boolean } = {}): () => void {
  activeStreams.add(ac);
  if (opts.slowDrain) slowStreams.add(ac);
  if (sessionId) sessionStreams.set(sessionId, ac);
  return () => {
    activeStreams.delete(ac);
    slowStreams.delete(ac);
    if (sessionId && sessionStreams.get(sessionId) === ac) sessionStreams.delete(sessionId);
  };
}

/** Abort the session's in-flight generation as an explicit user stop. Returns false when nothing was running. */
export function stopSessionStream(sessionId: string): boolean {
  const ac = sessionStreams.get(sessionId);
  if (!ac || ac.signal.aborted) return false;
  try {
    ac.abort(USER_STOP_ABORT_REASON);
  } catch {
    /* an already-aborted controller is fine */
  }
  return true;
}

export function activeStreamCount(): number {
  return activeStreams.size;
}

/** True when the signal was aborted by the shutdown drain (deploy), not by the client. */
export function isShutdownAbort(signal: AbortSignal): boolean {
  return signal.aborted && signal.reason === SHUTDOWN_ABORT_REASON;
}

/** True for user-stop / disconnect / mid-stream credit aborts — everything except shutdown. */
export function isClientAbort(signal: AbortSignal): boolean {
  return signal.aborted && signal.reason !== SHUTDOWN_ABORT_REASON;
}

function abortForShutdown(controllers: AbortController[]): void {
  for (const ac of controllers) {
    try {
      ac.abort(SHUTDOWN_ABORT_REASON);
    } catch {
      /* an already-aborted controller is fine */
    }
  }
}

/**
 * Shutdown drain: wait up to maxWaitMs for active generations to finish
 * naturally, then abort stragglers with the shutdown reason. Slow-drain
 * streams (local-model replies) get until slowWaitMs from the start instead,
 * when that is longer; everything else is cut at maxWaitMs as before.
 */
export async function drainStreams(
  maxWaitMs: number,
  cleanupWaitMs = 0,
  slowWaitMs = 0,
): Promise<{ finishedNaturally: boolean; abortedCount: number }> {
  const started = Date.now();
  const deadline = started + maxWaitMs;
  const slowDeadline = started + Math.max(maxWaitMs, slowWaitMs);
  const fast = () => [...activeStreams].filter((ac) => !slowStreams.has(ac));
  while (activeStreams.size > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const stragglers: AbortController[] = fast();
  abortForShutdown(stragglers);
  while ([...activeStreams].some((ac) => slowStreams.has(ac)) && Date.now() < slowDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const slowStragglers = [...activeStreams].filter((ac) => !stragglers.includes(ac));
  abortForShutdown(slowStragglers);
  stragglers.push(...slowStragglers);
  // abort() only signals the handlers; their DB writes/finally blocks are async.
  // Production must wait for unregister before process.exit, with a bound for
  // unresponsive providers. Keep the default zero for callers aborting themselves.
  const cleanupDeadline = Date.now() + cleanupWaitMs;
  while (stragglers.some(ac => activeStreams.has(ac)) && Date.now() < cleanupDeadline) {
    await new Promise(resolve => setTimeout(resolve, Math.min(50, Math.max(1, cleanupDeadline - Date.now()))));
  }
  return { finishedNaturally: stragglers.length === 0, abortedCount: stragglers.length };
}
