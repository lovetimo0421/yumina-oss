import type { SSEStreamingApi } from "hono/streaming";
import { redis as defaultRedis } from "./redis.js";

type SSEMessage = Parameters<SSEStreamingApi["writeSSE"]>[0];

/** What the page lost when its connection dropped: the reply so far, as it would have streamed. */
export interface TurnPartial {
  content: string;
  reasoning: string;
  /** When the turn last wrote this copy (ms). Refreshed while the model is quiet, so a fresh one means it is still running. */
  at: number;
}

type Store = {
  set(key: string, value: string, mode: "EX", seconds: number): Promise<unknown>;
  get(key: string): Promise<string | null>;
  del(key: string): Promise<unknown>;
};

const key = (sessionId: string) => `turn:partial:${sessionId}`;

/**
 * Without Redis there is one server process (the local edition, a dev box),
 * so the copy can live in its memory: same answers, same expiry.
 */
function processStore(): Store {
  const data = new Map<string, { value: string; until: number }>();
  return {
    async set(k, value, _mode, seconds) { data.set(k, { value, until: Date.now() + seconds * 1000 }); },
    async get(k) {
      const hit = data.get(k);
      if (!hit) return null;
      if (hit.until <= Date.now()) { data.delete(k); return null; }
      return hit.value;
    },
    async del(k) { data.delete(k); },
  };
}
const defaultStore: Store = (defaultRedis as unknown as Store | null) ?? processStore();
/** Every tick sends what changed; a quiet turn (loading, a long think) still says it's alive this often. */
const TICK_MS = 1_500;
const QUIET_REFRESH_MS = 20_000;
const TTL_SECONDS = 120;
/**
 * The proxies in front of us don't always tell the server that the page went
 * away, so waiting for a write to fail is not enough: a turn still running
 * after a minute keeps a copy either way. Few cloud replies take that long.
 */
const START_AFTER_MS = 60_000;
/** A reply's thinking can run to megabytes; the page only needs to see that it is moving. */
const REASONING_TAIL = 8_000;

/**
 * Keeps a copy of a reply in progress where the page can fetch it after its
 * connection drops. The host cuts one HTTP response at 15 minutes, and a
 * local model often writes for longer: the turn goes on and is saved, but
 * the player watched the text stop. Once the turn has run a minute (or the
 * page is known to be gone), the text so far goes to Redis every 1.5 s and
 * the page's reconnect poll shows it (GET .../messages/in-flight).
 */
export class TurnPartialMirror {
  private content = "";
  private reasoning = "";
  private dirty = false;
  private lastWrite = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private ended = false;
  private readonly startedAt = Date.now();

  constructor(
    private readonly sessionId: string,
    private readonly clientGone: () => boolean,
    private readonly store: Store | null = defaultStore,
  ) {
    if (this.store) {
      this.timer = setInterval(() => void this.tick(), TICK_MS);
      this.timer.unref?.();
    }
  }

  /** Every write the turn makes to the page goes through here first. */
  forward(message: SSEMessage): void {
    if (this.ended || !this.store) return;
    const event = message.event;
    if (event !== "text" && event !== "reasoning") return;
    if (typeof message.data !== "string") return;
    let piece: unknown;
    try { piece = (JSON.parse(message.data) as { content?: unknown }).content; } catch { return; }
    if (typeof piece !== "string" || !piece) return;
    if (event === "text") this.content += piece;
    else this.reasoning = (this.reasoning + piece).slice(-REASONING_TAIL);
    this.dirty = true;
  }

  private async tick(): Promise<void> {
    if (this.ended || !this.store) return;
    const now = Date.now();
    if (!this.clientGone() && now - this.startedAt < START_AFTER_MS) return;
    if (!this.dirty && now - this.lastWrite < QUIET_REFRESH_MS) return;
    this.dirty = false;
    this.lastWrite = now;
    const value: TurnPartial = { content: this.content, reasoning: this.reasoning, at: now };
    try {
      await this.store.set(key(this.sessionId), JSON.stringify(value), "EX", TTL_SECONDS);
    } catch {
      /* the copy is a courtesy; the saved reply is what counts */
    }
  }

  /** The turn is over (saved, failed or stopped): the page reads the saved reply from now on. */
  async end(): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!this.store || this.lastWrite === 0) return;
    try { await this.store.del(key(this.sessionId)); } catch { /* expires on its own */ }
  }
}

/** The reply in progress for this conversation, if its page lost the connection; null otherwise. */
export async function readTurnPartial(sessionId: string, store: Store | null = defaultStore): Promise<TurnPartial | null> {
  if (!store) return null;
  try {
    const raw = await store.get(key(sessionId));
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<TurnPartial>;
    if (typeof value.content !== "string" || typeof value.at !== "number") return null;
    return { content: value.content, reasoning: typeof value.reasoning === "string" ? value.reasoning : "", at: value.at };
  } catch {
    return null;
  }
}
