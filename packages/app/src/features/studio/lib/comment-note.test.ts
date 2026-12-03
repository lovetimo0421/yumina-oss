import assert from "node:assert/strict";
import test from "node:test";
import {
  commentVisible, insertMention, makeComment, makeReply, matchPeople, mentionQueryAt, mentionsInText, splitMentions,
} from "./comment-note";

const ann = { id: "u-ann", name: "Ann" };
const people = [
  { id: "u-ann", name: "Ann", username: "annie" },
  { id: "u-bo", name: "Bo Lin", username: "bolin" },
  { id: "u-cy", name: "Cyan", username: "cy" },
];

test("an @ being typed is found at the caret, not inside a word or after a space", () => {
  assert.deepEqual(mentionQueryAt("hey @b", 6), { start: 4, query: "b" });
  assert.deepEqual(mentionQueryAt("@", 1), { start: 0, query: "" });
  assert.equal(mentionQueryAt("mail@x", 6), null);
  assert.equal(mentionQueryAt("@bo done", 8), null);
});

test("picking a person writes their name and moves the caret past it", () => {
  assert.deepEqual(insertMention("hey @b please", 4, 6, "Bo Lin"), { text: "hey @Bo Lin please", caret: 12 });
  assert.deepEqual(insertMention("hey @b", 4, 6, "Bo Lin"), { text: "hey @Bo Lin ", caret: 12 });
});

test("people match by name or username, starts first", () => {
  assert.deepEqual(matchPeople(people, "c").map((p) => p.id), ["u-cy"]);
  assert.deepEqual(matchPeople(people, "lin").map((p) => p.id), ["u-bo"]);
  assert.deepEqual(matchPeople(people, "an").map((p) => p.id), ["u-ann", "u-cy"]);
  assert.equal(matchPeople(people, "").length, 3);
});

test("only people still named in the text as sent are mentioned", () => {
  assert.deepEqual(mentionsInText("@Bo Lin look", [people[1]!, people[2]!]), ["u-bo"]);
  assert.deepEqual(mentionsInText("nobody", people), []);
});

test("@names split out for drawing, the longest name first", () => {
  assert.deepEqual(splitMentions("hi @Bo Lin and @Bo", ["Bo", "Bo Lin"]), [
    { text: "hi ", mention: false }, { text: "@Bo Lin", mention: true }, { text: " and ", mention: false }, { text: "@Bo", mention: true },
  ]);
  assert.deepEqual(splitMentions("plain", []), [{ text: "plain", mention: false }]);
});

test("a comment being written is only its writer's; a settled one is put away", () => {
  const c = makeComment(["entry:e1"], ann);
  assert.equal(c.kind, "comment");
  assert.equal(commentVisible(c, "u-ann"), true);
  assert.equal(commentVisible(c, "u-bo"), false);
  const sent = { ...c, text: "is this too long?", at: new Date().toISOString() };
  assert.equal(commentVisible(sent, "u-bo"), true);
  assert.equal(commentVisible({ ...sent, resolved: true }, "u-ann"), false);
});

test("each reply carries its own id, so two at once both merge", () => {
  const a = makeReply(ann, "yes", []);
  const b = makeReply(ann, "no", ["u-bo"]);
  assert.notEqual(a.id, b.id);
  assert.equal(a.mentions, undefined);
  assert.deepEqual(b.mentions, ["u-bo"]);
});
