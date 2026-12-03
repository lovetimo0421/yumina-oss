import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { POSTER_NOTES, clampLines, defaultPosterNotes, wrapText } from "./turkey-poster";

// Ten pixels a character, whatever the character: enough to check where lines break.
const measure = (s: string) => [...s].length * 10;

describe("poster text wrapping", () => {
  it("keeps Latin words whole", () => {
    assert.deepEqual(wrapText(measure, "thank you for this card", 100), ["thank you", "for this", "card"]);
  });

  it("breaks Chinese anywhere", () => {
    assert.deepEqual(wrapText(measure, "谢谢你做了这张卡", 40), ["谢谢你做", "了这张卡"]);
  });

  it("never starts a line with closing punctuation", () => {
    assert.deepEqual(wrapText(measure, "谢谢你做了。这张卡", 50), ["谢谢你做了。", "这张卡"]);
  });

  it("splits a word longer than the line", () => {
    assert.deepEqual(wrapText(measure, "aaaaaaaaaaaa", 50), ["aaaaa", "aaaaa", "aa"]);
  });

  it("drops the space a line would start with", () => {
    assert.deepEqual(wrapText(measure, "hello world", 50), ["hello", "world"]);
  });

  it("returns nothing for blank text", () => {
    assert.deepEqual(wrapText(measure, "   ", 50), []);
  });
});

describe("poster line limits", () => {
  it("leaves text that fits alone", () => {
    assert.deepEqual(clampLines(measure, ["one", "two"], 2, 100), ["one", "two"]);
  });

  it("ends the last kept line in an ellipsis that still fits", () => {
    const out = clampLines(measure, ["first line", "second line", "third"], 2, 100);
    assert.deepEqual(out, ["first line", "second li…"]);
    assert.ok(measure(out[1]!) <= 100);
  });
});

describe("the notes a poster starts with", () => {
  const note = (id: string, text: string) => ({ id, note: text });

  it("takes the longest, in the order they were given", () => {
    const notes = [note("a", "ty"), note("b", "this card got me through a rough week"), note("c", "love it"), note("d", "please make more of these"), note("e", "谢谢你做了这张卡，真的很喜欢")];
    assert.deepEqual(defaultPosterNotes(notes).map((n) => n.id), ["b", "d", "e"]);
  });

  it("counts a Chinese note for more than the same number of Latin letters", () => {
    const notes = [note("a", "thanks a lot!!"), note("b", "谢谢你做了这张卡"), note("c", "love this card"), note("d", "nice work, ty!")];
    assert.ok(defaultPosterNotes(notes).some((n) => n.id === "b"));
  });

  it("puts the same words on the poster only once", () => {
    const notes = [note("a", "thank you so much for this"), note("b", "thank you so much for this"), note("c", "ty"), note("d", "love it"), note("e", "")];
    assert.deepEqual(defaultPosterNotes(notes).map((n) => n.id), ["a", "c", "d"]);
  });

  it("takes them all when there are few", () => {
    const notes = [note("a", "ty"), note("b", "thanks")];
    assert.deepEqual(defaultPosterNotes(notes).map((n) => n.id), ["a", "b"]);
    assert.ok(POSTER_NOTES >= 2);
  });
});
