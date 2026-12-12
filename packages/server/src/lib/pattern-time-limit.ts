import { Worker } from "node:worker_threads";
import type { PatternRunner } from "@yumina/engine";

/**
 * Authors' patterns (`/regex/` lorebook keywords, reply rules) run on a worker
 * thread with a time limit, called synchronously so the engine's matching code
 * is unchanged. A keyword like /(\w+\s?)*$/ took 4 s on one 25-letter sentence
 * and doubled with each letter, on the main thread every player shares.
 *
 * The main thread posts the job and waits on a shared word (Atomics.wait, at
 * most the limit). Past the limit the worker is terminated (that stops even a
 * runaway regex), the pattern counts as not matching, and it is set aside for
 * QUARANTINE_MS so it cannot cost the limit again on every turn. The text is
 * sent only when it changed since the last job: one prompt build tests many
 * patterns against the same scan text.
 */
const TEST_MS = 100;
const PROBE_MS = 200;
/** How long a new worker may take to load (not counted against any pattern). */
const STARTING_MS = 3_000;
const QUARANTINE_MS = 10 * 60_000;
/** Time-outs on one text before the remaining patterns skip it. */
const MAX_STRIKES = 2;
/** After a worker failed to start, how long before trying again (meanwhile no pattern matches). */
const BOOT_RETRY_MS = 60_000;

const WORKER = String.raw`
const { workerData, parentPort } = require("node:worker_threads");
const ctl = new Int32Array(workerData.sab);
let text = "";
const compiled = new Map();
parentPort.on("message", (m) => {
  if (typeof m.text === "string") text = m.text;
  let result = 0;
  try {
    const key = m.flags + "/" + m.source;
    let re = compiled.get(key);
    if (!re) {
      re = new RegExp(m.source, m.flags);
      if (compiled.size > 500) compiled.clear();
      compiled.set(key, re);
    }
    re.lastIndex = 0;
    if (m.kind === "test") result = re.test(text) ? 1 : 0;
    else { for (const _ of text.matchAll(re)) { /* every match, as the caller will */ } result = 1; }
  } catch {
    // The caller compiled the same pattern; whatever it throws, it throws there too.
    result = m.kind === "test" ? 0 : 1;
  }
  Atomics.store(ctl, 1, result);
  Atomics.store(ctl, 2, m.id);
  Atomics.store(ctl, 0, 1);
  Atomics.notify(ctl, 0);
});
Atomics.store(ctl, 3, 1);
Atomics.notify(ctl, 3);
`;

export function createTimeLimitedPatternRunner(options: {
  testMs?: number;
  probeMs?: number;
  quarantineMs?: number;
  log?: (line: string) => void;
} = {}): PatternRunner & { close(): void } {
  const testMs = options.testMs ?? TEST_MS;
  const probeMs = options.probeMs ?? PROBE_MS;
  const quarantineMs = options.quarantineMs ?? QUARANTINE_MS;
  const log = options.log ?? ((line: string) => console.warn(line));
  let worker: Worker | null = null;
  // [0] job done, [1] result, [2] id of the job answered, [3] worker ready.
  let ctl = new Int32Array(new SharedArrayBuffer(16));
  let sentText: string | null = null;
  let jobs = 0;
  // A pattern that ran out of time is set aside for texts at least half as
  // long as the one it failed on (its cost grows with length): shorter texts
  // still get it, and a time-out on one of those lowers the bar.
  const setAside = new Map<string, { until: number; minLength: number }>();
  let bootFailedUntil = 0;
  // Patterns that ran out of time on the text being matched now: past
  // MAX_STRIKES the rest of the author's patterns skip that text, so a card
  // full of different bad patterns costs a few limits per text, not one each.
  let strikeText: string | null = null;
  let strikes = 0;

  const spawn = () => {
    const sab = new SharedArrayBuffer(16);
    ctl = new Int32Array(sab);
    sentText = null;
    worker = new Worker(WORKER, { eval: true, workerData: { sab } });
    worker.unref();
    worker.on("error", (error) => {
      console.error("[PATTERN] worker failed:", error);
      worker = null;
    });
  };

  const run = (kind: "test" | "probe", re: RegExp, text: string, limitMs: number): boolean | undefined => {
    const key = `${re.flags}/${re.source}`;
    const aside = setAside.get(key);
    if (aside) {
      if (Date.now() >= aside.until) setAside.delete(key);
      else if (text.length >= aside.minLength) return undefined;
    }
    if (Date.now() < bootFailedUntil) return undefined;
    if (strikes >= MAX_STRIKES && text === strikeText) return undefined;
    if (!worker) spawn();
    // A new worker loads first; its start-up is not counted against the pattern.
    if (Atomics.load(ctl, 3) !== 1) Atomics.wait(ctl, 3, 0, STARTING_MS);
    if (Atomics.load(ctl, 3) !== 1) {
      log("[PATTERN] the pattern worker did not start; authors' patterns count as not matching for a minute");
      void worker!.terminate();
      worker = null;
      bootFailedUntil = Date.now() + BOOT_RETRY_MS;
      return undefined;
    }
    const id = ++jobs;
    Atomics.store(ctl, 0, 0);
    const message: { id: number; kind: string; source: string; flags: string; text?: string } = { id, kind, source: re.source, flags: re.flags };
    if (text !== sentText) { message.text = text; sentText = text; }
    worker!.postMessage(message);
    const limit = limitMs;
    Atomics.wait(ctl, 0, 0, limit);
    if (Atomics.load(ctl, 0) === 1 && Atomics.load(ctl, 2) === id) return Atomics.load(ctl, 1) === 1;
    void worker!.terminate();
    worker = null;
    if (text === strikeText) strikes++;
    else { strikeText = text; strikes = 1; }
    setAside.set(key, { until: Date.now() + quarantineMs, minLength: Math.min(aside?.minLength ?? Infinity, Math.floor(text.length / 2)) });
    if (setAside.size > 1_000) setAside.delete(setAside.keys().next().value!);
    log(`[PATTERN] an author's pattern ran past ${limit} ms on ${text.length} characters and is skipped on texts of ${Math.floor(text.length / 2)}+ characters for ${Math.round(quarantineMs / 60_000)} min: /${re.source.slice(0, 120)}/${re.flags}`);
    return undefined;
  };

  return {
    test: (re, text) => run("test", re, text, testMs),
    probe: (re, text) => run("probe", re, text, probeMs) === true,
    close: () => { void worker?.terminate(); worker = null; },
  };
}
