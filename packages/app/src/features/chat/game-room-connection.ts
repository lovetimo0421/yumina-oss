import { holdReload } from "@/lib/reload-safety";
import { selfTestTicketField } from "@/features/story-room/self-test";
import { getGameIdentityClient, type GuestIdentity } from "@/lib/game-identity";

const INPUT_MIN_INTERVAL_MS = 90;
/** Live-room messages per second (game-rt cuts a socket past 120 frames/s). */
const MESSAGES_PER_SECOND = 60;
/** While a realtime game is sending inputs (one a step, up to 60 a second),
 *  messages get less: the two together must stay under the socket's 120. */
const MESSAGES_PER_SECOND_IN_GAME = 40;
const REALTIME_PER_SECOND = 70;
type CommandResult = { ok: boolean; body?: unknown };
export interface JoinResult {
  ok: boolean;
  seatId?: string;
  roomId?: string;
  tick?: number;
  snap?: unknown;
  reason?: string;
}
interface ConnectionOptions {
  fetch?: typeof fetch;
  socket?: (url: string) => WebSocket;
  guest?: () => Promise<GuestIdentity | null>;
  apiBase?: string;
  joinTimeoutMs?: number;
  /** Waits between reconnect attempts (ms); the last repeats. Tests shorten them. */
  retryDelaysMs?: number[];
}
type JoinOpts = { worldId?: string; roomWorldId?: string; password?: string };

/** After a dropped connection: waits before each new attempt, the last repeating. */
const RETRY_DELAYS_MS = [400, 1000, 2000, 3000];
/** Attempts (while the page is in view) before the room is given up as closed:
 *  long enough for game-rt to restart after a deploy (about a minute). */
const MAX_RETRIES = 60;
/** A refusal on a reconnect that may pass (the server is restarting, the old
 *  socket isn't known dead yet); anything else (kicked, removed, the room is
 *  full or locked to newcomers…) ends it. */
const TRANSIENT = new Set([
  "timeout", "closed", "network", "unavailable", "rate-limited", "temporarily-unavailable", "room-closing",
  "no-such-room", "already-seated", "hello-timeout", "bad-assignment", "join-unavailable",
]);
const transient = (reason: string) => TRANSIENT.has(reason) || /^ticket-5\d\d$/.test(reason);

/** Parent-owned transport. Credentials and sockets never enter creator code. */
export class GameRoomConnection {
  private ws: WebSocket | null = null;
  private epoch = 0;
  private cancelJoin: (() => void) | null = null;
  private cmdCounter = 0;
  private pendingCmds = new Map<string, { resolve: (r: CommandResult) => void; timer: ReturnType<typeof setTimeout> }>();
  private inputSeq = 0;
  private lastInputAt = 0;
  private pendingInput: Record<string, unknown> | null = null;
  private inputTimer: ReturnType<typeof setTimeout> | null = null;
  private releaseReloadHold: (() => void) | null = null;
  /** The room this connection stays in: set by join, cleared by destroy. */
  private target: { roomId: string; opts: JoinOpts } | null = null;
  /** The current target was joined once: a drop from now on is reconnected. */
  private inRoom = false;
  private attemptSeq = 0;
  private retries = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private wake: (() => void) | null = null;
  /** The server said why it closed (kicked, removed, replaced…): no reconnect. */
  private ended = false;
  /** What the card last heard, so a reconnect only tells it what changed. */
  private heard: { host?: unknown; kept?: string; locked?: unknown; friends?: unknown } = {};

  constructor(private onFrame: (frame: Record<string, unknown>) => void, private options: ConnectionOptions = {}) {}

  /** One bounded, cancellable attempt; a stale attempt cannot replace a new socket.
   *  `worldId` names the card for a `rules:` table (its rules file runs there)
   *  and for a `live:` room (a card's realtime room, game-rt live/room.ts).
   *  `roomWorldId`: the room is another language version's of this card (an
   *  invite from it); the server checks the two are one card.
   *  `password`: a live room whose host set one (game-rt live/room.ts). */
  join(roomId: string, opts: JoinOpts = {}): Promise<JoinResult> {
    this.destroy();
    this.target = { roomId, opts };
    return this.attempt(roomId, opts);
  }

