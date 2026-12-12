import { test, after } from "node:test";
import assert from "node:assert/strict";
import { applyReplyRules, keywordMatches, setPatternRunner } from "@yumina/engine";
import { createTimeLimitedPatternRunner } from "./pattern-time-limit.js";

const lines: string[] = [];
const runner = createTimeLimitedPatternRunner({ log: (line) => lines.push(line) });
setPatternRunner(runner);
after(() => { setPatternRunner(null); runner.close(); });

test("an author's keyword answers as it did inline", () => {
  const cases: Array<[string, string]> = [
    ["the Dragon wakes", "/drag(on|oon)/"],
    ["nothing here", "/drag(on|oon)/"],
    ["第三章 开始", "/第.章/"],
    ["abc", "/^b/m"],
    ["a\nb", "/^b/m"],
    ["x", "/[/"],
  ];
  for (const [text, keyword] of cases) {
    setPatternRunner(null);
    const inline = keywordMatches(text, keyword, false);
    setPatternRunner(runner);
    assert.equal(keywordMatches(text, keyword, false), inline, `${keyword} on ${text}`);
  }
});

test("a keyword that would hang the server is cut off, counted as no match, and set aside", () => {
  const started = Date.now();
  const sentence = "a".repeat(40) + "!";
  assert.equal(keywordMatches(sentence, "/(\\w+\\s?)*$/", false), false);
  assert.ok(Date.now() - started < 4_000, "the slow pattern held the caller too long");
  assert.ok(lines.some((l) => l.startsWith("[PATTERN]")));
  // Set aside: the next turn does not pay the limit again.
  const again = Date.now();
  assert.equal(keywordMatches(sentence, "/(\\w+\\s?)*$/", false), false);
  assert.ok(Date.now() - again < 50);
  // Other patterns still run (a fresh worker took over).
  assert.equal(keywordMatches("the Dragon", "/dragon/", false), true);
});

test("reply rules give the same result, and a rule that would hang is skipped", () => {
  const world = {
    variables: [{ id: "hp", name: "hp", type: "number" as const, defaultValue: 0 }],
    replyRules: [
      { id: "r1", enabled: true, match: { pattern: "<hp>(\\d+)</hp>" }, hide: true, to: [{ kind: "variable" as const, variableId: "hp", op: "set" as const }] },
    ],
  };
  const reply = "You rest. <hp>12</hp> The fire crackles.";
  setPatternRunner(null);
  const inline = applyReplyRules(world as never, reply);
  setPatternRunner(runner);
  assert.deepEqual(applyReplyRules(world as never, reply), inline);

  const slow = { ...world, replyRules: [{ ...world.replyRules[0], id: "r2", match: { pattern: "(\\s*\\|\\s*)+\\n" } }] };
  const started = Date.now();
  const result = applyReplyRules(slow as never, " | ".repeat(40) + "x");
  assert.ok(Date.now() - started < 4_000);
  assert.deepEqual(result.effects, []);
});

test("a card full of different bad patterns costs a couple of limits per text, not one each", () => {
  const local = createTimeLimitedPatternRunner({ log: () => {} });
  setPatternRunner(local);
  try {
    const sentence = "b".repeat(40) + "!";
    const started = Date.now();
    for (let i = 0; i < 40; i++) keywordMatches(sentence, `/(\w+\s?)*$${"x".repeat(i)}|^zz${i}/`, false);
    const spent = Date.now() - started;
    assert.ok(spent < 1_500, `40 bad patterns held the caller ${spent} ms`);
    // A different text is matched normally again.
    assert.equal(keywordMatches("the Dragon", "/dragon/", false), true);
  } finally {
    setPatternRunner(runner);
    local.close();
  }
});

test("a pattern that ran out of time on a long text still runs on short ones", () => {
  const lines: string[] = [];
  const local = createTimeLimitedPatternRunner({ log: (l) => lines.push(l) });
  setPatternRunner(local);
  try {
    const kw = "/^(a+)+$|dragon/";
    assert.equal(keywordMatches("a".repeat(40) + "!", kw, false), false);
    assert.equal(lines.length, 1);
    // Short texts are matched as before.
    assert.equal(keywordMatches("the dragon", kw, false), true);
    assert.equal(lines.length, 1);
  } finally {
    setPatternRunner(runner);
    local.close();
  }
});
