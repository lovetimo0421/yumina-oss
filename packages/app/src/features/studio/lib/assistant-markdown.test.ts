import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";

// DOMPurify binds itself to `window` at import time, so the DOM has to exist first
const dom = new JSDOM("<div></div>");
Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: dom.window });
Object.defineProperty(globalThis, "document", { configurable: true, writable: true, value: dom.window.document });
const { renderAssistantMessage: r } = await import("./assistant-markdown");
test("the assistant's headings, lists and quotes are shaped; code and unsafe text are left to the chat renderer", () => {
  const h = r("## Plan\n\nTwo things:\n- **Edda** the keeper\n- the signal\n\n1. first\n2. second\n\n> The hook.\n\n```json\n- not a list\n```\nDone.");
  assert.match(h, /<h3>Plan<\/h3>/); assert.match(h, /<ul><li>.*Edda.*<\/li><li>the signal<\/li><\/ul>/); assert.match(h, /<ol><li>first<\/li><li>second<\/li><\/ol>/); assert.match(h, /<blockquote>The hook\.<\/blockquote>/); assert.ok(!/<li>not a list/.test(h)); assert.match(h, /<p>Done\.<\/p>/);
  assert.ok(!r("<script>alert(1)</script>").includes("<script"));
});

test("a numbered list with blank lines between its points is one list, and a list that starts at 3 counts from 3", () => {
  const h = r("Three things:\n\n1. **Owner** missing\n\n2. no book list\n\n3. no rain clock\n\nThat is all.");
  assert.equal((h.match(/<ol/g) ?? []).length, 1);
  assert.match(h, /<ol><li>.*Owner.*<\/li><li>no book list<\/li><li>no rain clock<\/li><\/ol><p>That is all\.<\/p>/);
  assert.match(r("3. third\n4. fourth"), /<ol start="3"><li>third<\/li><li>fourth<\/li><\/ol>/);
  assert.match(r("- a\n\n- b\n\nAfter."), /<ul><li>a<\/li><li>b<\/li><\/ul><p>After\.<\/p>/);
  // a second list that starts again at 1 stays its own list, and a skipped number is kept as written
  assert.equal((r("1. a\n2. b\n\n1. c\n2. d").match(/<ol>/g) ?? []).length, 2);
  assert.match(r("1. a\n2. b\n14. c"), /<li>b<\/li><li value="14">c<\/li>/);
  // points indented under a point are a small list inside it, not words run on after it
  assert.match(r("1. Plan\n   - one\n   - two\n2. Build"), /<ol><li>Plan<ul><li>one<\/li><li>two<\/li><\/ul><\/li><li>Build<\/li><\/ol>/);
  assert.match(r("- a\n  wrapped\n- b"), /<ul><li>a wrapped<\/li><li>b<\/li><\/ul>/);
});