  private attempt(roomId: string, opts: JoinOpts): Promise<JoinResult> {
    const epoch = this.epoch;
    const seq = ++this.attemptSeq;
    const reconnecting = this.inRoom;
    this.ended = false;
    this.releaseReloadHold = holdReload("game-room");
    const controller = new AbortController();
    const fetcher = this.options.fetch ?? fetch;
    const apiBase = this.options.apiBase ?? import.meta.env?.VITE_API_URL ?? "";
    return new Promise(resolve => {
      let settled = false;
      const settle = (result: JoinResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (epoch === this.epoch) this.cancelJoin = null;
        resolve(result);
      };
      const fail = (reason: string) => {
        if (settled) return;
        settle({ ok: false, reason });
        controller.abort();
        if (epoch === this.epoch && seq === this.attemptSeq) {
          this.cleanup(reason);
          if (reconnecting) this.retryAfter(reason);
        }
      };
      const timeout = setTimeout(() => fail("timeout"), this.options.joinTimeoutMs ?? 15_000);
      this.cancelJoin = () => fail("cancelled");
      const alive = () => epoch === this.epoch && seq === this.attemptSeq && !controller.signal.aborted;
      const request = (path: string, body: unknown) => fetcher(`${apiBase}/api/game/${path}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        credentials: "include", body: JSON.stringify(body), signal: controller.signal,
      });
      void (async () => {
        try {
          // Rules tables and live rooms belong to one card and seat accounts only.
          const rules = roomId.startsWith("rules:") || roomId.startsWith("live:");
          let response = await request("ticket", rules ? { roomId, worldId: opts.worldId, ...(opts.roomWorldId && opts.roomWorldId !== opts.worldId ? { roomWorldId: opts.roomWorldId } : {}), ...selfTestTicketField(roomId) } : { roomId });
          if (!alive()) return;
          // Rules tables seat accounts only: the ticket carries the card's age gate.
          if (response.status === 401 && rules) { fail("sign-in-required"); return; }
          if (response.status === 401) {
            const guest = await (this.options.guest ? this.options.guest() : getGameIdentityClient().then(c => c?.markGuestVisit() ?? null));
            if (!alive()) return;
            response = await request("guest-ticket", { roomId, guestToken: guest?.guestToken });
          }
          if (!alive()) return;
          if (!response.ok) {
            // A rules table's refusal names its fix (birth-year-required, adult-required…).
            const refusal = rules && response.status !== 503 && response.status !== 429
              ? await response.json().then((b: { error?: unknown }) => typeof b?.error === "string" ? b.error : null, () => null)
              : null;
            if (!alive()) return;
            fail(refusal ?? (response.status === 503 ? "unavailable" : response.status === 429 ? "rate-limited" : `ticket-${response.status}`));
            return;
          }
          const data = await response.json() as { ticket: string; url: string };
          if (!alive()) return;
          if (!data.ticket || typeof data.ticket !== "string" || typeof data.url !== "string" || !/^wss?:\/\//.test(data.url)) {
            fail("bad-assignment"); return;
          }
          let ws: WebSocket;
          try { ws = this.options.socket ? this.options.socket(data.url) : new WebSocket(data.url); }
          catch { fail("bad-url"); return; }
          this.ws = ws;
          ws.onopen = () => { if (alive()) { try { ws.send(JSON.stringify({ t: "hello", ticket: data.ticket, ...(opts.password ? { password: opts.password.slice(0, 64) } : {}) })); } catch { fail("closed"); } } };
          ws.onmessage = ev => {
            if (!alive()) return;
            let frame: Record<string, unknown>;
            try {
              const parsed = JSON.parse(String(ev.data));
              if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
              frame = parsed;
            } catch { return; }
            if (!settled && frame.t === "welcome") {
              settle({ ok: true, seatId: frame.seatId as string, roomId: frame.roomId as string, tick: frame.tick as number, snap: frame.snap });
              this.inRoom = true;
              this.retries = 0;
              this.onFrame({ t: "status", state: "open" });
              if (reconnecting) this.catchUp(roomId, frame);
              else this.remember(frame.snap);
              return;
            }
            if (frame.t === "reject") { fail(typeof frame.reason === "string" ? frame.reason : "rejected"); return; }
            if (frame.t === "bye") {
              // The server going down for a restart: the room comes back, and so do we.
              if (frame.reason === "server-restart") return;
              this.ended = true;
            }
            this.note(frame);
            if (frame.t === "ack") {
              const pending = this.pendingCmds.get(frame.id as string);
              if (pending) { clearTimeout(pending.timer); this.pendingCmds.delete(frame.id as string); pending.resolve({ ok: frame.ok === true, body: frame.body }); }
              return;
            }
            this.onFrame(frame);
          };
          ws.onclose = () => {
            if (!alive()) return;
            const wasIn = settled;
            settle({ ok: false, reason: "closed" });
            controller.abort();
            this.cleanup("closed");
            // In the room and dropped without being told why (a network
            // change, a server restart): back into the same room and seat.
            if ((wasIn || reconnecting) && !this.ended && this.target) {
              this.retryAfter("closed");
              return;
            }
            this.onFrame({ t: "status", state: "closed" });
          };
          ws.onerror = () => { /* Browser emits close next; the attempt deadline also bounds this. */ };
        } catch { if (alive()) fail("network"); }
      })();
    });
  }

  sendInput(body: Record<string, unknown>): void {
    if (this.ws?.readyState !== 1) return;
    this.pendingInput = { ...this.pendingInput, ...body };
    const dueIn = this.lastInputAt + INPUT_MIN_INTERVAL_MS - Date.now();
    if (dueIn <= 0) this.flushInput();
    else if (!this.inputTimer) this.inputTimer = setTimeout(() => this.flushInput(), dueIn);
  }
  private flushInput(): void {
    if (this.inputTimer) { clearTimeout(this.inputTimer); this.inputTimer = null; }
    if (!this.pendingInput || this.ws?.readyState !== 1) return;
    this.lastInputAt = Date.now();
    try { this.ws.send(JSON.stringify({ t: "input", seq: ++this.inputSeq, body: this.pendingInput })); } catch { /* close handles transport failure */ }
    this.pendingInput = null;
  }
  /** A live room's message: sent as is, never merged with the next one (unlike
   *  sendInput). At most MESSAGES_PER_SECOND go out; past that it returns false
   *  and drops the message, so a runaway card loop can't get the socket cut. */
  sendMessage(to: unknown, data: unknown): boolean {
    if (this.ws?.readyState !== 1) return false;
    const now = Date.now();
    const rate = now - this.rtAt < 2000 ? MESSAGES_PER_SECOND_IN_GAME : MESSAGES_PER_SECOND;
    this.msgTokens = Math.min(rate, this.msgTokens + ((now - this.msgAt) * rate) / 1000);
    this.msgAt = now;
    if (this.msgTokens < 1) return false;
    this.msgTokens--;
    try { this.ws.send(JSON.stringify({ t: "input", seq: ++this.inputSeq, body: to === undefined || to === null ? { data } : { to, data } })); } catch { return false; }
    return true;
  }
  private msgTokens = MESSAGES_PER_SECOND;
  private msgAt = 0;
  /** A realtime game's message (inputs for a step, a ping): sent at once, as
   *  is. The card's runtime sends one a step at most (sandbox api.room.realtime). */
  sendRealtime(message: unknown): boolean {
    if (this.ws?.readyState !== 1) return false;
    const now = Date.now();
    this.rtTokens = Math.min(REALTIME_PER_SECOND, this.rtTokens + ((now - this.rtAt) * REALTIME_PER_SECOND) / 1000);
    this.rtAt = now;
    if (this.rtTokens < 1) return false;
    this.rtTokens--;
    try { this.ws.send(JSON.stringify({ t: "input", seq: ++this.inputSeq, body: { rt: message } })); } catch { return false; }
    return true;
  }
  private rtTokens = REALTIME_PER_SECOND;
  private rtAt = 0;
  sendCommand(name: string, body?: unknown): Promise<CommandResult> {
    if (this.ws?.readyState !== 1) return Promise.resolve({ ok: false, body: { reason: "not-connected" } });
    if (this.pendingCmds.size >= 64) return Promise.resolve({ ok: false, body: { reason: "busy" } });
    const id = `c${++this.cmdCounter}`;
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.pendingCmds.delete(id); resolve({ ok: false, body: { reason: "timeout" } });
      }, 10_000);
      this.pendingCmds.set(id, { resolve, timer });
      try { this.ws!.send(JSON.stringify({ t: "cmd", id, name, body })); }
      catch { clearTimeout(timer); this.pendingCmds.delete(id); resolve({ ok: false, body: { reason: "closed" } }); }
    });
  }
  private cleanup(reason: string): void {
    this.releaseReloadHold?.(); this.releaseReloadHold = null;
    if (this.inputTimer) clearTimeout(this.inputTimer);
    this.inputTimer = null; this.pendingInput = null;
    for (const pending of this.pendingCmds.values()) { clearTimeout(pending.timer); pending.resolve({ ok: false, body: { reason } }); }
    this.pendingCmds.clear();
    const ws = this.ws; this.ws = null;
    if (ws) { ws.onclose = ws.onmessage = ws.onopen = ws.onerror = null; try { ws.close(); } catch { /* already closed */ } }
  }
  /** Tries the room again after a wait; past MAX_RETRIES (or a refusal that
   *  won't pass) the card hears it closed, as before reconnecting existed. */
  private retryAfter(reason: string): void {
    if (!this.target || this.retryTimer || this.wake) return;
    if (!transient(reason) || this.retries >= MAX_RETRIES) {
      this.inRoom = false;
      this.onFrame({ t: "status", state: "closed", ...(reason !== "closed" ? { reason } : {}) });
      return;
    }
    if (this.retries === 0) this.onFrame({ t: "status", state: "reconnecting" });
    const delays = this.options.retryDelaysMs ?? RETRY_DELAYS_MS;
    const wait = delays[Math.min(this.retries, delays.length - 1)] ?? 1000;
    const epoch = this.epoch;
    const go = () => {
      this.retryTimer = null;
      this.wake = null;
      if (epoch !== this.epoch || !this.target) return;
      // A page out of view doesn't use up its tries: it tries again once seen.
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        const seen = () => {
          if (document.visibilityState === "hidden" || this.wake !== seen) return;
          document.removeEventListener("visibilitychange", seen);
          this.wake = null;
          go();
        };
        this.wake = seen;
        document.addEventListener("visibilitychange", seen);
        return;
      }
      this.retries++;
      void this.attempt(this.target.roomId, this.target.opts);
    };
    this.retryTimer = setTimeout(go, wait);
  }

  /** Frames the card saw, to tell after a reconnect only what changed. */
  private note(frame: Record<string, unknown>): void {
    if (frame.t !== "event") return;
    const body = (frame.body && typeof frame.body === "object" ? frame.body : {}) as Record<string, unknown>;
    if (frame.name === "$host") this.heard.host = body.host;
    else if (frame.name === "$kept") this.heard.kept = JSON.stringify(body.data ?? null);
    else if (frame.name === "$locked") this.heard.locked = body.locked;
    else if (frame.name === "$friends") this.heard.friends = body.friends;
  }
  private remember(snap: unknown): void {
    const s = (snap && typeof snap === "object" ? snap : {}) as Record<string, unknown>;
    this.heard = { host: s.host, kept: JSON.stringify(s.kept ?? null), locked: s.locked, friends: s.friends };
  }

  /** Back in after a drop: the card's join already resolved long ago, so what
   *  the welcome says reaches it as the frames it would have heard. A table
   *  gets its snapshot; a live room the host, kept blob and lock if they moved
   *  (its people come as the presence frame that follows the welcome). */
  private catchUp(roomId: string, welcome: Record<string, unknown>): void {
    const snap = (welcome.snap && typeof welcome.snap === "object" ? welcome.snap : null) as Record<string, unknown> | null;
    if (!snap) return;
    if (roomId.startsWith("rules:")) {
      this.onFrame({ t: "snap", tick: welcome.tick, body: snap });
      return;
    }
    if (snap.live !== true) return;
    if (snap.host !== this.heard.host) this.onFrame({ t: "event", name: "$host", body: { host: snap.host ?? null, from: this.heard.host ?? null } });
    const kept = JSON.stringify(snap.kept ?? null);
    if (kept !== this.heard.kept) this.onFrame({ t: "event", name: "$kept", body: { data: snap.kept ?? null } });
    if (snap.locked !== this.heard.locked) this.onFrame({ t: "event", name: "$locked", body: { locked: snap.locked === true } });
    if (snap.friends !== this.heard.friends) this.onFrame({ t: "event", name: "$friends", body: { friends: snap.friends === true } });
    this.remember(snap);
  }

  destroy(): void {
    this.target = null;
    this.inRoom = false;
    this.retries = 0;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.wake && typeof document !== "undefined") document.removeEventListener("visibilitychange", this.wake);
    this.wake = null;
    this.cancelJoin?.(); this.cancelJoin = null;
    this.epoch++;
    this.cleanup("cancelled");
    this.lastInputAt = 0; this.inputSeq = 0;
  }
}
