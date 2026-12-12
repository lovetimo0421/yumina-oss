import { describe, expect, it } from "vitest";
import { aiDestructures } from "../graph/ai-call-scan.js";

const before = (code: string) => {
  const out: Array<{ inner: string; self: boolean }> = [];
  const re = /\{([^{}]*\bai\b[^{}]*)\}\s*=(?![=>])\s*(this\b)?/g;
  for (let m = re.exec(code); m; m = re.exec(code)) out.push({ inner: m[1]!, self: m[2] !== undefined });
  return out;
};

describe("aiDestructures matches the regex it replaced", () => {
  it("on 200,000 random snippets", () => {
    const pieces = ["{", "}", " ai", "ai", "aix", ",", " ", "=", "==", "=>", "this", "thisx", ":", "x", "\n", " model", "\t"];
    let s = 3;
    const rnd = (k: number) => (s = (s * 1103515245 + 12345) & 0x7fffffff) % k;
    for (let i = 0; i < 200_000; i++) {
      let code = "";
      const n = rnd(14);
      for (let j = 0; j < n; j++) code += pieces[rnd(pieces.length)];
      expect(aiDestructures(code), JSON.stringify(code)).toEqual(before(code));
    }
  });

  it("stays linear on a long brace that never closes", () => {
    const code = "{" + " ai x".repeat(400_000);
    const started = Date.now();
    aiDestructures(code);
    expect(Date.now() - started).toBeLessThan(500);
  });
});
