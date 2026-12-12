import { test } from "node:test";
import assert from "node:assert/strict";
import { hasCssRuleBlock } from "./card-translate-tsx.js";

const rnd = (() => { let s = 9; return (k: number) => (s = (s * 1103515245 + 12345) & 0x7fffffff) % k; })();
const randomText = (pieces: string[], max: number) => { let t = ""; const n = rnd(max); for (let j = 0; j < n; j++) t += pieces[rnd(pieces.length)]; return t; };

test("hasCssRuleBlock answers as the regex it replaced", () => {
  const old = (t: string) => /[.#@]?[\w-]+[^{}\n]*\{[^{}]*:[^{}]*\}/.test(t);
  const pieces = ["{", "}", ":", "a", "-", ".", "#", "@", " ", "\n", "x1", "_", "%", "color: red", ";"];
  for (let i = 0; i < 200_000; i++) {
    const t = randomText(pieces, 14);
    assert.equal(hasCssRuleBlock(t), old(t), JSON.stringify(t));
  }
  for (const t of [".dm-x { color: red }", "@keyframes a { from { opacity: 0 } }", "hello: world", "a {b}", "a\n{b:c}"]) assert.equal(hasCssRuleBlock(t), old(t), t);
  const started = Date.now();
  hasCssRuleBlock("a{" + ":".repeat(500_000));
  assert.ok(Date.now() - started < 500);
});

test("blank-before-newline cleanup gives the same text in one pass", () => {
  const LS = String.fromCharCode(0x2028);
  const NBSP = String.fromCharCode(0xa0);
  const pieces = [" ", "\t", "\n", "\r", LS, NBSP, "a", "b"];
  for (let i = 0; i < 200_000; i++) {
    const t = randomText(pieces, 14);
    assert.equal(t.replace(/(?<!\s)\s+\n/g, "\n"), t.replace(/\s+\n/g, "\n"), JSON.stringify(t));
  }
  const started = Date.now();
  ("x" + " ".repeat(500_000) + "y").replace(/(?<!\s)\s+\n/g, "\n");
  assert.ok(Date.now() - started < 500);
});
