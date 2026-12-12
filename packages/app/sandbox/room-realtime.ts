// api.room.realtime(file, game): a card's realtime game run on Yumina's server.
// The server (game-rt live/realtime.ts) is the truth; this side runs the same
// `step` a little ahead of it so the player's own moves show at once
// (@yumina/shared realtime/client.ts does the work). Here: the wiring to the
// room the card joined, and the handle the card holds.
import {
  RT_EVENT, RealtimeClient,
  type RealtimeEndInfo, type RealtimeGame, type RealtimePlayer, type RealtimeStartInfo, type RtFrame,
} from "@yumina/shared";

export interface RoomRealtimeStartResult {
  ok: boolean;
  /** "only-host" | "starting" | "unavailable" | "server-busy" | "no-such-file" | "compile-failed" | "too-large" | "error" | "timeout" | "disconnected" */
  reason?: string;
  /** What went wrong in the rules file, when that is why. */
  message?: string;
}

export interface RoomRealtime {
  /** The host starts a game with everyone in the room (again: a new game).
   *  `options`: anything the rules' setup() should know (a map, a mode).
   *  `bots`: AI seats, ids "b1", "b2"…; the host's browser drives them with input(value, id). */
  start: (opts?: { options?: unknown; bots?: Array<{ name?: string; data?: unknown }> }) => Promise<RoomRealtimeStartResult>;
  /** The host stops the game (everyone gets "end" with reason "stopped"). */
  stop: () => Promise<{ ok: boolean; reason?: string }>;
  /** What this player is doing now: keys held, where they aim (a small JSON
   *  object, whatever the rules' step() reads). Call it on every change or every
   *  frame. `seat`: an AI seat's id, from the host. */
  input: (value: unknown, seat?: string) => void;
  /** The game right now, to draw: the player's own moves already in it,
   *  movement smoothed. A new object each call; null before a game. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  state: <S = any>() => S | null;
  /** The server's last word, a ping old: read scores and who is out from this. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  confirmed: <S = any>() => S | null;
  readonly running: boolean;
  /** This player's id in the room ("p1"), the key of their entry in `inputs`. */
  readonly me: string | null;
  readonly players: RealtimePlayer[];
  /** Round trip to the server in ms, to show. */
  readonly ping: number;
  /** How the last game ended, or null. */
  readonly ended: RealtimeEndInfo | null;
  /** "start" (info) · "end" ({ result, reason?, message? }) · "event" (name, data: what the
   *  rules emit()ted) · "players" (players) · "error" (message: step() threw in this browser).
   *  Returns the unsubscribe. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on: (type: "start" | "end" | "event" | "players" | "error", cb: (...args: any[]) => void) => () => void;
  close: () => void;
}

export interface RoomRealtimeDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  call: (method: string, args: unknown[], timeoutMs?: number) => Promise<any>;
  post: (method: string, args: unknown[]) => void;
  /** Subscribe to the room's frames; returns the unsubscribe. */
  frames: (cb: (frame: Record<string, unknown>) => void) => () => void;
  /** This player's id in the room they joined, or null. */
  me: () => string | null;
  /** Whether this player hosts the room: the host's browser plays the AI seats (the game's bot()). */
  isHost?: () => boolean;
}

/** The handle, with what only the sandbox uses. */
export type RoomRealtimeHandle = RoomRealtime & {
  readonly closed: boolean;
  /** The room's welcome carried a game already on (this player came in mid-game). */
  adopt(frame: unknown): void;
  /** The card left the room or joined another: the last room's game, its result
   *  and what was held there are not this room's. */
  forget(): void;
};

/** A frame of a realtime game: the handle's, not for a card's own onFrame. */
export function isRealtimeFrame(frame: Record<string, unknown> | null | undefined): boolean {
  return !!frame && frame.t === "event" && frame.name === RT_EVENT;
}

type EventType = "start" | "end" | "event" | "players" | "error";
const START_TIMEOUT_MS = 15_000;

