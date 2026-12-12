import test, { after } from "node:test";
import assert from "node:assert/strict";
import { act, createElement, useState } from "react";
import { JSDOM } from "jsdom";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { createInstance } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import type { UiDoc, UiElement } from "@yumina/engine";

const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true, url: "http://localhost" });
const globals = {
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
  Event: dom.window.Event, MouseEvent: dom.window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true,
  localStorage: dom.window.localStorage, location: dom.window.location, sessionStorage: dom.window.sessionStorage,
};
const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const { createRoot } = await import("react-dom/client");
// Loaded through Vite: the editor reaches the editor store, which reads
// `import.meta.env` at module scope.
const vite = await createServer({
  configFile: false, root: fileURLToPath(new URL("../../../../..", import.meta.url)), appType: "custom", logLevel: "silent",
  resolve: { alias: { "@": fileURLToPath(new URL("../../../..", import.meta.url)), "@yumina/engine": fileURLToPath(new URL("../../../../../../engine/src/index.ts", import.meta.url)) } },
  esbuild: { jsx: "automatic" }, server: { middlewareMode: true },
});
const { MessageDesignEditor, StockChatDesignEditor, makePresetRule } = await vite.ssrLoadModule("/src/features/studio/panels/inspector/message-design-editor.tsx") as typeof import("./message-design-editor");
const { ElementPanel } = await vite.ssrLoadModule("/src/features/studio/panels/inspector/element-panel.tsx") as typeof import("./element-panel");
after(async () => {
  await vite.close();
  dom.window.close();
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

// Keys render as themselves, which makes them easy to find.
const i18n = createInstance();
await i18n.use(initReactI18next).init({ lng: "zh", resources: { zh: { editor: {} } }, interpolation: { escapeValue: false } });

const startDoc = (): UiDoc => ({
  version: 1,
  entryPageId: "p1",
  pages: [{ id: "p1", name: "Main", height: 812, elements: [{ id: "m", type: "messages", x: 0, y: 0, w: 375, h: 600 }] }],
});

async function mount() {
  let latest = startDoc();
  function Host() {
    const [doc, setDoc] = useState(latest);
    const lead = doc.pages[0]!.elements[0] as Extract<UiElement, { type: "messages" }>;
    return createElement(MessageDesignEditor, { lead, doc, pageId: "p1", edit: (next: UiDoc) => { latest = next; setDoc(next); } });
  }
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(Host))));
  const part = () => latest.pages[0]!.elements[0] as Extract<UiElement, { type: "messages" }>;
  return { host, part, unmount: () => act(async () => root.unmount()) };
}
const click = (el: Element | null | undefined) => act(async () => {
  assert.ok(el, "element to click");
  el!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
});
const byText = (host: Element, text: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text || (b.getAttribute("role") === "radio" && !!b.textContent?.endsWith(text)));

test("a look preset writes a whole message style, and 平台默认 clears it", async () => {
  const m = await mount();
  await click(byText(m.host, "studio.messages.presets.novel"));
  assert.equal(m.part().messageStyle?.preset, "novel");
  assert.equal(m.part().messageStyle?.showNames, false);
  await click(byText(m.host, "studio.messages.presets.default"));
  assert.equal(m.part().messageStyle, undefined);
  await m.unmount();
});

test("rules are added from presets, reordered, switched off and removed", async () => {
  const m = await mount();
  // Special formats sit under the fine-tuning line, folded until opened.
  await click(byText(m.host, "studio.messages.fineTune"));
  await click(byText(m.host, "studio.messages.add"));
  await click(byText(m.host, "studio.messages.rulePresets.inner-thought"));
  await click(byText(m.host, "studio.messages.add"));
  await click(byText(m.host, "studio.messages.rulePresets.choice-buttons"));
  assert.deepEqual(m.part().rules?.map((r) => r.show), ["reveal", "choices"]);
  assert.deepEqual(m.part().rules?.[1]?.match, { kind: "line-prefix", prefix: "※" });

  // The newest rule is open: move it up, then switch it off.
  await click(m.host.querySelector('[aria-label="studio.messages.moveUp"]'));
  assert.deepEqual(m.part().rules?.map((r) => r.show), ["choices", "reveal"]);
  const switches = m.host.querySelectorAll('[role="switch"][aria-label="studio.messages.enable"]');
  await click(switches[0]);
  assert.equal(m.part().rules?.[0]?.enabled, false);

  await click(byText(m.host, "studio.messages.remove"));
  assert.equal(m.part().rules?.length, 1);
  await click([...m.host.querySelectorAll('[aria-label="studio.messages.expand"]')][0]);
  await click(byText(m.host, "studio.messages.remove"));
  assert.equal(m.part().rules, undefined, "no rules left: the field leaves the document");
  await m.unmount();
});

