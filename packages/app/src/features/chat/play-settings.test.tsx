import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import React, { act } from "react";
import { JSDOM } from "jsdom";
import { compileUiDoc, configurePlaySettings, removePage, uiDocSchema, type UiDoc } from "@yumina/engine";
import { bundleAndCompile } from "@/lib/tsx/tsx-bundler";

const main: UiDoc = { version: 1, entryPageId: "main", pages: [{ id: "main", name: "Main", height: 812, elements: [
  { id: "draft", type: "custom", x: 0, y: 160, w: 320, h: 64, code: 'return <textarea aria-label="Draft" />;' },
] }] };

test("saved compiler buttons stay hidden and authored menu buttons stay visible", () => {
  const html = readFileSync(new URL("../../../sandbox/index.html", import.meta.url), "utf8");
  const dom = new JSDOM(html);
  try {
    const stage = dom.window.document.createElement("div");
    stage.setAttribute("data-ui-stage", "");
    stage.innerHTML = `<button type="button" data-yumina-compiled-settings>Settings</button>
      <button type="button" style="top: max(8px, env(safe-area-inset-top)); z-index: 3; background: var(--yc-panel, #252535)">Settings</button>
      <button type="button" data-yumina-settings-button>Preferences</button>`;
    dom.window.document.body.append(stage);
    const [marked, legacy, authored] = [...stage.querySelectorAll("button")];
    assert.equal(dom.window.getComputedStyle(marked!).display, "none");
    assert.equal(dom.window.getComputedStyle(legacy!).display, "none");
    assert.notEqual(dom.window.getComputedStyle(authored!).display, "none");
  } finally {
    dom.window.close();
  }
});

test("custom settings survive save, mode changes and page reassignment", () => {
  const custom = configurePlaySettings(main, "custom");
  const saved = uiDocSchema.parse(JSON.parse(JSON.stringify(custom)));
  const shared = configurePlaySettings(saved, "shared");
  assert.deepEqual(shared.pages, custom.pages);
  assert.deepEqual(configurePlaySettings(shared, "custom"), saved);
  assert.equal(configurePlaySettings(shared, "custom", "main").playSettings?.pageId, "main");
  assert.equal(removePage(custom, custom.playSettings!.pageId!).playSettings?.mode, "shared");
  assert.equal(main.pages.length, 1);
});

test("an authored pause-menu button follows the card mode", () => {
  const doc = configurePlaySettings(structuredClone(main), "custom");
  doc.pages[0]!.elements.push({ id: "pause-settings", type: "button", x: 20, y: 40, w: 140, h: 44,
    label: { template: "Preferences" }, actions: [{ kind: "open-play-settings" }] });
  const built = compileUiDoc(uiDocSchema.parse(doc));
  const source = built.files[built.entryFile]!;
  assert.match(source, /api\.openCardSettings\?\.\(\)/);
  assert.doesNotMatch(source, /onClick=\{\(\) => api\.openCardSettings\(\)\}/);
  assert.match(source, /api\.openPlaySettings\(\)/);
});

