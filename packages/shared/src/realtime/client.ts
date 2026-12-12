// A player's side of a realtime game. The server is the truth, but it is a
// ping away: this runs the card's own `step` ahead of the last state the
// server confirmed, with this player's inputs applied at once and everyone
// else assumed to keep doing what they were doing. When the server's next
// state arrives the steps are run again from it, and what moved on screen
// because of that is eased instead of jumped.
//
// No sockets and no timers: the card's sandbox feeds it frames and a clock.
import {
  RT_MAX_INPUT_BYTES, applyPatch, cloneState, rtRandom, rtSeed,
  type RealtimeConfig, type RealtimePlayer, type RtClientMessage, type RtFrame, type RtHeard,
} from "./core.js";

export interface RealtimeStepContext {
  tick: number;
  /** Seconds one step covers (1 / tickRate). */
  dt: number;
  /** The step's own random numbers: the same on the server and in every browser. */
  random: () => number;
  players: RealtimePlayer[];
  options: unknown;
  /** Tell every player something happened (a hit, a goal). Only the server's are sent. */
  emit: (name: string, data?: unknown) => void;
  /** True in a browser guessing ahead of the server. */
  predict: boolean;
}

export interface RealtimeGame {
  config?: unknown;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  step: (state: any, inputs: Record<string, any>, ctx: RealtimeStepContext) => unknown;
  /** An AI seat's input now (what step() reads for that seat), from the game
   *  as it stands. The host's browser calls it for every AI seat, many times a
   *  second; it only looks at the state. Without it the room has no AI seats. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  bot?: (state: any, id: string, ctx: RealtimeStepContext) => unknown;
}

export interface RealtimeClientOptions {
  /** This player's id in the room ("p1"). */
  me: string;
  send: (message: RtClientMessage) => void;
  /** A millisecond clock that never goes back (performance.now). */
  now?: () => number;
}

export interface RealtimeStartInfo {
  players: RealtimePlayer[];
  options: unknown;
  config: RealtimeConfig;
  file: string;
}
export interface RealtimeEndInfo {
  result: unknown;
  reason?: string;
  message?: string;
}
type Handlers = {
  start: (info: RealtimeStartInfo) => void;
  end: (info: RealtimeEndInfo) => void;
  event: (name: string, data: unknown) => void;
  players: (players: RealtimePlayer[]) => void;
  error: (message: string) => void;
};

/** How fast an on-screen correction fades (ms)… */
const EASE_MS = 80;
/** …but never faster than the thing itself moves, times this: catching up, not darting. */
const CATCH_UP = 1;
/** With nothing moving to measure against, a correction still fades (ms). */
const SLOW_EASE_MS = 400;
/** How long the fastest recent movement of a field is remembered (ms). */
const SPEED_MEMORY_MS = 6000;
/** Never guess further than this past the server's last state (seconds). */
const MAX_LEAD_SECONDS = 0.5;
const SEP = "\u0001";

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const hasId = (v: unknown): v is { id: string | number } => isObject(v) && (typeof v.id === "string" || typeof v.id === "number");
const TAU = Math.PI * 2;
const turn = (d: number) => d - TAU * Math.round(d / TAU);

interface Entry { k: number; i: unknown; json: string }
interface Offset { off: number; speed: string; angle: boolean }
interface Sample { rtt: number; k: number; at: number }

export class RealtimeClient {
  readonly me: string;
  players: RealtimePlayer[] = [];
  running = false;
  ended: RealtimeEndInfo | null = null;

  private send: (message: RtClientMessage) => void;
  private now: () => number;
  private cfg: RealtimeConfig | null = null;
  private seed = 0;
  private options: unknown = null;
  private file = "";
  private conf: { tick: number; state: unknown; inputs: Record<string, unknown> } | null = null;
  private confVersion = 0;
  private broken: string | null = null;
  private listeners: { [K in keyof Handlers]: Set<Handlers[K]> } = { start: new Set(), end: new Set(), event: new Set(), players: new Set(), error: new Set() };