test("the platform chat under a card with no chat part takes the choices block on the document", async () => {
  let latest: UiDoc = { version: 1, entryPageId: "p1", surface: "chat", pages: [{ id: "p1", name: "Main", height: 812, elements: [] }] };
  function Host() {
    const [doc, setDoc] = useState(latest);
    return createElement(StockChatDesignEditor, { doc, edit: (next: UiDoc) => { latest = next; setDoc(next); } });
  }
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(Host))));
  if (!byText(host, "studio.messages.add")) await click(byText(host, "studio.messages.fineTune"));
  await click(byText(host, "studio.messages.add"));
  await click(byText(host, "studio.messages.rulePresets.choices-block"));
  const rule = latest.chat?.rules?.[0];
  assert.deepEqual(rule?.match, { kind: "wrap", open: "<choices>", close: "</choices>" });
  assert.equal(rule?.show, "choices");
  assert.equal(rule?.options?.block, true);
  assert.equal(latest.pages[0]!.elements.length, 0, "no chat part was added for it");

  await click(byText(host, "studio.messages.remove"));
  assert.equal(latest.chat, undefined, "nothing left: the field leaves the document");
  await act(async () => root.unmount());
});

test("with nothing selected, a page whose one chat part draws the conversation shows its 特殊写法", async () => {
  // The starting chat page a blank card opens on: its conversation is a part,
  // and the creator should not have to find that part on the canvas first.
  let latest: UiDoc = {
    version: 1, entryPageId: "p1",
    pages: [{ id: "p1", name: "Main", height: 812, elements: [
      { id: "m", type: "messages", x: 0, y: 0, w: 375, h: 704 },
      { id: "c", type: "composer", x: 0, y: 716, w: 375, h: 96 },
    ] }],
  };
  const { useEditorStore } = await vite.ssrLoadModule("/src/stores/editor.ts") as typeof import("../../../../stores/editor");
  const setUiDoc = useEditorStore.getState().setUiDoc;
  useEditorStore.setState({ setUiDoc: (next: UiDoc) => { latest = next; } } as never);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const render = () => act(async () => root.render(createElement(I18nextProvider, { i18n },
    createElement(ElementPanel, { doc: latest, selectedElementId: null, variables: [], canvas: "phone", onAddVariable: () => ({ id: "v", name: "v" }) as never, editPageId: "p1" }))));
  try {
    await render();
    if (!byText(host, "studio.messages.add")) { await click(byText(host, "studio.messages.fineTune")); }
    await click(byText(host, "studio.messages.add"));
    await click(byText(host, "studio.messages.rulePresets.choices-block"));
    const part = latest.pages[0]!.elements.find((el) => el.id === "m") as Extract<UiElement, { type: "messages" }>;
    assert.equal(part.rules?.[0]?.show, "choices", "the rule lands on the page's chat part");
    assert.equal(latest.chat, undefined, "not on the platform chat, which this page does not show");
  } finally {
    useEditorStore.setState({ setUiDoc } as never);
    await act(async () => root.unmount());
  }
});

test("a blank card styles the platform chat itself, leaving the player's screen as it was", async () => {
  const standIn: UiDoc = {
    version: 1, entryPageId: "p1",
    pages: [{ id: "p1", name: "聊天", height: 812, elements: [
      { id: "m", type: "messages", x: 0, y: 0, w: 375, h: 704 },
      { id: "c", type: "composer", x: 0, y: 716, w: 375, h: 96 },
    ] }],
  };
  const platformChat: UiDoc = { version: 1, playSettings: { mode: "shared" }, entryPageId: "p1", pages: [{ id: "p1", name: "聊天", height: 812, elements: [] }], surface: "chat" };
  let latest: UiDoc | undefined;
  const { useEditorStore } = await vite.ssrLoadModule("/src/stores/editor.ts") as typeof import("../../../../stores/editor");
  const setUiDoc = useEditorStore.getState().setUiDoc;
  useEditorStore.setState({ setUiDoc: (next: UiDoc) => { latest = next; } } as never);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(I18nextProvider, { i18n },
      createElement(ElementPanel, { doc: standIn, platformChat, selectedElementId: null, variables: [], canvas: "phone", onAddVariable: () => ({ id: "v", name: "v" }) as never, editPageId: "p1" }))));
    if (!byText(host, "studio.messages.add")) await click(byText(host, "studio.messages.fineTune"));
    await click(byText(host, "studio.messages.add"));
    await click(byText(host, "studio.messages.rulePresets.choices-block"));
    assert.equal(latest?.surface, "chat");
    assert.equal(latest?.chat?.rules?.[0]?.show, "choices");
    assert.equal(latest?.pages[0]!.elements.length, 0, "no chat part takes the page over");
  } finally {
    useEditorStore.setState({ setUiDoc } as never);
    await act(async () => root.unmount());
  }
});

test("preset rules take the creator's words for their marker", () => {
  const t = (key: string) => ({ "studio.messages.cardMarker": "[BROADCAST]", "studio.messages.cardTitleDefault": "Broadcast" } as Record<string, string>)[key] ?? key;
  const rule = makePresetRule("special-card", t);
  assert.deepEqual(rule.match, { kind: "contains", text: "[BROADCAST]" });
  assert.equal(rule.options?.title, "Broadcast");
  assert.match(rule.id, /^rule-/);
});
