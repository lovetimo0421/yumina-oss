// The server's side of a realtime game: it owns the clock, takes each
// player's inputs for the step they were meant for, runs the rules one step at
// a time and says what changed. No timers and no sockets here: game-rt's live
// room drives it (live/realtime.ts), tests drive it by hand.
import {
  RT_MAX_INPUT_BYTES, RT_MAX_STATE_BYTES, diffState, normaliseRealtimeConfig, roundState, rtSeed,
  type RealtimeConfig, type RealtimePlayer, type RtEndFrame, type RtHeard, type RtHeardFrame, type RtPongFrame, type RtStartFrame, type RtStateFrame,
} from "./core.js";

/** The rules, wherever they run (QuickJS on game-rt, plain JS in tests): the
 *  state stays on that side and only crosses when a snapshot is asked for. */
export interface RtSim {
  info(): { config: unknown; fns: string[] };
  setup(args: { players: RealtimePlayer[]; options: unknown; seed: number; dt: number }, seed: number): { state: unknown };
  tick(
    args: { inputs?: Record<string, unknown>; snap: boolean; players?: RealtimePlayer[]; joined?: RealtimePlayer[]; left?: RealtimePlayer[] },
    seed: number,
  ): { k?: number; state?: unknown; bytes?: number; events?: Array<[string, unknown]>; result?: unknown; lost?: boolean };
  restore(args: { state: unknown; tick: number; players: RealtimePlayer[]; options: unknown; dt: number }): void;
}

/** The rules wrapper, as source: `(RT_WRAP_SOURCE)(moduleExports)` gives the
 *  functions RtSim calls. Text, not a function, because it must be evaluated
 *  inside the jail (and a bundler would rewrite a real function's body). */
export const RT_WRAP_SOURCE = `function (m) {
  "use strict";
  if (m && typeof m.step !== "function" && m.default && typeof m.default === "object") m = m.default;
  var state = null, players = [], options = null, tick = 0, events = [], dt = 1 / 30, inputs = {};
  function emit(name, data) { if (events.length < 64) events.push([String(name).slice(0, 40), data === undefined ? null : data]); }
  function ctx() { return { tick: tick, dt: dt, random: Math.random, players: players, options: options, emit: emit, predict: false }; }
  function taken(r) { if (r !== undefined && r !== null && typeof r === "object") state = r; }
  return {
    rtInfo: function () {
      var fns = [];
      for (var k in m) if (typeof m[k] === "function") fns.push(k);
      return { config: m.config === undefined ? null : m.config, fns: fns };
    },
    rtSetup: function (a) {
      players = a.players; options = a.options === undefined ? null : a.options; tick = 0; events = []; dt = a.dt; inputs = {};
      state = m.setup({ players: players, options: options, random: Math.random, seed: a.seed, dt: dt });
      if (state === null || typeof state !== "object") { state = null; throw new TypeError("setup() must return the game state (an object)"); }
      return { state: state };
    },
    rtTick: function (a) {
      if (state === null) return { lost: true };
      var i, c, r, out;
      if (a.players) players = a.players;
      if (a.left && typeof m.leave === "function") for (i = 0; i < a.left.length; i++) taken(m.leave(state, a.left[i], ctx()));
      if (a.joined && typeof m.join === "function") for (i = 0; i < a.joined.length; i++) taken(m.join(state, a.joined[i], ctx()));
      if (a.inputs) inputs = a.inputs;
      for (i = 0; i < players.length; i++) if (inputs[players[i].id] === undefined || inputs[players[i].id] === null) inputs[players[i].id] = {};
      tick = tick + 1;
      c = ctx();
      taken(m.step(state, inputs, c));
      out = { k: tick };
      if (events.length) { out.events = events; events = []; }
      if (typeof m.result === "function") { r = m.result(state, c); if (r !== undefined && r !== null) out.result = r; }
      if (a.snap || out.result !== undefined) out.state = state;
      return out;
    },
    rtRestore: function (a) {
      state = a.state; tick = a.tick; players = a.players; options = a.options; dt = a.dt; events = []; inputs = {};
      return { ok: true };
    },
    rtBot: function (a) {
      // check_rules only: what bot() would send for each AI seat now (the
      // host's browser calls it in a game). It gets a copy: it only looks.
      var out = {}, i, view;
      if (state === null || typeof m.bot !== "function") return { inputs: out };
      for (i = 0; i < a.ids.length; i++) {
        view = JSON.parse(JSON.stringify(state));
        out[a.ids[i]] = m.bot(view, a.ids[i], ctx());
      }
      return { inputs: out };
    }
  };
}`;

export interface RealtimeHostOptions {
  file: string;
  version: string;
  seed: number;
  players: RealtimePlayer[];
  options: unknown;
}

/** A whole snapshot goes out this often even when patches would do (seconds). */
const FULL_EVERY_SECONDS = 5;
/** Inputs a seat may have waiting for later steps. */
const MAX_QUEUED_INPUTS = 32;

interface Queued { k: number; i: unknown }

