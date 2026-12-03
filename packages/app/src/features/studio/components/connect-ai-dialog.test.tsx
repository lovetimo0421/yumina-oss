import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { JSDOM } from "jsdom";
import { kiroLink, vscodeLink } from "./connect-ai-links";

const NEW_APPS = ["antigravity", "vscode", "geminiCli", "grok", "kiro", "windsurf", "perplexity", "lechat"];

test("every app tab shows its three steps, and the one-click links are built from the address", async () => {
  const dom = new JSDOM("<div id='root'></div>", { url: "https://yumina.io", pretendToBeVisual: true });
  const globals = [
    "window", "document", "navigator", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "Element", "Node",
    "DocumentFragment", "MutationObserver", "NodeFilter", "Event", "MouseEvent", "KeyboardEvent", "FocusEvent", "CustomEvent",
    "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "localStorage", "sessionStorage", "location",
    "IS_REACT_ACT_ENVIRONMENT",
  ] as const;
  const originals = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: key === "IS_REACT_ACT_ENVIRONMENT" ? true : dom.window[key as keyof Window],
    });
  }
  const originalFetch = globalThis.fetch;
  // Nothing signed in yet: every tab waits on its first step.
  globalThis.fetch = (async () => ({ ok: true, json: async () => ({ data: [] }) })) as unknown as typeof fetch;
  const root = createRoot(dom.window.document.getElementById("root")!);
  try {
    const editor = JSON.parse(readFileSync(new URL("../../../locales/en/editor.json", import.meta.url), "utf8"));
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { editor } }, defaultNS: "editor" });
    const { ConnectAiDialog } = await import("./connect-ai-dialog");
    await act(async () => root.render(createElement(I18nextProvider, { i18n },
      createElement(ConnectAiDialog, { worldId: "w1", open: true, onClose: () => {} }))));
    const doc = dom.window.document;
    const tabs = () => [...doc.querySelectorAll("[data-connect-ai-app]")].map((el) => el.getAttribute("data-connect-ai-app"));

    assert.deepEqual(tabs(), ["claude", "chatgpt", "antigravity", "cursor", "vscode", "claudeCode"], "the most used come first");
    assert.match(doc.body.textContent ?? "", /Claude desktop app/);
    const more = doc.querySelector<HTMLButtonElement>("[data-connect-ai-more]");
    assert.ok(more, "the rest wait behind More");
    await act(async () => { more.click(); });
    assert.equal(tabs().length, 14);
    assert.equal(doc.querySelector("[data-connect-ai-more]"), null);

    const mcpUrl = "https://yumina.io/mcp";
    for (const id of NEW_APPS) {
      await act(async () => { doc.querySelector<HTMLButtonElement>(`[data-connect-ai-app="${id}"]`)!.click(); });
      assert.equal(doc.querySelectorAll("[data-connect-ai-step]").length, 3, `${id} has three steps`);
      const text = doc.body.textContent ?? "";
      assert.doesNotMatch(text, /studio\.connectAi\./, `${id} shows no missing words`);
      if (id === "vscode") assert.equal(doc.querySelector("[data-connect-ai-one-click=vscode]")?.getAttribute("href"), vscodeLink(mcpUrl));
      if (id === "kiro") assert.equal(doc.querySelector("[data-connect-ai-one-click=kiro]")?.getAttribute("href"), kiroLink(mcpUrl));
      if (id === "antigravity") {
        assert.ok(doc.querySelector("[data-connect-ai-paste-code]"), "Antigravity's sign-in says to paste the code back");
        assert.match(text, /agy mcp add yumina https:\/\/yumina\.io\/mcp/);
        assert.match(text, /"serverUrl": "https:\/\/yumina\.io\/mcp"/);
      }
      if (id === "grok") assert.equal(doc.querySelector("[data-connect-ai-one-click=grok]")?.getAttribute("href"), "https://grok.com/connectors");
    }
  } finally {
    await act(async () => root.unmount());
    // The dialog's focus trap hands focus back on a timer after unmount; let it
    // run while the page's globals still exist, or it fires into Node's.
    await new Promise((resolve) => setTimeout(resolve, 50));
    globalThis.fetch = originalFetch;
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
    dom.window.close();
  }
});
