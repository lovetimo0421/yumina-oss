import { describe, expect, it } from "vitest";
import { fencedBody, stripClosingFence, stripClosingFenceLoose, stripStandaloneWrapperTags } from "../parser/fence-strip.js";

// The regexes these functions replaced: the reference they must agree with.
const before = {
  closing: (t: string) => t.replace(/\s*```$/i, ""),
  loose: (t: string) => t.replace(/\n?\s*```\s*$/, ""),
  body: (t: string) => t.match(/^```(?:json|JSON)?\s*\n?([\s\S]*?)\n?\s*```\s*$/)?.[1] ?? null,
  tags: (t: string) => t.replace(/^\s*<\/?(maintext|option|sum|Analysis|UpdateVariable|JSONPatch|status_current_variable)\s*>\s*$/gim, ""),
};

const LS = String.fromCharCode(0x2028);
const NBSP = String.fromCharCode(0xa0);
const pieces = ["`", "```", "json", "JSON", "j", "\n", "\r", " ", "\t", LS, NBSP, "x", "{}", "<sum>", "</SUM>", "<option >", "<maintext>", "<", ">", "a"];

function* randomTexts(seed: number, count: number): Generator<string> {
  let s = seed;
  const rnd = (k: number) => (s = (s * 1103515245 + 12345) & 0x7fffffff) % k;
  for (let i = 0; i < count; i++) {
    let t = "";
    const n = rnd(14);
    for (let j = 0; j < n; j++) t += pieces[rnd(pieces.length)];
    yield t;
  }
}

describe("fence and wrapper stripping matches the regexes it replaced", () => {
  it("on 60,000 random texts each", () => {
    for (const t of randomTexts(7, 60_000)) {
      expect(stripClosingFence(t), JSON.stringify(t)).toBe(before.closing(t));
      expect(stripClosingFenceLoose(t), JSON.stringify(t)).toBe(before.loose(t));
      expect(fencedBody(t.trim()), JSON.stringify(t)).toBe(before.body(t.trim()));
      expect(stripStandaloneWrapperTags(t), JSON.stringify(t)).toBe(before.tags(t));
    }
  });

  it("on replies shaped like real ones", () => {
    const samples = [
      "```json\n{\"a\":1}\n```",
      "```JSON {\"a\":1}```",
      "```\n\n```",
      "```json```",
      "<maintext>\nHello\n</maintext>\n<option>\nA\n</option>",
      "text <sum>inline</sum> stays\n  <sum>  \n\n",
      "Done.\n\n```  \n",
    ];
    for (const t of samples) {
      expect(stripClosingFence(t)).toBe(before.closing(t));
      expect(stripClosingFenceLoose(t)).toBe(before.loose(t));
      expect(fencedBody(t.trim())).toBe(before.body(t.trim()));
      expect(stripStandaloneWrapperTags(t)).toBe(before.tags(t));
    }
  });

  it("stays fast on a reply that is mostly whitespace", () => {
    const blank = "```json" + " \n".repeat(100_000) + "{}";
    const started = Date.now();
    fencedBody(blank.trim());
    stripClosingFence(blank);
    stripClosingFenceLoose(blank);
    stripStandaloneWrapperTags("<sum>" + "\n".repeat(200_000) + "x");
    expect(Date.now() - started).toBeLessThan(500);
  });
});
