// Realtime rules (a card's realtime game run on game-rt): what the server and
// every player's browser must agree on. Pure: no DOM, no Node, no timers.
//
// A realtime rules file is a plain module:
//   export const config = { tickRate: 60, smooth: ["x", "y"], angles: ["a"] };
//   export function setup({ players, options, random }) { return state; }
//   export function step(state, inputs, { tick, dt, random, players, emit }) { ... }
//     (inputs[player.id] is what that player holds down: {} until they press something)
//   export function join(state, player, ctx) {}      // optional
//   export function leave(state, player, ctx) {}     // optional
//   export function result(state, ctx) { return null; }  // optional: non-null ends the game
// The server runs it (QuickJS, game-server live/realtime.ts) and is the only
// truth. Each browser runs the same `step` ahead of the server on its own
// inputs (client.ts), so a key press shows at once whatever the ping is.

export const RT_MIN_TICK_RATE = 10;
export const RT_MAX_TICK_RATE = 60;
export const RT_DEFAULT_TICK_RATE = 30;
/** Most state snapshots a second, whatever the tick rate. */
export const RT_MAX_SEND_RATE = 30;
/** Bytes one player's input may take (JSON). */
export const RT_MAX_INPUT_BYTES = 1024;
/** Bytes the whole state may take (JSON): every player gets it many times a second. */
export const RT_MAX_STATE_BYTES = 64 * 1024;
/** AI seats a host may add to a game. */
export const RT_MAX_BOTS = 16;
/** The event every realtime frame rides on (`{ t: "event", name: RT_EVENT, body }`). */
export const RT_EVENT = "$rt";

export interface RealtimePlayer {
  id: string;
  name: string;
  /** An AI seat the host added: its inputs come from the host's browser. */
  bot?: boolean;
  /** Whatever the host attached to an AI seat (which brain, a colour…). */
  data?: unknown;
}

export interface RealtimeConfig {
  /** Steps a second (10–60). */
  tickRate: number;
  /** A snapshot goes out every this many steps. */
  sendEvery: number;
  /** Numeric fields drawn smoothly between steps and eased after a correction. */
  smooth: string[];
  /** Like `smooth`, for angles in radians (the short way round). */
  angles: string[];
  /** Decimal places numbers keep on the wire. */
  precision: number;
  /** A correction larger than this jumps instead of easing (a respawn, a teleport). */
  snap: number | null;
}

const names = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 40))].slice(0, 32) : [];

/** A rules file's `config`, clamped: what the server announces and every client uses. */
export function normaliseRealtimeConfig(raw: unknown): RealtimeConfig {
  const c = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
  const tickRate = Math.round(Math.min(RT_MAX_TICK_RATE, Math.max(RT_MIN_TICK_RATE, num(c.tickRate, RT_DEFAULT_TICK_RATE))));
  const sendRate = Math.min(tickRate, RT_MAX_SEND_RATE, Math.max(5, num(c.sendRate, RT_MAX_SEND_RATE)));
  const snap = num(c.snap, NaN);
  return {
    tickRate,
    sendEvery: Math.max(1, Math.round(tickRate / sendRate)),
    smooth: names(c.smooth),
    angles: names(c.angles),
    precision: Math.round(Math.min(8, Math.max(0, num(c.precision, 3)))),
    snap: snap > 0 ? snap : null,
  };
}

// ── Random numbers ────────────────────────────────────────────────────────
// One stream per step, seeded from the game's seed and the step number, the
// same on the server and in every browser: `ctx.random()` (and Math.random
// inside a step) give a predicting client what the server will get.

/** The seed of step `tick` of a game. */
export function rtSeed(seed: number, tick: number): number {
  let h = (seed | 0) ^ Math.imul(tick | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) | 0;
}