export function createRoomRealtime(file: string, game: RealtimeGame, deps: RoomRealtimeDeps): RoomRealtimeHandle {
  let client: RealtimeClient | null = null;
  let closed = false;
  let settle: ((r: RoomRealtimeStartResult) => void) | null = null;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handlers: Record<EventType, Set<(...args: any[]) => void>> = { start: new Set(), end: new Set(), event: new Set(), players: new Set(), error: new Set() };
  const wanted = new Map<string, unknown>();
  const SELF = "\u0000me";

  const fire = (type: EventType, ...args: unknown[]) => {
    for (const cb of [...handlers[type]]) {
      try { cb(...args); } catch (error) { console.error("[room.realtime] handler failed", error); }
    }
  };
  const answer = (r: RoomRealtimeStartResult) => {
    if (settleTimer) clearTimeout(settleTimer);
    settleTimer = null;
    const done = settle;
    settle = null;
    done?.(r);
  };

  /** The client for the seat this player holds now (a new room is a new seat). */
  const ensure = (): RealtimeClient | null => {
    const me = deps.me();
    if (!me || closed) return null;
    if (client && client.me === me) return client;
    const c = new RealtimeClient(game, { me, send: (m) => deps.post("room.rt", [m]) });
    c.on("start", (info: RealtimeStartInfo) => { botSent.clear(); botFailed = false; fire("start", info); });
    c.on("end", (info: RealtimeEndInfo) => fire("end", info));
    c.on("event", (name: string, data: unknown) => fire("event", name, data));
    c.on("players", (players: RealtimePlayer[]) => fire("players", players));
    c.on("error", (message: string) => fire("error", message));
    for (const [seat, value] of wanted) c.input(value, seat === SELF ? undefined : seat);
    client = c;
    return c;
  };

  const off = deps.frames((frame) => {
    if (closed) return;
    if (frame.t === "event" && frame.name === RT_EVENT) {
      const body = frame.body as RtFrame | null;
      if (!body || typeof body !== "object") return;
      if (body.y === "fail") {
        answer({ ok: false, reason: body.reason, ...(body.message ? { message: body.message } : {}) });
        return;
      }
      const c = ensure();
      if (!c) return;
      c.receive(body);
      if (body.y === "start") answer({ ok: true });
      return;
    }
    if (frame.t === "status" && frame.state === "closed") {
      if (client?.running) client.receive({ y: "end", k: client.tick, result: null, reason: "disconnected" });
      answer({ ok: false, reason: "disconnected" });
      return;
    }
    // Back in the room (a reconnect): pick the game up where it is now.
    if (frame.t === "status" && frame.state === "open") deps.post("room.rt", [{ full: 1 }]);
  });
  const timer = setInterval(() => client?.poll(), 100);
  // AI seats: the host's browser asks the game's bot() what each one presses,
  // about 20 times a second, and sends it as that seat's input.
  const botSent = new Map<string, string>();
  let botFailed = false;
  const driveBots = () => {
    const c = client;
    if (!c?.running || !game.bot || !deps.isHost?.()) return;
    const bots = c.players.filter((p) => p.bot);
    if (!bots.length) return;
    const tickRate = c.config?.tickRate ?? 30;
    for (const p of bots) {
      const state = c.state();
      if (!state) return;
      let value: unknown;
      try {
        value = game.bot(state, p.id, { tick: c.tick, dt: 1 / tickRate, random: Math.random, players: c.players, options: null, emit: () => {}, predict: true });
      } catch (error) {
        if (!botFailed) fire("error", `bot() failed: ${error instanceof Error ? error.message : String(error)}`);
        botFailed = true;
        return;
      }
      const text = JSON.stringify(value ?? {});
      if (botSent.get(p.id) === text) continue;
      botSent.set(p.id, text);
      c.input(value ?? {}, p.id);
    }
  };
  const botTimer = game.bot ? setInterval(driveBots, 50) : null;
  // Made after joining a room where a game is already on: ask for it.
  if (deps.me()) deps.post("room.rt", [{ full: 1 }]);

  return {
    start: async (opts) => {
      if (closed) return { ok: false, reason: "closed" };
      let ack: { ok?: boolean; body?: { reason?: string } } | null = null;
      try {
        ack = await deps.call("room.cmd", ["rt.start", { file, options: opts?.options ?? null, bots: opts?.bots ?? [] }], 12_000);
      } catch {
        return { ok: false, reason: "timeout" };
      }
      if (!ack?.ok) return { ok: false, reason: ack?.body?.reason ?? "failed" };
      answer({ ok: false, reason: "replaced" });
      return new Promise<RoomRealtimeStartResult>((resolve) => {
        settle = resolve;
        settleTimer = setTimeout(() => answer({ ok: false, reason: "timeout" }), START_TIMEOUT_MS);
      });
    },
    stop: async () => {
      try {
        const ack = await deps.call("room.cmd", ["rt.stop", {}], 12_000) as { ok?: boolean; body?: { reason?: string } } | null;
        return ack?.ok ? { ok: true } : { ok: false, reason: ack?.body?.reason ?? "failed" };
      } catch {
        return { ok: false, reason: "timeout" };
      }
    },
    input: (value, seat) => {
      if (closed) return;
      wanted.set(seat ?? SELF, value);
      ensure()?.input(value, seat);
    },
    state: () => (client && !closed ? (client.state() as never) : null),
    confirmed: () => (client && !closed ? (client.confirmed() as never) : null),
    get running() { return !closed && client?.running === true; },
    get me() { return deps.me(); },
    get players() { return client?.players ?? []; },
    get ping() { return client?.ping ?? 0; },
    get ended() { return client?.ended ?? null; },
    get closed() { return closed; },
    adopt: (frame) => {
      if (closed || !frame || typeof frame !== "object" || (frame as RtFrame).y !== "start") return;
      ensure()?.receive(frame as RtFrame);
    },
    forget: () => {
      if (closed) return;
      answer({ ok: false, reason: "left" });
      client = null;
      wanted.clear();
    },
    on: (type, cb) => {
      const set = handlers[type];
      if (!set) return () => {};
      set.add(cb);
      return () => { set.delete(cb); };
    },
    close: () => {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      if (botTimer) clearInterval(botTimer);
      off();
      answer({ ok: false, reason: "closed" });
      client = null;
    },
  };
}
