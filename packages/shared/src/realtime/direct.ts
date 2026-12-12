// The rules run as plain JS in this process: for tests only. Not exported from
// the package (it evaluates RT_WRAP_SOURCE, a constant of this package, with
// `new Function`; no outside text reaches it).
import { RT_WRAP_SOURCE, type RtSim } from "./host.js";

/** Math.random follows the step's seed for the length of each call, the way
 *  the jail does it. */
export function directSim(moduleExports: unknown): RtSim {
  const wrap = new Function(`return (${RT_WRAP_SOURCE});`)() as (m: unknown) => Record<string, (a?: unknown) => unknown>;
  const api = wrap(moduleExports);
  const seeded = <T>(seed: number, run: () => T): T => {
    const real = Math.random;
    let s = seed | 0;
    Math.random = () => {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    try { return run(); } finally { Math.random = real; }
  };
  const json = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  return {
    info: () => json(api.rtInfo!()) as { config: unknown; fns: string[] },
    setup: (args, seed) => seeded(seed, () => json(api.rtSetup!(json(args))) as { state: unknown }),
    tick: (args, seed) => seeded(seed, () => {
      const text = JSON.stringify(api.rtTick!(json(args)));
      const out = JSON.parse(text) as ReturnType<RtSim["tick"]>;
      if (out.state !== undefined) out.bytes = text.length;
      return out;
    }),
    restore: (args) => { api.rtRestore!(json(args)); },
  };
}
