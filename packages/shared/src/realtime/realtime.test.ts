import { test } from "node:test";
import assert from "node:assert/strict";
import { applyPatch, diffState, normaliseRealtimeConfig, roundState, rtRandom, rtSeed, type RtClientMessage, type RtFrame } from "./core.js";
import { RealtimeHost } from "./host.js";
import { RealtimeClient, type RealtimeGame } from "./client.js";
import { directSim } from "./direct.js";

// ── A small game: dots that run left and right, and count taps ─────────────
const SPEED = 120;
const dots = {
  config: { tickRate: 60, smooth: ["x"] },
  setup({ players }: { players: Array<{ id: string }> }) {
    const p: Record<string, { x: number; taps: number; was: boolean }> = {};
    players.forEach((pl, i) => { p[pl.id] = { x: i * 100, taps: 0, was: false }; });
    return { p, t: 0 };
  },
  step(s: { p: Record<string, { x: number; taps: number; was: boolean }>; t: number }, inputs: Record<string, { l?: boolean; r?: boolean; tap?: boolean } | undefined>, ctx: { dt: number }) {
    s.t++;
    for (const id in s.p) {
      const me = s.p[id]!, inp = inputs[id] ?? {};
      me.x += ((inp.r ? 1 : 0) - (inp.l ? 1 : 0)) * SPEED * ctx.dt;
      if (inp.tap && !me.was) me.taps++;
      me.was = !!inp.tap;
    }
  },
  join(s: { p: Record<string, unknown> }, player: { id: string }) { s.p[player.id] = { x: -50, taps: 0, was: false }; },
  leave(s: { p: Record<string, unknown> }, player: { id: string }) { delete s.p[player.id]; },
};

// ── A pretend network: one clock, ordered delivery, latency and jitter ─────
class World {
  t = 0;
  private queue: Array<{ at: number; n: number; fn: () => void }> = [];
  private n = 0;
  private rand = rtRandom(7);
  host!: RealtimeHost;
  clients = new Map<string, { client: RealtimeClient; oneWay: number; jitter: number; up: number; down: number; view: unknown }>();
  private lastTickAt = 0;
  frames = 0;

  constructor(game: unknown, ids: string[], private opts: { oneWay: number; jitter: number }) {
    this.host = new RealtimeHost(directSim(game), { file: "game.ts", version: "v", seed: 42, players: ids.map((id) => ({ id, name: id })), options: null });
    for (const id of ids) this.addClient(game as RealtimeGame, id);
    const start = this.host.start();
    for (const id of ids) this.toClient(id, start);
  }

  addClient(game: RealtimeGame, id: string, oneWay = this.opts.oneWay) {
    const entry = { client: null as unknown as RealtimeClient, oneWay, jitter: this.opts.jitter, up: 0, down: 0, view: null as unknown };
    entry.client = new RealtimeClient(game, { me: id, now: () => this.t, send: (m) => this.toServer(id, m) });
    this.clients.set(id, entry);
    return entry.client;
  }

  private at(time: number, fn: () => void) {
    this.queue.push({ at: time, n: this.n++, fn });
  }

  toClient(id: string, frame: RtFrame) {
    const c = this.clients.get(id);
    if (!c) return;
    const copy = JSON.parse(JSON.stringify(frame)) as RtFrame;
    c.down = Math.max(c.down, this.t + c.oneWay + this.rand() * c.jitter);
    this.at(c.down, () => c.client.receive(copy));
  }

  private toServer(id: string, message: RtClientMessage) {
    const c = this.clients.get(id)!;
    const copy = JSON.parse(JSON.stringify(message)) as RtClientMessage;
    c.up = Math.max(c.up, this.t + c.oneWay + this.rand() * c.jitter);
    this.at(c.up, () => {
      if ("p" in copy) this.toClient(id, this.host.pong(id, copy.p, (this.t - this.lastTickAt) / this.host.tickMs));
      else if ("full" in copy) this.toClient(id, this.host.startFrame());
      else {
        if (copy.i !== undefined) this.host.input(id, id, copy.k, copy.i);
        for (const seat in copy.o ?? {}) this.host.input(id, seat, copy.k, copy.o![seat]);
      }
    });
  }

  /** Run `ms` of game time: the server steps on its clock, browsers draw 60 times a second. */
  run(ms: number, each?: () => void) {
    const end = this.t + ms;
    let nextFrame = Math.ceil(this.t / (1000 / 60)) * (1000 / 60);
    while (this.t < end) {
      this.t += 1;
      const due = this.queue.filter((q) => q.at <= this.t).sort((a, b) => a.at - b.at || a.n - b.n);
      this.queue = this.queue.filter((q) => q.at > this.t);
      for (const q of due) q.fn();
      while (this.t - this.lastTickAt >= this.host.tickMs) {
        this.lastTickAt += this.host.tickMs;
        const out = this.host.advance();
        if (out.frame) for (const id of this.clients.keys()) this.toClient(id, out.frame);
        if (out.frame && "k" in out.frame) this.frames++;
        if (out.end) for (const id of this.clients.keys()) this.toClient(id, out.end);
      }
      if (this.t >= nextFrame) {
        nextFrame += 1000 / 60;
        for (const c of this.clients.values()) c.view = c.client.state();
        each?.();
      }
    }
  }

