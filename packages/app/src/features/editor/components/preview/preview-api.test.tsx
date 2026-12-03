import assert from "node:assert/strict";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { act } from "react";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import type { WorldDefinition } from "@yumina/engine";

// The in-page Studio preview runs card code against its own useYumina(). It
// once had a fraction of the play sandbox's API, so a card calling
// api.renderMarkdown (and many others) crashed in the Studio while it played
// fine. These tests hold the two to the same set of members.

const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: "http://localhost", pretendToBeVisual: true });
const globals = { window: dom.window, document: dom.window.document, location: dom.window.location, navigator: dom.window.navigator, localStorage: dom.window.localStorage, HTMLElement: dom.window.HTMLElement, MutationObserver: dom.window.MutationObserver, requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window), cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true };
const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const { createRoot } = await import("react-dom/client");
const vite = await createServer({
  configFile: false, root: fileURLToPath(new URL("../../../../..", import.meta.url)), appType: "custom", logLevel: "silent",
  resolve: { alias: { "@": fileURLToPath(new URL("../../../..", import.meta.url)), "@yumina/engine": fileURLToPath(new URL("../../../../../../engine/src/index.ts", import.meta.url)) } },
  esbuild: { jsx: "automatic" }, server: { middlewareMode: true },
});
type PreviewModule = typeof import("./live-frontend-preview");
const { buildPreviewApi, LiveFrontendPreview } = await vite.ssrLoadModule("/src/features/editor/components/preview/live-frontend-preview.tsx") as PreviewModule;
const { defaultAPI } = await vite.ssrLoadModule("/sandbox/default-api.ts") as typeof import("../../../../../sandbox/default-api");
const { useEditorStore } = await vite.ssrLoadModule("/src/stores/editor.ts") as typeof import("@/stores/editor");
after(async () => {
  await vite.close();
  dom.window.close();
  for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
});

const runtime: Parameters<PreviewModule["buildPreviewApi"]>[0] = {
  previewVars: { hp: 10 }, worldName: "W", mockMessages: [], background: null, play: null, entries: [], language: "zh",
};

/** Every member path of an API object, one level into its namespaces (ai, media, room...). */
function memberPaths(api: object): string[] {
  const paths: string[] = [];
  for (const [key, value] of Object.entries(api)) {
    paths.push(key);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const inner of Object.keys(value)) paths.push(`${key}.${inner}`);
    }
  }
  return paths;
}

function hasPath(api: object, path: string): boolean {
  let cur: unknown = api;
  for (const part of path.split(".")) {
    if (cur === null || typeof cur !== "object" || !(part in cur)) return false;
    cur = (cur as Record<string, unknown>)[part];
  }
  return true;
}

test("the preview API has every member the play sandbox's API has", () => {
  const api = buildPreviewApi(runtime);
  const missing = memberPaths(defaultAPI).filter(path => !hasPath(api, path));
  assert.deepEqual(missing, [], "members a card can call in play but not in the Studio preview");
  // Same kind of value too: a function where play has a function.
  const wrongKind = Object.keys(defaultAPI).filter(key =>
    typeof (defaultAPI as unknown as Record<string, unknown>)[key] === "function"
    && typeof (api as unknown as Record<string, unknown>)[key] !== "function");
  assert.deepEqual(wrongKind, []);
});

test("the preview's renderMarkdown draws HTML and its own data still wins over the defaults", async () => {
  const api = buildPreviewApi(runtime);
  assert.match(api.renderMarkdown("**hi**"), /<strong>hi<\/strong>/);
  assert.equal(api.variables.hp, 10);
  assert.equal(api.language, "zh");
  assert.equal(api.readOnly, false);
  assert.deepEqual(api.pendingChoices, []);
  await assert.rejects(api.ai.complete({ messages: [] }), /unavailable in Canvas preview/);
  const board = await api.leaderboard.get("best");
  assert.equal(board.ok, true, "the sample leaderboard stays");
});

test("a card that calls renderMarkdown, copyToClipboard, showToast and pendingChoices renders in the preview", async () => {
  const world: WorldDefinition = { id: "api-card", name: "api-card", description: "", author: "", version: "1", settings: {}, entries: [], variables: [], rules: [], components: [], audioTracks: [], customUI: [] };
  world.rootComponent = { id: "root", name: "Root", entryFile: "index.tsx", updatedAt: "2026-11-30", files: { "index.tsx": `
    export default function Card() {
      const api = useYumina();
      const html = api.renderMarkdown("**hi**");
      React.useEffect(() => { api.showToast("loaded"); }, []);
      return <div data-card="">
        <div data-md="" dangerouslySetInnerHTML={{ __html: html }} />
        <span data-choices="">{api.pendingChoices.length}</span>
        <button data-copy="" onClick={() => api.copyToClipboard("x")}>copy</button>
      </div>;
    }` } };
  useEditorStore.setState({ worldDraft: world, serverWorldId: null, isDirty: false, _past: [], _future: [] });
  const root = createRoot(dom.window.document.getElementById("root")!);
  const shadow = () => [...dom.window.document.querySelectorAll("div")].map(el => el.shadowRoot).find(Boolean)!;
  try {
    await act(async () => root.render(<LiveFrontendPreview play inspect />));
    assert.ok(shadow().querySelector("[data-card]"), shadow().textContent ?? "no card");
    assert.equal(shadow().querySelector("[data-md] strong")?.textContent, "hi");
    assert.equal(shadow().querySelector("[data-choices]")?.textContent, "0");
    await act(async () => shadow().querySelector<HTMLButtonElement>("[data-copy]")!.click());
  } finally {
    await act(async () => root.unmount());
    useEditorStore.getState().stopAutosave();
  }
});