export class RealtimeHost {
  readonly config: RealtimeConfig;
  readonly file: string;
  readonly version: string;
  readonly seed: number;
  readonly options: unknown;
  players: RealtimePlayer[];
  /** The last step run. */
  tick = 0;
  ended: RtEndFrame | null = null;
  /** Bytes of the last whole state the rules handed over. */
  stateBytes = 0;
  /** Inputs that arrived after the step they were meant for (they took the next one). */
  late = 0;

  private held: Record<string, unknown> = {};
  private heldDirty = true;
  private queues = new Map<string, Queued[]>();
  /** The smallest margin each sender's inputs arrived with since their last pong (steps). */
  private slack = new Map<string, number>();
  private sentState: unknown = null;
  private sentTick = 0;
  private sentInputs: Record<string, unknown> = {};
  private sendsSinceFull = 0;
  private fullEvery: number;
  private events: Array<[string, unknown]> = [];
  /** Inputs queued since the last step, to tell the other players about. */
  private heard: RtHeard[] = [];
  private joined: RealtimePlayer[] = [];
  private left: RealtimePlayer[] = [];
  private playersDirty = false;
  private fnSet: Set<string>;
  private started = false;

  constructor(private sim: RtSim, opts: RealtimeHostOptions) {
    const info = sim.info();
    this.fnSet = new Set(info.fns);
    if (!this.fnSet.has("setup")) throw new Error("realtime-missing-setup");
    if (!this.fnSet.has("step")) throw new Error("realtime-missing-step");
    this.config = normaliseRealtimeConfig(info.config);
    this.file = opts.file;
    this.version = opts.version;
    this.seed = opts.seed | 0;
    this.options = opts.options ?? null;
    this.players = opts.players.slice();
    this.fullEvery = Math.max(1, Math.round((this.config.tickRate / this.config.sendEvery) * FULL_EVERY_SECONDS));
  }

  get tickMs(): number {
    return 1000 / this.config.tickRate;
  }

  get running(): boolean {
    return this.started && !this.ended;
  }

  /** Run setup. Throws what the rules threw. */
  start(): RtStartFrame {
    const out = this.sim.setup({ players: this.players, options: this.options, seed: this.seed, dt: 1 / this.config.tickRate }, rtSeed(this.seed, 0));
    this.sentState = roundState(out.state, this.config.precision);
    this.sentTick = 0;
    this.sentInputs = {};
    this.started = true;
    return this.startFrame();
  }

  /** Pick up a game saved with `saved()` (the server restarted): no setup,
   *  the rules get the state everyone last had. */
  resume(saved: { tick: number; state: unknown }): RtStartFrame {
    this.sentState = saved.state;
    this.sentTick = Math.max(0, Math.floor(saved.tick) || 0);
    this.sentInputs = {};
    this.tick = this.sentTick;
    this.sim.restore({ state: this.sentState, tick: this.sentTick, players: this.players, options: this.options, dt: 1 / this.config.tickRate });
    this.heldDirty = true;
    this.started = true;
    return this.startFrame();
  }

  /** What `resume` needs to carry the game on elsewhere: the last state every player has. */
  saved(): { tick: number; state: unknown; players: RealtimePlayer[]; options: unknown; seed: number } {
    return { tick: this.sentTick, state: this.sentState, players: this.players, options: this.options, seed: this.seed };
  }

  /** The game as every client has it now: for someone who joins, or asks again. */
  startFrame(): RtStartFrame {
    return {
      y: "start", file: this.file, version: this.version, seed: this.seed, config: this.config,
      players: this.players, options: this.options, k: this.sentTick, f: this.sentState, i: this.sentInputs,
    };
  }

  hasPlayer(id: string): boolean {
    return this.players.some((p) => p.id === id);
  }

  isBot(id: string): boolean {
    return this.players.some((p) => p.id === id && p.bot === true);
  }

  /** Someone came in while the game is on: the rules' `join` hears it at the next step. */
  addPlayer(player: RealtimePlayer): void {
    if (this.hasPlayer(player.id)) return;
    this.players = [...this.players, player];
    this.left = this.left.filter((p) => p.id !== player.id);
    this.joined.push(player);
    this.playersDirty = true;
  }

  removePlayer(id: string): void {
    const gone = this.players.find((p) => p.id === id);
    if (!gone) return;
    this.players = this.players.filter((p) => p.id !== id);
    this.joined = this.joined.filter((p) => p.id !== id);
    this.left.push(gone);
    this.queues.delete(id);
    if (id in this.held) { delete this.held[id]; this.heldDirty = true; }
    this.playersDirty = true;
  }

  /** Their keys are let go (a dropped connection that may come back). */
  releaseInput(id: string): void {
    this.queues.delete(id);
    if (id in this.held) { delete this.held[id]; this.heldDirty = true; }
  }