  // The clock: which step the server is on, and how far ahead of it to run.
  private samples: Sample[] = [];
  private syncK = 0;
  private syncAt = 0;
  private rtt = 120;
  private asym = 0;
  private margin = 2;
  private simTime = 0;
  private lastFrameAt = 0;
  private lastPingAt = -1e9;
  private pongs = 0;
  private lastFullAskAt = -1e9;

  // Inputs: what the card last asked for, and what was sent for which step.
  private wanted = new Map<string, { json: string; value: unknown }>();
  private sticky = new Map<string, Set<string>>();
  private history = new Map<string, Entry[]>();
  private lastSampled = 0;
  /** Other seats' inputs the server has for steps it hasn't confirmed yet. */
  private remote = new Map<string, Array<{ k: number; i: unknown }>>();

  // The guess: the state at step `tick` (cur) and the step before it (prev).
  // `own`: cur is this client's copy (a step may change it), not the server's state itself.
  private pred: { base: number; tick: number; prev: unknown; cur: unknown; own: boolean } | null = null;
  private resimCost = 0;
  private lastResimAt = -1e9;

  // Easing.
  private kinds = new Map<string, 1 | 2>();
  private offsets = new Map<string, Offset>();
  /** The most each smooth field moved in one step lately, per top-level part of the state. */
  private fastest = new Map<string, number>();
  private lastEaseAt = 0;

  constructor(private game: RealtimeGame, opts: RealtimeClientOptions) {
    this.me = opts.me;
    this.send = opts.send;
    const perf = (globalThis as { performance?: { now(): number } }).performance;
    this.now = opts.now ?? (perf ? () => perf.now() : () => Date.now());
  }

  on<K extends keyof Handlers>(type: K, cb: Handlers[K]): () => void {
    const set = this.listeners[type] as Set<Handlers[K]> | undefined;
    if (!set) return () => {};
    set.add(cb);
    return () => { set.delete(cb); };
  }

  private fire<K extends keyof Handlers>(type: K, ...args: Parameters<Handlers[K]>): void {
    for (const cb of [...this.listeners[type]]) {
      try { (cb as (...a: unknown[]) => void)(...args); } catch { /* a card's handler must not stop the game */ }
    }
  }

  private get tickMs(): number {
    return 1000 / (this.cfg?.tickRate ?? 30);
  }

  /** The server's last confirmed step. */
  get tick(): number {
    return this.conf?.tick ?? 0;
  }

  /** Round trip to the server, in ms. */
  get ping(): number {
    return Math.round(this.rtt);
  }

  /** How many steps ahead of the server this browser is running. */
  get lead(): number {
    return this.conf && this.pred ? Math.max(0, this.pred.tick - this.conf.tick) : 0;
  }

  get config(): RealtimeConfig | null {
    return this.cfg;
  }

  // ── Frames from the server ──────────────────────────────────────────────

