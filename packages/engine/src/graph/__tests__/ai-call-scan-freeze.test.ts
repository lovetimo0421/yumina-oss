import { describe, it, expect } from "vitest";
import { extractAiCallsFromFiles } from "../ai-call-scan.js";
import { extractAiCallsFromFiles as before } from "./ai-call-scan.before-1208.js";

// The scanner as it was before 12/8, kept to prove the rewrite answers the same.
describe("alias call scan without the whole-file lookbehind regex", () => {
  it("answers exactly what the old scanner answered", () => {
    const pieces = [
      "const { ai: y } = api;\n", "const { ai } = api;\n", "const Pt = r?.ai;\n", "let $a = x.ai;\n", "const { ai: yy } = api;\n",
      "y.complete({ messages: [] });\n", "yy.decide({});\n", "ai.context({});\n", "Pt?.complete(", "$a . complete (", "x.y.complete(", "x . y.decide (",
      "z.ai.complete({ model: 'm' });\n", "// y.complete(\n", "'y.complete('", "\"  \"", "`tpl ${y.complete({})}`", "  ", "\n", ".", " . ", "y", "(", ")", ";", "y\n.complete(", "y?.context(",
    ];
    let seed = 11;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    for (let t = 0; t < 3000; t++) {
      let source = "";
      const len = 1 + rnd(25);
      for (let i = 0; i < len; i++) source += pieces[rnd(pieces.length)];
      expect(extractAiCallsFromFiles({ "a.tsx": source })).toEqual(before({ "a.tsx": source }));
    }
  });

  it("a card with long blank runs scans in linear time", () => {
    const big = "x".repeat(1_500_000);
    const source = `const { ai: y } = api;\nconst img = "${big}";\nconst b = "${big}"; y.complete({ messages: [] });\nfoo. y.complete({});\n`;
    const started = Date.now();
    const calls = extractAiCallsFromFiles({ "index.tsx": source });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(calls.map((c) => c.line)).toEqual([3]);
  });
});
