import { strict as assert } from "node:assert";
import { test } from "node:test";
import { ideaTemplate, isIdeaNote, makeIdeaNote } from "./idea-note";

const zh = ["想做的游戏：", "玩家每回合做：", "让人想再玩的是："];
const en = ["The game:", "Each turn the player:", "They come back for:"];

test("the template is one label a line", () => {
  assert.equal(ideaTemplate(zh), "想做的游戏：\n玩家每回合做：\n让人想再玩的是：");
});

test("an idea from the create page goes after the first label", () => {
  assert.equal(ideaTemplate(zh, "  灯塔守夜人 "), "想做的游戏：灯塔守夜人\n玩家每回合做：\n让人想再玩的是：");
  assert.equal(ideaTemplate(en, "A lighthouse keeper"), "The game: A lighthouse keeper\nEach turn the player:\nThey come back for:");
});

test("a new idea note is a plain note beside the card", () => {
  const note = makeIdeaNote(zh, "灯塔守夜人");
  assert.ok(isIdeaNote(note));
  assert.deepEqual(note.targets, ["frame:card"]);
  assert.equal(note.text, "想做的游戏：灯塔守夜人\n玩家每回合做：\n让人想再玩的是：");
  assert.equal(note.answers, undefined);
});