  receive(frame: RtFrame): void {
    if (!frame || typeof frame !== "object") return;
    const now = this.now();
    switch (frame.y) {
      case "start": {
        const fresh = !this.running || this.seed !== frame.seed || this.file !== frame.file;
        this.cfg = frame.config;
        this.seed = frame.seed;
        this.options = frame.options;
        this.file = frame.file;
        this.players = frame.players;
        this.kinds.clear();
        for (const name of frame.config.smooth) this.kinds.set(name, 1);
        for (const name of frame.config.angles) this.kinds.set(name, 2);
        if (fresh) {
          for (const seat of [...this.wanted.keys()]) if (seat !== this.me) this.wanted.delete(seat);
          this.history.clear();
          this.remote.clear();
          this.sticky.clear();
          this.offsets.clear();
          this.fastest.clear();
          this.samples = [];
          this.pongs = 0;
          this.asym = 0;
          this.margin = Math.max(1.5, (30 / 1000) * frame.config.tickRate);
          this.syncK = frame.k;
          this.syncAt = now;
          this.lastFrameAt = 0;
          this.lastSampled = 0;
          this.lastPingAt = -1e9;
          this.broken = null;
        }
        this.pred = null;
        this.running = true;
        this.ended = null;
        this.confirm(frame.k, frame.f, frame.i ?? {}, now);
        if (fresh) this.fire("start", { players: frame.players, options: frame.options, config: frame.config, file: frame.file });
        this.poll();
        return;
      }
      case "s": {
        if (!this.running) return;
        if (!this.cfg || !this.conf) { this.askFull(now); return; }
        let state: unknown;
        if (frame.f !== undefined) state = frame.f;
        else if (frame.b !== this.conf.tick) { this.askFull(now); return; }
        else state = frame.p !== undefined ? applyPatch(this.conf.state, frame.p) : this.conf.state;
        let inputs = this.conf.inputs;
        if (frame.i !== undefined) inputs = frame.i;
        else if (frame.ip !== undefined) inputs = (applyPatch(inputs, frame.ip) ?? {}) as Record<string, unknown>;
        if (frame.pl) {
          this.players = frame.pl;
          this.fire("players", frame.pl);
        }
        if (frame.q) this.hear(frame.q);
        this.confirm(frame.k, state, inputs, now);
        if (frame.e) for (const e of frame.e) this.fire("event", e[0], e[1]);
        return;
      }
      case "q": {
        if (this.running && this.conf && Array.isArray(frame.q)) this.hear(frame.q);
        return;
      }
      case "end": {
        if (!this.running) return;
        this.running = false;
        if (frame.f !== undefined && this.conf) this.conf = { tick: frame.k, state: frame.f, inputs: this.conf.inputs };
        this.pred = null;
        this.offsets.clear();
        this.ended = { result: frame.result ?? null, ...(frame.reason ? { reason: frame.reason } : {}), ...(frame.message ? { message: frame.message } : {}) };
        this.fire("end", this.ended);
        return;
      }
      case "pong": {
        if (!this.running || typeof frame.c !== "number" || typeof frame.k !== "number") return;
        const rtt = Math.max(0, now - frame.c);
        if (rtt > 5000) return;
        this.pongs++;
        this.samples.push({ rtt, k: frame.k + rtt / 2 / this.tickMs, at: now });
        if (this.samples.length > 9) this.samples.shift();
        let best = this.samples[0]!;
        for (const s of this.samples) if (s.rtt < best.rtt) best = s;
        this.syncK = best.k;
        this.syncAt = best.at;
        const sorted = this.samples.map((s) => s.rtt).sort((a, b) => a - b);
        this.rtt = sorted[sorted.length >> 1]!;
        this.asym *= 0.9;
        if (typeof frame.sl === "number") {
          // Inputs should reach the server a step or two before their step runs.
          const high = Math.max(2, 40 / this.tickMs) + 1;
          if (frame.sl < 1) this.margin = Math.min(this.cfg!.tickRate / 4, this.margin + (1 - frame.sl) * 0.75 + 0.25);
          else if (frame.sl > high) this.margin = Math.max(0.5, this.margin - Math.min(0.5, (frame.sl - high) * 0.25));
        }
        return;
      }
    }
  }

  private confirm(tick: number, state: unknown, inputs: Record<string, unknown>, now: number): void {
    this.conf = { tick, state, inputs };
    this.confVersion++;
    // The server has finished this step: its clock is at least here.
    const est = this.serverTick(now);
    if (est < tick) this.asym += tick - est;
    for (const list of this.history.values()) while (list.length > 1 && list[1]!.k <= tick) list.shift();
    for (const [seat, list] of this.remote) {
      while (list.length && list[0]!.k <= tick) list.shift();
      if (!list.length) this.remote.delete(seat);
    }
  }

  private hear(heard: RtHeard[]): void {
    for (const h of heard) {
      if (!Array.isArray(h) || typeof h[0] !== "string" || typeof h[1] !== "number") continue;
      const seat = h[0];
      // Seats this browser drives are guessed from what it sent.
      if (seat === this.me || this.wanted.has(seat) || h[1] <= this.conf!.tick) continue;
      let list = this.remote.get(seat);
      if (!list) this.remote.set(seat, (list = []));
      if (list.length < 64) list.push({ k: h[1], i: h[2] });
    }
    this.confVersion++;
  }

  private askFull(now: number): void {
    if (now - this.lastFullAskAt < 1000) return;
    this.lastFullAskAt = now;
    this.send({ full: 1 });
  }

  // ── The clock ───────────────────────────────────────────────────────────

  private serverTick(now: number): number {
    return this.syncK + this.asym + (now - this.syncAt) / this.tickMs;
  }