/** mulberry32, the generator game-rt's jail seeds per call (rules/sandbox.ts). */
export function rtRandom(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── State on the wire ─────────────────────────────────────────────────────

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** A JSON value with its numbers rounded to `digits` decimals (a new value). */
export function roundState(value: unknown, digits: number): unknown {
  const k = 10 ** digits;
  const walk = (v: unknown): unknown => {
    if (typeof v === "number") return Number.isInteger(v) ? v : Math.round(v * k) / k;
    if (Array.isArray(v)) return v.map(walk);
    if (isObject(v)) {
      const out: Record<string, unknown> = {};
      for (const key in v) out[key] = walk(v[key]);
      return out;
    }
    return v;
  };
  return walk(value);
}

/** A patch node: `[value]` replaces, `[]` deletes the key, an object descends.
 *  An array of unchanged length is patched by index; a changed length carries
 *  `"#": length` (truncate or extend, then patch by index). */
export type RtPatch = [] | [unknown] | { [key: string]: RtPatch | number };

/** What turns `prev` into `next` (both plain JSON); undefined when equal. */
export function diffState(prev: unknown, next: unknown): RtPatch | undefined {
  if (prev === next) return undefined;
  if (Array.isArray(prev) && Array.isArray(next)) {
    // Mostly new content (a list rebuilt each step): send it whole.
    const out: Record<string, RtPatch | number> = {};
    let changed = 0;
    if (prev.length !== next.length) out["#"] = next.length;
    for (let i = 0; i < next.length; i++) {
      const d = i < prev.length ? diffState(prev[i], next[i]) : ([next[i]] as [unknown]);
      if (d !== undefined) { out[i] = d; changed++; }
    }
    if (!changed && prev.length === next.length) return undefined;
    if (changed > 4 && changed * 2 > next.length && prev.length !== next.length) return [next];
    return out;
  }
  if (isObject(prev) && isObject(next)) {
    const out: Record<string, RtPatch | number> = {};
    let any = false;
    for (const key in next) {
      const d = key in prev ? diffState(prev[key], next[key]) : ([next[key]] as [unknown]);
      if (d !== undefined) { out[key] = d; any = true; }
    }
    for (const key in prev) if (!(key in next)) { out[key] = []; any = true; }
    return any ? out : undefined;
  }
  if (typeof prev === "number" && typeof next === "number" && Number.isNaN(prev) && Number.isNaN(next)) return undefined;
  return [next];
}

/** `base` with `patch` applied. Untouched branches are shared with `base`; touched ones are new. */
export function applyPatch(base: unknown, patch: RtPatch): unknown {
  if (Array.isArray(patch)) return patch.length ? patch[0] : undefined;
  if (Array.isArray(base)) {
    const out = base.slice();
    const length = patch["#"];
    if (typeof length === "number") out.length = Math.max(0, length);
    for (const key in patch) {
      if (key === "#") continue;
      const i = Number(key);
      if (Number.isInteger(i) && i >= 0) out[i] = applyPatch(out[i], patch[key] as RtPatch);
    }
    return out;
  }
  const src = isObject(base) ? base : {};
  const out: Record<string, unknown> = { ...src };
  for (const key in patch) {
    const p = patch[key] as RtPatch;
    if (Array.isArray(p) && p.length === 0) delete out[key];
    else out[key] = applyPatch(src[key], p);
  }
  return out;
}

/** A deep copy of a plain JSON value (what a step may then change freely). */
export function cloneState<T>(value: T): T {
  if (Array.isArray(value)) return value.map(cloneState) as unknown as T;
  if (isObject(value)) {
    const out: Record<string, unknown> = {};
    for (const key in value) out[key] = cloneState(value[key]);
    return out as T;
  }
  return value;
}

// ── Frames ────────────────────────────────────────────────────────────────
// Server → browsers, as the body of event RT_EVENT. One letter each: a
// snapshot goes out up to 30 times a second to every player.

/** The game is on: sent when it starts and to whoever joins or asks again. */
export interface RtStartFrame {
  y: "start";
  file: string;
  version: string;
  seed: number;
  config: RealtimeConfig;
  players: RealtimePlayer[];
  options: unknown;
  /** The step this state is after. */
  k: number;
  /** The whole state. */
  f: unknown;
  /** What each player is holding down. */
  i: Record<string, unknown>;
}
/** A snapshot. */
export interface RtStateFrame {
  y: "s";
  k: number;
  /** The step the patch builds on (the previous snapshot's `k`). */
  b?: number;
  /** The whole state (now and then, and after a hiccup)… */
  f?: unknown;
  /** …or what changed since `b`. */
  p?: RtPatch;
  /** Inputs, whole or as a patch on the last ones sent. */
  i?: Record<string, unknown>;
  ip?: RtPatch;
  /** Events the rules emitted since the last snapshot: [name, data][] */
  e?: Array<[string, unknown]>;
  /** The players, when someone came or went. */
  pl?: RealtimePlayer[];
  /** Inputs that have just arrived for steps still to come: [seat, step, input][] */
  q?: RtHeard[];
}
/** An input the server has, and the step it will take effect in. */
export type RtHeard = [seat: string, step: number, input: unknown];
/** Between snapshots: inputs that have just arrived, so nobody guesses on old ones. */
export interface RtHeardFrame {
  y: "q";
  q: RtHeard[];
}
export interface RtEndFrame {
  y: "end";
  k: number;
  /** What `result()` returned, or null when the host stopped it. */
  result: unknown;
  /** Why it stopped without a result: "stopped" | "too-slow" | "error" | "empty" | "state-too-large". */
  reason?: string;
  message?: string;
  f?: unknown;
}
/** The answer to a ping, to one player. */
export interface RtPongFrame {
  y: "pong";
  /** The sender's clock, echoed. */
  c: number;
  /** The server's step right now, with a fraction. */
  k: number;
  /** How early this player's inputs arrived since the last pong, in steps
   *  (the smallest; negative = late). Absent when none arrived. */
  sl?: number;
}
/** To the host only: the game they asked for could not start. */
export interface RtFailFrame {
  y: "fail";
  /** "server-busy" | "no-such-file" | "compile-failed" | "too-large" | "error" */
  reason: string;
  message?: string;
}
export type RtFrame = RtStartFrame | RtStateFrame | RtHeardFrame | RtEndFrame | RtPongFrame | RtFailFrame;

/** Browser → server, as `{ t: "input", body: { rt: … } }`. */
export type RtClientMessage =
  /** Inputs for step `k`: the sender's own (`i`), and from the host, AI seats' (`o`, by seat id). */
  | { k: number; i?: unknown; o?: Record<string, unknown> }
  /** A ping carrying the sender's clock. */
  | { p: number }
  /** Send me the whole state again. */
  | { full: 1 };
