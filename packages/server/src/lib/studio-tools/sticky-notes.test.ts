import test from "node:test";
import assert from "node:assert/strict";
import type { WorldDefinition } from "@yumina/engine";
import { ideaNoteWords, stickyNotes } from "./sticky-notes.js";

test("sticky notes reach the AI with what each is stuck to", () => {
  const world = {
    name: "雨夜书店",
    entries: [{ id: "e1", name: "沈砚" }],
    variables: [{ id: "trust", name: "信任" }],
    worldbooks: [{ id: "attic", name: "阁楼" }],
    graphLayout: {
      version: 1,
      nodes: {},
      notes: [
        { id: "a", x: 0, y: 0, w: 200, h: 100, text: "只负责回复玩家", on: "block:ais" },
        { id: "b", x: 0, y: 0, w: 200, h: 100, text: "进阁楼要说暗号", on: "module:attic" },
        { id: "c", x: 0, y: 0, w: 200, h: 100, text: "信任满 100 解锁结局", on: "var:trust" },
        { id: "d", x: 0, y: 0, w: 200, h: 100, text: "阁楼的 AI 只读最近 10 条", on: "block:m:attic:ais" },
        { id: "e", x: 5, y: 5, w: 200, h: 100, text: "下一步：加一个结局" },
        { id: "f", x: 5, y: 5, w: 200, h: 100, text: "   " },
      ],
    },
  } as unknown as WorldDefinition;
  assert.deepEqual(stickyNotes(world).map((n) => [n.on ?? null, n.text]), [
    ["the card's AI block", "只负责回复玩家"],
    ['scenario "阁楼"', "进阁楼要说暗号"],
    ['variable "信任"', "信任满 100 解锁结局"],
    ['scenario "阁楼"\'s AI block', "阁楼的 AI 只读最近 10 条"],
    [null, "下一步：加一个结局"],
  ]);
});

test("a note on an AI call in the interface code names the call", () => {
  // The line pattern was written `(d+)`, so it never matched and the AI saw
  // the raw id; a compiled bundle's later calls on one line carry `#n`.
  const world = {
    graphLayout: {
      version: 1,
      nodes: {},
      notes: [
        { id: "a", x: 0, y: 0, w: 200, h: 100, text: "导演", on: "ai:code:director.ts:12" },
        { id: "b", x: 0, y: 0, w: 200, h: 100, text: "第二个", on: "ai:code:index.js:1#2" },
      ],
    },
  } as unknown as WorldDefinition;
  assert.deepEqual(stickyNotes(world).map((n) => n.on), [
    'the AI call at line 12 of "director.ts" in the player interface',
    'call 2 on line 1 of "index.js" in the player interface',
  ]);
});

test("comments are people talking to people: no AI reads them, idea notes still reach it", () => {
  const world = {
    entries: [{ id: "e1", name: "沈砚" }],
    graphLayout: {
      version: 1,
      nodes: {},
      notes: [
        { id: "c", kind: "comment", x: 0, y: 0, w: 28, h: 28, text: "@Bo is this line too long?", targets: ["entry:e1"],
          author: { id: "u1", name: "Ann" }, at: "2026-11-19T10:00:00.000Z", mentions: ["u2"],
          replies: [{ id: "r1", author: { id: "u2", name: "Bo" }, text: "cut it", at: "2026-11-19T10:01:00.000Z" }] },
        { id: "i", kind: "idea", x: 0, y: 0, w: 300, h: 300, text: "一家只在雨夜开门的书店", targets: ["frame:card"], answers: ["一家只在雨夜开门的书店"] },
        { id: "n", x: 0, y: 0, w: 200, h: 100, text: "沈砚从不说谎", targets: ["entry:e1"] },
      ],
    },
  } as unknown as WorldDefinition;
  const notes = stickyNotes(world);
  assert.deepEqual(notes.map((n) => n.id), ["i", "n"]);
  assert.equal(notes[0]!.kind, "idea");
  assert.ok(!JSON.stringify(notes).includes("too long"), "the comment's words never reach the AI");
  assert.ok(!JSON.stringify(notes).includes("cut it"), "nor its replies");
});

test("the idea note's template labels with nothing after them never reach the AI", () => {
  const note = (text: string) => ({ id: "i", kind: "idea", x: 0, y: 0, w: 300, h: 150, text, targets: ["frame:card"] });
  const world = (text: string) => ({ entries: [], graphLayout: { version: 1, nodes: {}, notes: [note(text)] } }) as unknown as WorldDefinition;
  assert.deepEqual(stickyNotes(world("想做的游戏：\n玩家每回合做：\n让人想再玩的是：")), [], "an untouched template is no note at all");
  assert.equal(stickyNotes(world("想做的游戏：雨夜书店\n玩家每回合做：\n让人想再玩的是：常客记得你"))[0]!.text, "想做的游戏：雨夜书店\n让人想再玩的是：常客记得你");
  assert.equal(stickyNotes(world("The game:\nA bookshop\nEach turn the player:\n"))[0]!.text, "A bookshop");
  assert.equal(ideaNoteWords("Time: 3am"), "Time: 3am", "a label with words after it stays");
  assert.equal(ideaNoteWords("The game: a bookshop\nEach turn the player:\nThey come back for:\n\nRules:\nno magic"), "The game: a bookshop\n\nRules:\nno magic", "a heading the creator wrote below the template stays");
});
