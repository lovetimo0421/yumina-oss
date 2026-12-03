import test from "node:test";
import assert from "node:assert/strict";
import { stampCommentAuthors, storedCommentText } from "./comment-authors.js";

const mia = { id: "u-mia", name: "Mia", image: null };
const theo = { id: "u-theo", name: "Theo", image: "https://cdn/theo.png" };
const layout = (notes: unknown[]) => ({ graphLayout: { version: 1, nodes: {}, notes } });

test("a new comment and a new reply are written by whoever saves them, whatever the save claims", () => {
  const next = layout([{ id: "c1", kind: "comment", text: "too fast?", author: { id: "u-theo", name: "Theo" }, replies: [{ id: "r1", text: "yes", author: theo, at: "t" }] }]);
  const out = stampCommentAuthors(null, next, mia) as ReturnType<typeof layout>;
  const c = out.graphLayout.notes[0] as { author: { id: string }; replies: Array<{ author: { id: string } }> };
  assert.equal(c.author.id, "u-mia");
  assert.equal(c.replies[0]!.author.id, "u-mia");
});

test("a stored comment keeps its writer and, for anyone else, its words; a reply of one's own can be edited", () => {
  const stored = layout([{ id: "c1", kind: "comment", text: "too fast?", author: theo, replies: [{ id: "r1", text: "yes", author: mia, at: "t" }] }]);
  const next = layout([{ id: "c1", kind: "comment", text: "rewritten by Mia", author: mia, replies: [{ id: "r1", text: "yes, +8 is a lot", author: theo, at: "t" }, { id: "r2", text: "agreed", author: theo, at: "t2" }] }]);
  const out = stampCommentAuthors(stored, next, mia) as ReturnType<typeof layout>;
  const c = out.graphLayout.notes[0] as { author: { id: string }; text: string; replies: Array<{ author: { id: string }; text: string }> };
  assert.equal(c.author.id, "u-theo");
  assert.equal(c.text, "too fast?");
  assert.equal(c.replies[0]!.author.id, "u-mia");
  assert.equal(c.replies[0]!.text, "yes, +8 is a lot");
  assert.equal(c.replies[1]!.author.id, "u-mia");
});

test("notes that are not comments pass through untouched", () => {
  const next = layout([{ id: "n1", text: "keep it short", x: 0, y: 0, w: 1, h: 1 }]);
  assert.equal(stampCommentAuthors(null, next, mia), next);
});

test("the stored words of a comment or reply are found only for their writer", () => {
  const stored = layout([{ id: "c1", kind: "comment", text: "too fast?", author: theo, replies: [{ id: "r1", text: "yes", author: mia, at: "t" }] }]);
  assert.equal(storedCommentText(stored, "c1", null, "u-theo"), "too fast?");
  assert.equal(storedCommentText(stored, "c1", null, "u-mia"), null);
  assert.equal(storedCommentText(stored, "c1", "r1", "u-mia"), "yes");
  assert.equal(storedCommentText(stored, "c9", null, "u-theo"), null);
});