  /** The step the server will be on when something sent now gets there, plus the margin. */
  private targetTick(now: number): number {
    return this.serverTick(now) + this.rtt / 2 / this.tickMs + this.margin;
  }

  /** Move this browser's game clock to now; returns the step to show and how far into it. */
  private advance(now: number): { n: number; alpha: number } {
    const cfg = this.cfg!, conf = this.conf!;
    const ideal = this.targetTick(now);
    if (this.lastFrameAt === 0) this.simTime = ideal;
    else {
      const dt = Math.max(0, now - this.lastFrameAt) / this.tickMs;
      const next = this.simTime + dt;
      const err = ideal - next;
      // Far off (the tab slept): jump. Otherwise run up to 10% fast or slow until it fits.
      if (Math.abs(err) > cfg.tickRate * 0.25) this.simTime = ideal;
      else this.simTime = next + Math.max(-0.1 * dt, Math.min(0.1 * dt, err * 0.1));
    }
    this.lastFrameAt = now;
    let n = Math.floor(this.simTime);
    let alpha = this.simTime - n;
    const cap = conf.tick + Math.ceil(cfg.tickRate * MAX_LEAD_SECONDS);
    if (n > cap) { n = cap; alpha = 1; }
    if (n < conf.tick) { n = conf.tick; alpha = 1; }
    if (n > this.lastSampled) this.sample(n);
    return { n, alpha };
  }

  /** Call a few times a second (and `state()` does it): pings, and inputs when nothing is drawing. */
  poll(): void {
    if (!this.running || !this.cfg || !this.conf) return;
    const now = this.now();
    if (now - this.lastPingAt >= (this.pongs < 6 ? 250 : 2000)) {
      this.lastPingAt = now;
      this.send({ p: now });
    }
    if (now - this.lastFrameAt > 100) this.advance(now);
  }

  // ── Inputs ──────────────────────────────────────────────────────────────

  /** What this player is doing now (keys held, where they aim): any small JSON
   *  object. Call it on every change or every frame; only changes are sent,
   *  one per step. A key that went down and up between two steps still counts
   *  as down for one step. `seat`: an AI seat, from the host. */
  input(value: unknown, seat: string = this.me): void {
    let json: string;
    try { json = JSON.stringify(value ?? null); } catch { return; }
    if (json === undefined || json.length > RT_MAX_INPUT_BYTES) return;
    const prev = this.wanted.get(seat);
    if (prev && prev.json === json) return;
    const clean = JSON.parse(json) as unknown;
    if (isObject(clean)) {
      const before = isObject(prev?.value) ? prev!.value as Record<string, unknown> : {};
      for (const key in clean) {
        if (clean[key] === true && before[key] !== true) {
          let set = this.sticky.get(seat);
          if (!set) this.sticky.set(seat, (set = new Set()));
          set.add(key);
        }
      }
    }
    this.wanted.set(seat, { json, value: clean });
  }

  /** Step `n` is about to be run here for the first time: fix what each seat does in it. */
  private sample(n: number): void {
    this.lastSampled = n;
    let mine: unknown;
    let others: Record<string, unknown> | null = null;
    for (const [seat, want] of this.wanted) {
      let value = want.value;
      let json = want.json;
      const held = this.sticky.get(seat);
      if (held?.size) {
        if (isObject(value)) {
          let patched: Record<string, unknown> | null = null;
          for (const key of held) if (value[key] !== true) (patched ??= { ...value })[key] = true;
          if (patched) { value = patched; json = JSON.stringify(patched); }
        }
        held.clear();
      }
      let list = this.history.get(seat);
      const last = list?.[list.length - 1];
      if (last ? last.json === json : JSON.stringify(this.conf!.inputs[seat] ?? null) === json) continue;
      if (!list) this.history.set(seat, (list = []));
      list.push({ k: n, i: value, json });
      if (seat === this.me) mine = value;
      else (others ??= {})[seat] = value;
    }
    // One message a step at most, however many seats this browser drives.
    if (mine !== undefined || others) this.send({ k: n, ...(mine !== undefined ? { i: mine } : {}), ...(others ? { o: others } : {}) });
  }