  /** An input from `sender` for `seat` (their own, or an AI seat the room let
   *  them drive), meant for step `k`. Late ones take the next step; two for
   *  one step take one step each, so a quick tap is never lost. */
  input(sender: string, seat: string, k: unknown, value: unknown): void {
    if (!this.running || !this.hasPlayer(seat)) return;
    if (typeof k !== "number" || !Number.isFinite(k)) return;
    let size = 0;
    try { size = JSON.stringify(value)?.length ?? 0; } catch { return; }
    if (!size || size > RT_MAX_INPUT_BYTES) return;
    const next = this.tick + 1;
    const want = Math.min(Math.floor(k), next + this.config.tickRate * 2);
    const slack = want - next;
    if (slack < 0) this.late++;
    const worst = this.slack.get(sender);
    if (worst === undefined || slack < worst) this.slack.set(sender, slack);
    let queue = this.queues.get(seat);
    if (!queue) this.queues.set(seat, (queue = []));
    const last = queue.length ? queue[queue.length - 1]!.k : 0;
    const at = Math.max(want, next, last + 1);
    if (queue.length >= MAX_QUEUED_INPUTS) {
      queue[queue.length - 1] = { k: queue[queue.length - 1]!.k, i: value };
      return;
    }
    queue.push({ k: at, i: value });
    if (this.heard.length < 256) this.heard.push([seat, at, value]);
  }

  /** `fraction`: how far into the next step the server's clock is (0–1). */
  pong(sender: string, clientClock: number, fraction: number): RtPongFrame {
    const sl = this.slack.get(sender);
    this.slack.delete(sender);
    return { y: "pong", c: clientClock, k: this.tick + Math.min(1, Math.max(0, fraction)), ...(sl !== undefined ? { sl } : {}) };
  }

  /** Run one step. Returns the snapshot to send, when this step sends one,
   *  and the end frame when the game just ended. */
  advance(): { frame?: RtStateFrame | RtHeardFrame; end?: RtEndFrame } {
    if (!this.running) return {};
    const k = this.tick + 1;
    // Inputs that take effect after this step: the other players hear of them
    // now, a little before the state that shows them.
    const heard = this.heard.filter((h) => h[1] > k);
    this.heard = [];
    const early: { frame?: RtHeardFrame } = heard.length ? { frame: { y: "q", q: heard } } : {};
    for (const [seat, queue] of this.queues) {
      while (queue.length && queue[0]!.k <= k) {
        this.held[seat] = queue.shift()!.i;
        this.heldDirty = true;
      }
      if (!queue.length) this.queues.delete(seat);
    }
    const membership = this.playersDirty;
    const snap = membership || k % this.config.sendEvery === 0;
    const out = this.sim.tick({
      snap,
      ...(this.heldDirty ? { inputs: this.held } : {}),
      ...(membership ? { players: this.players } : {}),
      ...(this.joined.length ? { joined: this.joined } : {}),
      ...(this.left.length ? { left: this.left } : {}),
    }, rtSeed(this.seed, k));
    if (out.lost) {
      // The jail was rebuilt (it ran out of time or memory): pick the game up
      // from the last state everyone has.
      this.sim.restore({ state: this.sentState, tick: this.sentTick, players: this.players, options: this.options, dt: 1 / this.config.tickRate });
      this.tick = this.sentTick;
      this.heldDirty = true;
      return early;
    }
    this.heldDirty = false;
    this.joined = [];
    this.left = [];
    this.playersDirty = false;
    this.tick = k;
    if (out.events?.length) for (const e of out.events) if (this.events.length < 256) this.events.push(e);
    if (out.state === undefined) return early;
    this.stateBytes = out.bytes ?? 0;
    const state = roundState(out.state, this.config.precision);
    if (this.stateBytes > RT_MAX_STATE_BYTES) return { end: this.finish(null, "state-too-large", state) };
    const frame: RtStateFrame = { y: "s", k };
    const full = ++this.sendsSinceFull >= this.fullEvery;
    if (full) {
      this.sendsSinceFull = 0;
      frame.f = state;
      frame.i = { ...this.held };
    } else {
      frame.b = this.sentTick;
      const p = diffState(this.sentState, state);
      if (p !== undefined) frame.p = p;
      const ip = diffState(this.sentInputs, this.held);
      if (ip !== undefined) frame.ip = ip;
    }
    if (this.events.length) { frame.e = this.events; this.events = []; }
    if (heard.length) frame.q = heard;
    if (membership) frame.pl = this.players;
    this.sentState = state;
    this.sentTick = k;
    this.sentInputs = { ...this.held };
    if (out.result !== undefined) return { frame, end: this.finish(out.result, undefined, state) };
    return { frame };
  }

  /** The host stopped it, or the room had to. */
  stop(reason: string, message?: string): RtEndFrame {
    return this.ended ?? this.finish(null, reason, this.sentState, message);
  }

  private finish(result: unknown, reason: string | undefined, state: unknown, message?: string): RtEndFrame {
    this.ended = { y: "end", k: this.tick, result: result ?? null, ...(reason ? { reason } : {}), ...(message ? { message: message.slice(0, 300) } : {}), f: state };
    return this.ended;
  }
}
