import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

test("a confirmed interruption gets one brief recovery confirmation", async context => {
  const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost" });
  const values: Record<string, unknown> = { window: dom.window, location: dom.window.location, document: dom.window.document, navigator: dom.window.navigator,
    localStorage: dom.window.localStorage, sessionStorage: dom.window.sessionStorage, IS_REACT_ACT_ENVIRONMENT: true };
  const original = new Map(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  const appRoot = fileURLToPath(new URL("../../../..", import.meta.url));
  const vite = await createServer({ root: appRoot, configFile: false, envFile: false, appType: "custom", logLevel: "silent",
    server: { middlewareMode: true, watch: null }, esbuild: { jsx: "automatic" },
    resolve: { alias: { "@": `${appRoot}/src`, "@yumina/engine": `${appRoot}/../engine/src/index.ts` } } });
  const root = createRoot(document.getElementById("root")!);
  try {
    const { default: i18n } = await vite.ssrLoadModule("/src/lib/i18n.ts");
    await i18n.changeLanguage("en");
    await i18n.loadNamespaces(["editor"]);
    const { RecoveryNotice } = await vite.ssrLoadModule("/src/features/studio/components/recovery-notice.tsx");
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const render = (recovering: boolean) => act(async () => {
      root.render(createElement(RecoveryNotice, { recovering, runId: "test-run" }));
    });
    const tick = (ms: number) => act(async () => { context.mock.timers.tick(ms); });
    const label = () => document.getElementById("root")!.textContent;

    await render(false);
    assert.equal(label(), "");
    await render(true);
    assert.equal(label(), "Reconnecting…");
    assert.ok(document.querySelector('#root svg[aria-hidden="true"]'));
    await render(false);
    assert.equal(label(), "Reconnected");
    assert.equal(document.querySelector("#root svg"), null);
    await render(false);
    await tick(3_000);
    assert.equal(label(), "");
  } finally {
    await act(async () => root.unmount()); context.mock.timers.reset(); await vite.close(); dom.window.close();
    for (const [key, descriptor] of original) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
  }
});