  private inputsAt(tick: number): Record<string, unknown> {
    const out: Record<string, unknown> = { ...this.conf!.inputs };
    for (const [seat, list] of this.remote) {
      for (let j = list.length - 1; j >= 0; j--) if (list[j]!.k <= tick) { out[seat] = list[j]!.i; break; }
    }
    for (const [seat, list] of this.history) {
      let pick: Entry | undefined;
      for (let j = list.length - 1; j >= 0; j--) if (list[j]!.k <= tick) { pick = list[j]; break; }
      if (pick) out[seat] = pick.i;
    }
    // As on the server: every player has an input, empty until they press something.
    for (const p of this.players) if (out[p.id] === undefined || out[p.id] === null) out[p.id] = {};
    return out;
  }

  // ── Guessing ahead ──────────────────────────────────────────────────────

  private stepOnce(state: unknown, tick: number): unknown {
    const random = rtRandom(rtSeed(this.seed, tick));
    const real = Math.random;
    Math.random = random;
    try {
      const out = this.game.step(state, this.inputsAt(tick), {
        tick, dt: 1 / this.cfg!.tickRate, random, players: this.players, options: this.options, emit: () => {}, predict: true,
      });
      return out !== undefined && out !== null && typeof out === "object" ? out : state;
    } finally {
      Math.random = real;
    }
  }

  private resim(n: number): void {
    const conf = this.conf!;
    let cur = conf.state;
    let prev = conf.state;
    if (n > conf.tick) {
      cur = cloneState(conf.state);
      for (let t = conf.tick + 1; t <= n; t++) {
        if (t === n) prev = cloneState(cur);
        cur = this.stepOnce(cur, t);
      }
    }
    this.pred = { base: this.confVersion, tick: Math.max(n, conf.tick), prev, cur, own: n > conf.tick };
  }

  /** Carry the current guess forward to step `n`; false when it must be redone. */
  private carry(n: number): boolean {
    const pred = this.pred;
    if (!pred || pred.tick > n) return false;
    if (pred.tick === n) return true;
    if (!pred.own) { pred.cur = cloneState(pred.cur); pred.own = true; }
    for (let t = pred.tick + 1; t <= n; t++) {
      if (t === n) pred.prev = cloneState(pred.cur);
      pred.cur = this.stepOnce(pred.cur, t);
    }
    pred.tick = n;
    return true;
  }

  /** The server's last state: the truth, a ping old. For scores and who is out; don't change it. */
  confirmed(): unknown {
    return this.conf?.state ?? null;
  }

