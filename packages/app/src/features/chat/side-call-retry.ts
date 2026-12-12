/**
 * `api.ai.complete` that survives a deploy.
 *
 * Every deploy stops the old server: a side call still running ~50 s after
 * that is cut (lib/stream-registry.ts). Long calls, such as a reasoning model
 * writing a whole game script, met that often, and the card got an empty or
 * failed reply. An interrupted call is never charged (completions.ts bills
 * only finished replies), so this sends it again to the new server, waiting a
 * little first, up to MAX_RETRIES times.
 *
 * A card may already have shown part of the first attempt through onDelta.
 * There is no way to take that back, so after a cut that had streamed text the
 * new attempt's text is not streamed again; the card gets the whole new reply
 * from onDone, which is what `api.ai.complete` resolves with.
 */
import { createSideCallStreamReader } from "./side-call-stream";

export interface SideCallCallbacks {
  onDelta: (text: string) => void;
  onDone: (fullText: string) => void;
  onError: (error: string) => void;
}

export const RETRY_DELAYS_MS = [3_000, 8_000, 15_000];
export const RESTART_ERROR = "The server restarted while replying. Please try again.";
/** Answers the old server or the proxy gives while a deploy switches over. */
const SWITCHOVER_STATUS = new Set([502, 503, 504]);
const PING_EVERY_MS = 2_000;

type Outcome = { kind: "done"; text: string } | { kind: "error"; message: string } | { kind: "interrupted"; streamed: string; message?: string };

export interface RunSideCallOptions {
  /** Sends the request once; called again for each retry. */
  send: () => Promise<Response>;
  callbacks: SideCallCallbacks;
  delays?: number[];
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function runSideCall({ send, callbacks, delays = RETRY_DELAYS_MS, sleep = defaultSleep }: RunSideCallOptions): Promise<void> {
  // An empty delta re-arms the sandbox's idle timer, so the card's call stays
  // open while we think or wait.
  const ping = () => callbacks.onDelta("");
  let shownText = false;

  for (let attempt = 0; ; attempt++) {
    const quiet = shownText; // this attempt's text is not streamed (see above)
    const outcome = await attemptOnce(send, attempt > 0, {
      onText: (t) => {
        if (quiet) ping();
        else {
          shownText = true;
          callbacks.onDelta(t);
        }
      },
      onActivity: ping,
    });
    if (outcome.kind === "done") return callbacks.onDone(outcome.text);
    if (outcome.kind === "error") return callbacks.onError(outcome.message);
    // Out of tries: say what the last attempt really met (a busy database, a
    // still-busy slot), not always "restarted".
    if (attempt >= delays.length) return callbacks.onError(outcome.message ?? RESTART_ERROR);
    // Wait in short steps, pinging, so the sandbox does not give up meanwhile.
    for (let left = delays[attempt]!; left > 0; left -= PING_EVERY_MS) {
      ping();
      await sleep(Math.min(PING_EVERY_MS, left));
    }
  }
}

async function attemptOnce(
  send: () => Promise<Response>,
  isRetry: boolean,
  on: { onText: (t: string) => void; onActivity: () => void },
): Promise<Outcome> {
  let res: Response;
  try {
    res = await send();
  } catch {
    return { kind: "interrupted", streamed: "" }; // network: server gone mid-switch
  }

  if (!res.ok) {
    const err = (await res.json().catch(() => ({ error: res.statusText }))) as { error?: string; code?: string };
    if (SWITCHOVER_STATUS.has(res.status)) return { kind: "interrupted", streamed: "", message: err.error };
    // The cut call's slot may not be free yet on a retry.
    if (isRetry && res.status === 429 && err.code === "CONCURRENT_LIMIT") return { kind: "interrupted", streamed: "", message: err.error };
    return { kind: "error", message: err.error ?? `HTTP ${res.status}` };
  }

  const body = res.body?.getReader();
  if (!body) return { kind: "error", message: "No response stream" };

  return new Promise<Outcome>((resolve) => {
    let settled = false;
    const settle = (o: Outcome) => {
      if (settled) return;
      settled = true;
      resolve(o);
    };
    // The endpoint's `done` frame repeats the entire reply and its `error`
    // frame carries no text, so the frames are told apart by event name; see
    // side-call-stream.ts.
    const sse = createSideCallStreamReader({
      onDelta: on.onText,
      onDone: (text) => settle({ kind: "done", text }),
      onError: (message) => settle({ kind: "error", message }),
      onActivity: on.onActivity,
      onInterrupted: (streamed) => settle({ kind: "interrupted", streamed }),
    });
    const decoder = new TextDecoder();
    (async () => {
      try {
        while (!settled) {
          const { done, value } = await body.read();
          if (done) break;
          sse.push(decoder.decode(value, { stream: true }));
        }
        sse.end();
      } catch {
        sse.end(); // connection reset mid-stream: settles as interrupted unless a frame already settled it
      }
      if (settled) body.cancel().catch(() => {});
    })();
  });
}
