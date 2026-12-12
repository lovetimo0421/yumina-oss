import { test } from "node:test";
import assert from "node:assert/strict";
import { matchField } from "./character-creation.js";
import { dropPipeRuns } from "./studio-web-fetch.js";

// The regexes these replaced, kept here to prove the answers did not change.
const OLD_FIELD = /^\s*([^:：\n]+)\s*[:：]\s*(.+?)\s*$/u;
const OLD_SPLIT = /\s*\|\s*/u;
const OLD_PIPES = /(\s*\|\s*)+\n/g;

function randomStrings(alphabet: string[], count: number, maxLength: number, seed: number): string[] {
  let state = seed;
  const next = (n: number) => { state = (state * 1103515245 + 12345) & 0x7fffffff; return state % n; };
  const out: string[] = [];
  for (let k = 0; k < count; k++) {
    let s = "";
    const length = next(maxLength + 1);
    for (let i = 0; i < length; i++) s += alphabet[next(alphabet.length)];
    out.push(s);
  }
  return out;
}

test("matchField answers what the old field regex answered", () => {
  const alphabet = [" ", "\n", "\r", "　", String.fromCharCode(0x2028), "\t", ":", "：", "a", "名", "「", "」"];
  for (const part of randomStrings(alphabet, 40_000, 12, 7)) {
    const m = part.match(OLD_FIELD);
    const expected = m && m[2]!.trim() ? [m[1]!.trim(), m[2]!.trim()] : null;
    const got = matchField(part);
    assert.deepEqual(got && [got[0].trim(), got[1].trim()], expected, JSON.stringify(part));
  }
});

test("splitting on | then trimming gives the old parts", () => {
  const alphabet = [" ", "\n", "　", "\t", "|", "a", "：", "x"];
  for (const payload of randomStrings(alphabet, 20_000, 14, 11)) {
    const before = payload.split(OLD_SPLIT).map((p) => p.trim()).filter(Boolean);
    const after = payload.split("|").map((p) => p.trim()).filter(Boolean);
    assert.deepEqual(after, before, JSON.stringify(payload));
  }
});

test("dropPipeRuns answers what the old pipe regex answered", () => {
  const alphabet = [" ", "\n", "|", "x", "\t", "\r", "　", "y"];
  for (const text of randomStrings(alphabet, 40_000, 14, 3)) {
    assert.equal(dropPipeRuns(text), text.replace(OLD_PIPES, "\n"), JSON.stringify(text));
  }
});

test("the inputs that froze the old regexes take milliseconds", () => {
  const started = Date.now();
  matchField(" ".repeat(50_000) + "x");
  matchField("x" + " ".repeat(50_000) + "x");
  ("x" + " ".repeat(50_000) + "x").split("|");
  dropPipeRuns(" | ".repeat(100_000) + "x");
  dropPipeRuns(("<td></td>".repeat(500) + "x").replace(/<\/td>/g, " | ").replace(/<[^>]+>/g, ""));
  assert.ok(Date.now() - started < 1_000);
});