test("shared and custom settings route to the official picker, preserve a draft, and gate optional tools", async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://example.test", pretendToBeVisual: true });
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent, Event: dom.window.Event,
    React, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const { createRoot } = await import("react-dom/client");
  const { buildAPI, useYumina, YuminaContext } = await import("../../../sandbox/sandbox-context");
  const { PlaySettingsHost } = await import("../../../sandbox/chat/play-settings");
  const root = createRoot(document.getElementById("root")!);
  try {
    const state = { mode: "session", sessionId: "save", worldId: "card", variables: {}, messages: [], language: "en" } as unknown as Parameters<typeof buildAPI>[0];
    let fullscreenClicks = 0;
    let supportClicks = 0;
    let pickers = 0;
    let font = "";
    let destination = "";
    const api: ReturnType<typeof buildAPI> = { ...buildAPI(state), openModelPicker: () => { pickers++; }, setWorldFontSize: (value: string | null) => { font = value ?? ""; },
      navigate: (url: string) => { destination = url; },
      getLiveCanon: async () => ({ ok: false as const, status: 403, code: "AUTHOR_DISABLED_LIVE_CANON", error: "Disabled" }),
      toggleImmersive: () => { fullscreenClicks++; },
      openSupport: async () => { supportClicks++; return { opened: true }; },
      getTurnImageSettings: async () => null };
    const custom = configurePlaySettings(main, "custom");
    const compiled = bundleAndCompile(compileUiDoc(custom), useYumina);
    assert.equal(compiled.error, null);
    const Card = compiled.Component!;
    const render = (readOnly = false) => act(async () => {
      root.render(<YuminaContext.Provider value={{ ...api, __readOnly: readOnly }}><PlaySettingsHost><Card /></PlaySettingsHost></YuminaContext.Provider>);
    });
    const click = async (scope: ParentNode, name: string) => {
      const button = [...scope.querySelectorAll("button")].find(b => b.textContent?.trim() === name);
      assert.ok(button, name);
      await act(async () => { button.click(); });
    };
    const sheet = () => document.querySelector("[data-yumina-platform-overlay-host]")!.shadowRoot!;
    const renderPlain = (memorySummaryEnabled: boolean, customButton = false) => act(async () => {
      root.render(<YuminaContext.Provider value={{ ...api, memorySummaryEnabled, supportAvailable: customButton, fullscreenActive: customButton }}><PlaySettingsHost>
        <div data-yumina-world-root=""><textarea />
          {customButton && <button data-yumina-settings-button="" onClick={api.openPlaySettings}>Preferences</button>}
        </div>
      </PlaySettingsHost></YuminaContext.Provider>);
    });
    await renderPlain(true, true);
    await click(document, "Preferences");
    assert.deepEqual([fullscreenClicks, supportClicks], [0, 0]);
    await click(sheet(), "Support the maker");
    await click(document, "Preferences");
    await click(sheet(), "Exit full screen");
    assert.deepEqual([fullscreenClicks, supportClicks], [1, 1]);
    await click(document, "Preferences");
    await act(async () => { sheet().querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click(); });
    await renderPlain(true);
    assert.equal(document.querySelector("button"), null);
    await act(async () => { api.openPlaySettings(); });
    assert.ok(sheet().textContent?.includes("Full screen"));
    assert.ok(!sheet().textContent?.includes("Support the maker"));
    await click(sheet(), "Extensions");
    assert.ok(sheet().querySelector(".ps-fly")?.textContent?.includes("Memory"));
    await click(sheet(), "Composer tools");
    assert.ok(!sheet().querySelector(".ps-fly")?.textContent?.includes("Memory"));
    await renderPlain(false);
    assert.ok(sheet().querySelector(".ps-fly")?.textContent?.includes("Memory"));
    await act(async () => { sheet().querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click(); });

    await render();
    const draft = document.querySelector("textarea")!;
    draft.value = "Unsent line";
    assert.equal(document.querySelector("button"), null, "configuring a custom page does not inject a button");
    await act(async () => { api.openCardSettings(); });
    await click(document, "Model");
    assert.equal(pickers, 1);
    await click(document, "All Play settings");
    assert.ok(!sheet().textContent?.includes("Lore Shift"));
    assert.equal(sheet().querySelector('[data-group="extensions"]'), null, "empty extension menus stay hidden");
    const tools = sheet().querySelector<HTMLButtonElement>('[data-group="composer"]')!;
    assert.equal(tools.getAttribute("aria-expanded"), "false");
    await act(async () => {
      const hover = new dom.window.MouseEvent("pointerover", { bubbles: true });
      Object.defineProperty(hover, "pointerType", { value: "mouse" });
      tools.dispatchEvent(hover);
    });
    assert.equal(tools.getAttribute("aria-expanded"), "false", "hover keeps the submenu closed");
    await act(async () => { tools.click(); });
    assert.equal(tools.getAttribute("aria-expanded"), "true");
    await act(async () => { tools.click(); });
    assert.equal(tools.getAttribute("aria-expanded"), "false", "a second press collapses the submenu");
    await act(async () => { tools.click(); });
    assert.equal(tools.getAttribute("aria-expanded"), "true");
    assert.ok(sheet().querySelector(".ps-fly")?.textContent?.includes("Persona"));
    assert.ok([...sheet().querySelectorAll("[data-row]")].every(button => button.querySelector("svg")));
    const back = sheet().querySelector<HTMLButtonElement>('button[aria-label="Back"]')!;
    await act(async () => { back.click(); });
    assert.equal(sheet().querySelector(".ps-fly"), null);
    await click(sheet(), "Model");
    assert.equal(pickers, 2);
    // The host dropdown forwards the stable catalog id across the bridge.
    await act(async () => { api.openPlaySetting("model"); });
    assert.equal(pickers, 3);
    await act(async () => { api.openPlaySetting("account"); });
    assert.equal(destination, "/app/settings");
    await act(async () => { api.openPlaySetting("reading"); });
    const select = sheet().querySelector("select")!;
    await act(async () => { select.value = "large"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    assert.equal(font, "large");
    const close = sheet().querySelector<HTMLButtonElement>('button[aria-label="Close"]')!;
    await act(async () => { close.click(); });
    await click(document, "Close");
    assert.equal(document.querySelector("textarea"), draft);
    assert.equal(draft.value, "Unsent line");
    await render(true);
    await act(async () => { api.openPlaySettings(); });
    assert.equal(sheet().querySelector("dialog"), null);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
