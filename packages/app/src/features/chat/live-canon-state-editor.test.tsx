import assert from "node:assert/strict";
import test from "node:test";
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import type { LiveCanonPayload } from "@yumina/shared";
import { LiveCanonModal, collectStateUpdates } from "../../../sandbox/extensions/live-canon/live-canon-modal";
import {
  YuminaContext,
  type SandboxedYuminaAPI,
} from "../../../sandbox/sandbox-context";

const payload: LiveCanonPayload = {
  additionsAllowed: false,
  variables: [
    { id: "gold", name: "Gold", type: "number", value: 10 },
    { id: "bag", name: "Bag", type: "json", value: ["rope"] },
    { id: "rel", name: "Relations", type: "json", value: { mira: 10 }, labels: { mira: "Mira's trust" } },
    { id: "mood", name: "Mood", type: "string", value: "happy", options: ["happy", "sad"] },
    { id: "met", name: "Met", type: "boolean", value: true, locked: true },
  ],
  editableEntries: [],
  sessionEntries: [],
};

const untouched = { gold: 10, bag: ["rope"], rel: { mira: 10 }, mood: "happy", met: true };

test("a save sends only what the player changed", () => {
  assert.deepEqual(collectStateUpdates(payload.variables, untouched).updates, {});
  const { updates, invalid } = collectStateUpdates(payload.variables, { ...untouched, bag: ["rope", "lantern"] });
  assert.deepEqual(updates, { bag: ["rope", "lantern"] });
  assert.equal(invalid.size, 0);
  assert.deepEqual(collectStateUpdates(payload.variables, { ...untouched, gold: 999 }).updates, { gold: 999 });
  assert.deepEqual(collectStateUpdates(payload.variables, { ...untouched, mood: "sad" }).updates, { mood: "sad" });
});

test("values outside what the author allows are never sent", () => {
  const { updates, invalid } = collectStateUpdates(payload.variables, { ...untouched, mood: "furious", rel: [1], bag: "rope" });
  assert.deepEqual(updates, {});
  assert.deepEqual([...invalid].sort(), ["bag", "mood", "rel"]);
});