  /** The game as it is right now, to draw: a fresh object each call. Null before a game starts. */
  state(): unknown {
    const conf = this.conf, cfg = this.cfg;
    if (!conf || !cfg) return null;
    if (!this.running || this.broken) return conf.state;
    const now = this.now();
    this.poll();
    const { n, alpha } = this.advance(now);
    try {
      let before: Map<string, number> | null = null;
      let redo = !this.pred || this.pred.base !== this.confVersion || this.pred.tick > n;
      // A heavy game: don't spend more than about a third of the time re-running steps.
      if (redo && this.pred && this.pred.tick <= n && now - this.lastResimAt < this.resimCost * 3) redo = false;
      if (redo && this.pred && this.kinds.size && this.carry(n)) {
        before = new Map();
        this.walk(this.pred.prev, this.pred.cur, "", "", alpha, before, false);
      }
      if (redo) {
        const t0 = this.now();
        this.resim(n);
        this.resimCost = this.now() - t0;
        this.lastResimAt = now;
      } else if (!this.carry(n)) {
        this.resim(n);
      }
      const pred = this.pred!;
      const dt = this.lastEaseAt ? Math.max(0, now - this.lastEaseAt) : 0;
      this.lastEaseAt = now;
      if (this.kinds.size) {
        if (dt > 0) {
          const fade = 1 - Math.exp(-dt / EASE_MS), slow = 1 - Math.exp(-dt / SLOW_EASE_MS), steps = dt / this.tickMs;
          for (const [key, o] of this.offsets) {
            const size = Math.abs(o.off);
            const most = Math.max((this.fastest.get(o.speed) ?? 0) * steps * CATCH_UP, size * slow);
            const next = size - Math.min(size * fade, most);
            if (next < 1e-4) this.offsets.delete(key);
            else o.off = Math.sign(o.off) * next;
          }
          const forget = Math.exp(-dt / SPEED_MEMORY_MS);
          for (const [field, v] of this.fastest) this.fastest.set(field, v * forget);
        }
        if (before) {
          const after = new Map<string, number>();
          this.walk(pred.prev, pred.cur, "", "", alpha, after, false);
          const steps = Math.max(1, pred.tick - conf.tick) + 2;
          for (const [key, was] of before) {
            const is = after.get(key);
            if (is === undefined) continue;
            const field = key.slice(key.lastIndexOf(SEP) + 1);
            const angle = this.kinds.get(field) === 2;
            const moved = angle ? turn(was - is) : was - is;
            const had = this.offsets.get(key);
            if (!had && Math.abs(moved) < 1e-6) continue;
            const speed = had?.speed ?? key.slice(1, key.indexOf("/", 1) < 0 ? key.lastIndexOf(SEP) : key.indexOf("/", 1)) + SEP + field;
            const off = (had?.off ?? 0) + moved;
            // Further than it could have moved in that time: it was put there (a respawn), so jump.
            const limit = !angle && cfg.snap !== null ? cfg.snap : 4 * (this.fastest.get(speed) ?? 0) * steps;
            if (Math.abs(off) > limit) this.offsets.delete(key);
            else if (had) had.off = off;
            else this.offsets.set(key, { off, speed, angle });
          }
          for (const key of this.offsets.keys()) if (!after.has(key)) this.offsets.delete(key);
        }
      }
      return this.walk(pred.prev, pred.cur, "", "", alpha, null, true);
    } catch (error) {
      this.broken = error instanceof Error ? error.message : String(error);
      this.pred = null;
      this.fire("error", this.broken);
      return conf.state;
    }
  }

  /** One pass over the guess: blend the smooth fields between the last two
   *  steps. `values` collects them by path (to measure a correction); `build`
   *  returns the tree to draw, corrections still fading added in. */
  private walk(prev: unknown, cur: unknown, path: string, group: string, alpha: number, values: Map<string, number> | null, build: boolean): unknown {
    if (Array.isArray(cur)) {
      const before = Array.isArray(prev) ? prev : null;
      let byId: Map<string | number, unknown> | null = null;
      const out: unknown[] | null = build ? new Array(cur.length) : null;
      for (let i = 0; i < cur.length; i++) {
        const c = cur[i];
        if (c === null || typeof c !== "object") { if (out) out[i] = c; continue; }
        let key: string;
        let p: unknown;
        if (hasId(c)) {
          key = `${path}/#${c.id}`;
          if (before) {
            if (!byId) {
              byId = new Map();
              for (const e of before) if (hasId(e)) byId.set(e.id, e);
            }
            p = byId.get(c.id);
          }
        } else {
          key = `${path}/${i}`;
          p = before ? before[i] : undefined;
        }
        const v = this.walk(p, c, key, group, alpha, values, build);
        if (out) out[i] = v;
      }
      return out;
    }
    if (isObject(cur)) {
      const before = isObject(prev) ? prev : null;
      const out: Record<string, unknown> | null = build ? {} : null;
      for (const k in cur) {
        const c = cur[k];
        if (typeof c === "number") {
          const kind = this.kinds.get(k);
          if (!kind) { if (out) out[k] = c; continue; }
          const b = before && typeof before[k] === "number" ? (before[k] as number) : c;
          const d = kind === 2 ? turn(c - b) : c - b;
          const raw = b + d * alpha;
          const moved = Math.abs(d);
          const speed = group + SEP + k;
          if (moved > (this.fastest.get(speed) ?? 0)) this.fastest.set(speed, moved);
          const key = path + SEP + k;
          if (values) values.set(key, raw);
          if (out) out[k] = raw + (this.offsets.get(key)?.off ?? 0);
        } else if (c !== null && typeof c === "object") {
          const v = this.walk(before ? before[k] : undefined, c, `${path}/${k}`, path ? group : k, alpha, values, build);
          if (out) out[k] = v;
        } else if (out) out[k] = c;
      }
      return out;
    }
    return cur;
  }
}