  x(viewer: string, of: string): number {
    return (this.clients.get(viewer)!.view as { p: Record<string, { x: number }> }).p[of]!.x;
  }
}

test("patches turn one state into the next", () => {
  const rand = rtRandom(1);
  const make = () => ({
    a: Math.floor(rand() * 5),
    list: Array.from({ length: Math.floor(rand() * 6) }, (_, i) => ({ id: i, v: rand() > 0.5 ? rand() : "s" + Math.floor(rand() * 3) })),
    map: Object.fromEntries(Array.from({ length: Math.floor(rand() * 4) }, (_, i) => ["k" + Math.floor(rand() * 5), { n: i, deep: [rand() > 0.5, null] }])),
    gone: rand() > 0.5 ? undefined : [],
  });
  let prev: unknown = JSON.parse(JSON.stringify(make()));
  for (let i = 0; i < 400; i++) {
    const next: unknown = JSON.parse(JSON.stringify(make()));
    const patch = diffState(prev, next);
    const got = patch === undefined ? prev : applyPatch(prev, JSON.parse(JSON.stringify(patch)));
    assert.deepEqual(got, next);
    prev = next;
  }
  assert.equal(diffState({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }), undefined);
  assert.deepEqual(roundState({ x: 1.23456, n: [0.5, 3], s: "1.23456" }, 2), { x: 1.23, n: [0.5, 3], s: "1.23456" });
});

test("config is clamped", () => {
  const c = normaliseRealtimeConfig({ tickRate: 500, smooth: ["x", "x", 3], angles: "a", precision: 99 });
  assert.deepEqual([c.tickRate, c.sendEvery, c.smooth, c.angles, c.precision, c.snap], [60, 2, ["x"], [], 8, null]);
  assert.deepEqual([normaliseRealtimeConfig(null).tickRate, normaliseRealtimeConfig({ tickRate: 20 }).sendEvery], [30, 1]);
  assert.notEqual(rtSeed(1, 1), rtSeed(1, 2));
});

test("a key press shows at once, and the server agrees where it ends up", () => {
  const w = new World(dots, ["p1", "p2"], { oneWay: 80, jitter: 20 });
  w.run(2000);
  const a = w.clients.get("p1")!.client;
  assert.ok(a.ping > 150 && a.ping < 220, `ping ${a.ping}`);
  const x0 = w.x("p1", "p1");
  const pressedAt = w.t;
  let shownAt = 0;
  a.input({ r: true });
  w.run(600, () => { if (!shownAt && w.x("p1", "p1") > x0 + 0.01) shownAt = w.t; });
  assert.ok(shownAt > 0 && shownAt - pressedAt <= 40, `own move showed after ${shownAt - pressedAt} ms (round trip is 160+)`);
  a.input({ r: false });
  w.run(1500);
  const truth = (w.clients.get("p2")!.client.confirmed() as { p: Record<string, { x: number }> }).p.p1!.x;
  assert.ok(Math.abs(truth - x0) > 60, "it moved");
  assert.ok(Math.abs(w.x("p1", "p1") - truth) < 0.01, `own view ${w.x("p1", "p1")} vs server ${truth}`);
  assert.ok(Math.abs(w.x("p2", "p1") - truth) < 0.01, `other view ${w.x("p2", "p1")} vs server ${truth}`);
});

test("inputs reach the server in time once the clock has settled", () => {
  const w = new World(dots, ["p1", "p2"], { oneWay: 60, jitter: 25 });
  const a = w.clients.get("p1")!.client;
  // Warm up while playing: the margin learns from how early inputs arrive.
  for (let i = 0; i < 40; i++) { a.input({ r: i % 2 === 0 }); w.run(100); }
  const lateBefore = w.host.late;
  for (let i = 0; i < 80; i++) { a.input({ r: i % 2 === 0, l: i % 3 === 0 }); w.run(70); }
  assert.ok(w.host.late - lateBefore <= 2, `${w.host.late - lateBefore} of 80 inputs were late`);
  assert.ok(a.lead < 0.5 * 60, `lead ${a.lead} steps`);
});

test("someone else's movement is drawn without jumps", () => {
  const w = new World(dots, ["p1", "p2"], { oneWay: 70, jitter: 15 });
  w.run(1500);
  const a = w.clients.get("p1")!.client;
  let last = w.x("p2", "p1");
  let worst = 0;
  const perFrame = SPEED / 60;
  for (const dir of [{ r: true }, { l: true }, {}, { r: true }, {}]) {
    a.input(dir);
    w.run(500, () => {
      const x = w.x("p2", "p1");
      worst = Math.max(worst, Math.abs(x - last));
      last = x;
    });
  }
  // Catching up after a change of direction may run a little faster than the dot itself, never a jump.
  assert.ok(worst <= perFrame * 3.5, `largest move in one frame ${worst.toFixed(2)} (the dot does ${perFrame.toFixed(2)})`);
  w.run(800);
  const truth = (a.confirmed() as { p: Record<string, { x: number }> }).p.p1!.x;
  assert.ok(Math.abs(w.x("p2", "p1") - truth) < 0.01);
});