test("variables show as a form, within the author's limits", async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost" });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    ShadowRoot: dom.window.ShadowRoot,
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const api = {
    language: "en",
    isStreaming: false,
    getLiveCanon: async () => ({ ok: true, data: payload }),
  } as unknown as SandboxedYuminaAPI;
  const root = createRoot(dom.window.document.getElementById("root")!);
  try {
    await act(async () => {
      root.render(
        <YuminaContext.Provider value={api}>
          <LiveCanonModal open onClose={() => {}} />
        </YuminaContext.Provider>,
      );
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    const shadow = dom.window.document.querySelector<HTMLElement>("[data-yumina-platform-overlay-host]")?.shadowRoot;
    assert.ok(shadow);
    assert.equal(shadow.querySelectorAll("textarea").length, 0);
    const texts = [...shadow.querySelectorAll<HTMLInputElement>("input:not([type])")].map((i) => i.value);
    assert.ok(texts.includes("rope"), JSON.stringify(texts));
    // gold, and mira's number inside the Relations record
    const numbers = [...shadow.querySelectorAll<HTMLInputElement>('input[type="number"]')].map((i) => Number(i.value));
    assert.deepEqual(numbers.sort((a, b) => a - b), [10, 10]);
    assert.ok(/Mira's trust/.test(shadow.textContent ?? ""), "the author's label for a json field");
    const mood = shadow.querySelector<HTMLSelectElement>('select[aria-label="Mood"]');
    assert.deepEqual([...(mood?.options ?? [])].map((o) => o.value), ["happy", "sad"]);
    assert.equal(shadow.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Met"]')?.disabled, true);
    assert.equal(shadow.querySelectorAll("textarea").length, 0);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test("a record offers a new field (an NPC the AI only numbered can get a name); its saved fields stay", async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost" });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    ShadowRoot: dom.window.ShadowRoot,
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const npcs: LiveCanonPayload = { ...payload, variables: [{ id: "npcs", name: "NPCs", type: "json", value: [{ id: 3, trust: 5 }] }] };
  const api = {
    language: "en",
    isStreaming: false,
    getLiveCanon: async () => ({ ok: true, data: npcs }),
  } as unknown as SandboxedYuminaAPI;
  const root = createRoot(dom.window.document.getElementById("root")!);
  try {
    await act(async () => {
      root.render(
        <YuminaContext.Provider value={api}>
          <LiveCanonModal open onClose={() => {}} />
        </YuminaContext.Provider>,
      );
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    const shadow = dom.window.document.querySelector<HTMLElement>("[data-yumina-platform-overlay-host]")!.shadowRoot!;
    const removes = shadow.querySelectorAll('[aria-label="Remove"]');
    assert.equal(removes.length, 1, "only the list item can be removed: the NPC's saved fields (id, trust) stay");
    assert.ok(shadow.querySelector('input[aria-label="Field name"]'), "a record can gain a field");
    assert.ok(shadow.querySelector('input[aria-label="id"]') && shadow.querySelector('input[aria-label="trust"]'));
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test("a reload keeps what the player is still changing and refreshes the rest", async () => {
  const { rebaseDraft } = await import("../../../sandbox/extensions/live-canon/live-canon-modal");
  const loaded = { gold: 10, bag: ["rope"], mood: "happy" };
  // The player raised gold and has not saved; meanwhile the AI changed mood.
  const draft = { gold: 999, bag: ["rope"], mood: "happy" };
  const fresh = { gold: 12, bag: ["rope", "torch"], mood: "sad" };
  assert.deepEqual(rebaseDraft(loaded, fresh, draft), { gold: 999, bag: ["rope", "torch"], mood: "sad" });
  // After a save the reload brings the saved value back: nothing is left pending.
  assert.deepEqual(rebaseDraft(loaded, { ...fresh, gold: 999 }, draft), { gold: 999, bag: ["rope", "torch"], mood: "sad" });
});

test("in a roster with a stray count, each NPC can be removed but the count stays", async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost" });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    ShadowRoot: dom.window.ShadowRoot,
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const npcs: LiveCanonPayload = { ...payload, variables: [{ id: "npcs", name: "NPCs", type: "json", value: { count: 2, Bob: { trust: 1 }, Ann: { trust: 4 } } }] };
  const api = {
    language: "en",
    isStreaming: false,
    getLiveCanon: async () => ({ ok: true, data: npcs }),
  } as unknown as SandboxedYuminaAPI;
  const root = createRoot(dom.window.document.getElementById("root")!);
  try {
    await act(async () => {
      root.render(
        <YuminaContext.Provider value={api}>
          <LiveCanonModal open onClose={() => {}} />
        </YuminaContext.Provider>,
      );
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    const shadow = dom.window.document.querySelector<HTMLElement>("[data-yumina-platform-overlay-host]")!.shadowRoot!;
    // Bob and Ann are whole entries: each can go. count is a plain saved field: it stays.
    assert.equal(shadow.querySelectorAll('[aria-label="Remove"]').length, 2);
    assert.ok(shadow.querySelector('input[aria-label="count"]'));
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test("a reload keeps what the player is still changing and refreshes the rest", async () => {
  const { rebaseDraft } = await import("../../../sandbox/extensions/live-canon/live-canon-modal");
  const loaded = { gold: 10, bag: ["rope"], mood: "happy" };
  // The player raised gold and has not saved; meanwhile the AI changed mood.
  const draft = { gold: 999, bag: ["rope"], mood: "happy" };
  const fresh = { gold: 12, bag: ["rope", "torch"], mood: "sad" };
  assert.deepEqual(rebaseDraft(loaded, fresh, draft), { gold: 999, bag: ["rope", "torch"], mood: "sad" });
  // After a save the reload brings the saved value back: nothing is left pending.
  assert.deepEqual(rebaseDraft(loaded, { ...fresh, gold: 999 }, draft), { gold: 999, bag: ["rope", "torch"], mood: "sad" });
});
