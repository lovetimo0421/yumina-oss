import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement, useState } from "react";
import { JSDOM } from "jsdom";
import type { WorldEntry } from "@yumina/engine";
import { entryBaselineFor, entryRevertPatch, noteEntryBaseline, resetEntryBaselines } from "./entry-baseline";
import { addKeywords, KeywordChips } from "./keyword-chips";
import { stepNumberValue } from "./variable-value";

const entry = (over: Partial<WorldEntry> = {}): WorldEntry => ({
  id: "e1", name: "Bard", content: "Sings.", role: "lore", alwaysSend: true, keywords: [], conditions: [],
  conditionLogic: "all", enabled: true, position: 0, section: "system-presets", ...over,
});

test("revert puts the words and settings back, leaves where the entry sits alone, and says when there is nothing to revert", () => {
  resetEntryBaselines();
  noteEntryBaseline("w1", [entry()]);
  noteEntryBaseline("w1", [entry({ content: "later copy is ignored" })]);
  const base = entryBaselineFor("w1", "e1");
  assert.equal(base?.content, "Sings.", "the first look at a card is the baseline");
  assert.equal(entryBaselineFor("w1", "new"), undefined, "an entry made since has nothing to go back to");
  assert.equal(entryBaselineFor(null, "e1"), undefined);

  assert.equal(entryRevertPatch(entry(), base), null);
  assert.equal(entryRevertPatch(entry({ position: 4, folderId: "f", worldbookId: "m" }), base), null, "moving or filing is not a change to revert");
  assert.deepEqual(
    entryRevertPatch(entry({ content: "Shouts.", keywords: ["lute"], alwaysSend: false, matchWholeWords: true }), base),
    { content: "Sings.", keywords: [], alwaysSend: true, matchWholeWords: undefined },
  );
  assert.equal(entryRevertPatch(entry(), undefined), null);

  // The baseline is a copy: editing the live entry in place does not move it.
  const live = entry({ keywords: ["a"] });
  noteEntryBaseline("w2", [live]);
  live.keywords.push("b");
  assert.deepEqual(entryBaselineFor("w2", "e1")?.keywords, ["a"]);
});

test("keywords add the way the comma box split them, without duplicates", () => {
  assert.deepEqual(addKeywords([], " lute "), ["lute"]);
  assert.deepEqual(addKeywords(["lute"], "lute, harp，drum、 "), ["lute", "harp", "drum"]);
  assert.deepEqual(addKeywords(["a"], ""), ["a"]);
  assert.deepEqual(addKeywords(["Lute"], "lute"), ["Lute", "lute"], "case is the author's: the data stays as typed");
});

test("number steppers move by one inside the range without float dust", () => {
  assert.equal(stepNumberValue(0, 1), 1);
  assert.equal(stepNumberValue(0.1, 1), 1.1);
  assert.equal(stepNumberValue(5, 1, 0, 5), 5);
  assert.equal(stepNumberValue(0, -1, 0, 5), 0);
  assert.equal(stepNumberValue(-3, -1), -4);
});

test("keyword chips: Enter and commas make chips, × and Backspace take them off", async () => {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import("react-dom/client");
  const container = dom.window.document.getElementById("root")!;
  const root = createRoot(container);
  const seen: string[][] = [];
  function Harness() {
    const [words, setWords] = useState<string[]>(["lute"]);
    return createElement(KeywordChips, {
      value: words, label: "Keywords", removeLabel: (w: string) => `Remove ${w}`,
      onChange: (next: string[]) => { seen.push(next); setWords(next); },
    });
  }
  const input = () => container.querySelector("input")!;
  const chips = () => [...container.querySelectorAll("[data-keyword-chip]")].map((c) => c.textContent);
  const type = async (text: string) => {
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
      setter.call(input(), text);
      input().dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
  };
  const key = async (value: string) => { await act(async () => input().dispatchEvent(new dom.window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: value }))); };
  try {
    await act(async () => root.render(createElement(Harness)));
    await type("harp");
    await key("Enter");
    assert.deepEqual(chips(), ["lute", "harp"]);
    assert.equal(input().value, "");
    await type("drum, fl");
    assert.deepEqual(chips(), ["lute", "harp", "drum"]);
    assert.equal(input().value, "fl", "the word after the comma stays in the box");
    await type("");
    await key("Backspace");
    assert.deepEqual(chips(), ["lute", "harp"]);
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Remove lute"]')!.click());
    assert.deepEqual(chips(), ["harp"]);
    assert.deepEqual(seen.at(-1), ["harp"], "the stored value is the plain list");
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [k, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, k, descriptor); else Reflect.deleteProperty(globalThis, k); }
  }
});