test("a quick tap is never lost", () => {
  const w = new World(dots, ["p1", "p2"], { oneWay: 50, jitter: 10 });
  w.run(1500);
  const a = w.clients.get("p1")!.client;
  for (let i = 0; i < 10; i++) {
    a.input({ tap: true });
    w.run(3); // down and up inside one step (16.7 ms)
    a.input({ tap: false });
    w.run(197);
  }
  w.run(500);
  assert.equal((a.confirmed() as { p: Record<string, { taps: number }> }).p.p1!.taps, 10);
});

test("joining and leaving mid-game, and asking for the whole state again", () => {
  const w = new World(dots, ["p1", "p2"], { oneWay: 40, jitter: 5 });
  w.run(500);
  w.host.addPlayer({ id: "p3", name: "p3" });
  const c = w.addClient(dots as unknown as RealtimeGame, "p3");
  w.toClient("p3", w.host.startFrame());
  w.run(500);
  assert.equal((c.confirmed() as { p: Record<string, { x: number }> }).p.p3!.x, -50);
  assert.deepEqual(w.clients.get("p1")!.client.players.map((p) => p.id), ["p1", "p2", "p3"]);
  c.input({ r: true });
  w.run(500);
  assert.ok(w.x("p1", "p3") > -40, "the newcomer moves on everyone's screen");
  w.host.removePlayer("p2");
  w.clients.delete("p2");
  w.run(300);
  assert.equal((c.confirmed() as { p: Record<string, unknown> }).p.p2, undefined);
  // A client that missed a snapshot notices, asks, and is back in step.
  const a = w.clients.get("p1")!.client;
  a.receive({ y: "s", k: a.tick + 2, b: a.tick + 1, p: { t: [999999] } });
  w.run(1500);
  assert.equal((a.confirmed() as { t: number }).t, (c.confirmed() as { t: number }).t);
});

test("the rules end the game; the host can stop it", () => {
  const race = { ...dots, result: (s: { p: Record<string, { x: number }> }) => (s.p.p1!.x >= 30 ? { winner: "p1" } : null) };
  const w = new World(race, ["p1", "p2"], { oneWay: 30, jitter: 5 });
  let ended: unknown = null;
  w.clients.get("p2")!.client.on("end", (info) => { ended = info; });
  w.clients.get("p1")!.client.input({ r: true });
  w.run(1500);
  assert.deepEqual(ended, { result: { winner: "p1" } });
  assert.equal(w.host.running, false);
  assert.ok(w.x("p2", "p1") >= 30 && w.x("p2", "p1") < 34, "the final state is the server's");

  const w2 = new World(dots, ["p1"], { oneWay: 30, jitter: 5 });
  w2.run(200);
  assert.equal(w2.host.stop("stopped").reason, "stopped");
  assert.deepEqual(w2.host.advance(), {});
});

test("rules that lose their state are picked up from the last snapshot", () => {
  const sim = directSim(dots);
  let failNext = false;
  const flaky = { ...sim, tick: (a: Parameters<typeof sim.tick>[0], seed: number) => (failNext ? ((failNext = false), { lost: true }) : sim.tick(a, seed)) };
  const host = new RealtimeHost(flaky, { file: "g", version: "v", seed: 1, players: [{ id: "p1", name: "a" }], options: null });
  host.start();
  host.input("p1", "p1", 1, { r: true });
  for (let i = 0; i < 10; i++) host.advance();
  failNext = true;
  assert.deepEqual(host.advance(), {});
  assert.equal(host.tick, 10);
  let frame = host.advance().frame ?? host.advance().frame;
  assert.equal((frame as { b?: number }).b, 10);
  for (let i = 0; i < 20; i++) frame = host.advance().frame ?? frame;
  assert.ok(host.tick >= 30);
});

test("random numbers are the same on the server and in a browser guessing ahead", () => {
  const dice = {
    config: { tickRate: 30 },
    setup: () => ({ rolls: [] as number[] }),
    step(s: { rolls: number[] }, _i: unknown, ctx: { random: () => number }) { s.rolls = [...s.rolls.slice(-4), Math.floor(ctx.random() * 1000), Math.floor(Math.random() * 1000)]; },
  };
  const w = new World(dice, ["p1"], { oneWay: 40, jitter: 0 });
  const a = w.clients.get("p1")!.client;
  const seen = new Map<number, string>();
  w.run(1500, () => {
    const view = w.clients.get("p1")!.view as { rolls: number[] } | null;
    if (view) seen.set(a.tick + a.lead, JSON.stringify(view.rolls));
  });
  // What the browser guessed for a step is what the server later said for it.
  const conf = JSON.stringify((a.confirmed() as { rolls: number[] }).rolls);
  assert.equal(seen.get(a.tick), conf);
});
