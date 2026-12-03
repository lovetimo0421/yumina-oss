import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("both 给 AI 的话 fields grow with their text instead of hiding it", () => {
  const input = read("../../../sandbox/chat/message-input.tsx");
  const bubble = read("../../../sandbox/chat/message-bubble.tsx");
  assert.match(input, /useAutoGrow\(noteInputRef, note\)/);
  assert.match(input, /<textarea\s+ref=\{noteInputRef\}\s+rows=\{1\}/);
  assert.match(bubble, /useAutoGrow\(editNoteRef, editNote\)/);
  assert.match(bubble, /<textarea\s+ref=\{editNoteRef\}\s+rows=\{1\}/);
  // Shift+Enter breaks the line; plain Enter still hands off to the message box.
  assert.match(input, /e\.key !== "Enter" \|\| e\.shiftKey/);
  assert.match(bubble, /e\.key === "Enter" && !e\.shiftKey/);
});

test("the grow stops at a ceiling and scrolls inside", () => {
  const hook = read("../../../sandbox/chat/auto-grow.ts");
  assert.match(hook, /Math\.min\(full, max\)/);
  assert.match(hook, /overflowY = full > max \? "auto" : "hidden"/);
});

test("editing a line without a note offers to add one, in every chat language", () => {
  const bubble = read("../../../sandbox/chat/message-bubble.tsx");
  assert.match(bubble, /data-edit-note-add=""[\s\S]{0,600}\{t\("noteAdd"\)\}/);
  const i18n = read("../../../sandbox/chat/i18n.ts");
  assert.equal(i18n.match(/^\s*noteAdd: /gm)?.length, 8);
});
