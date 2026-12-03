import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test, { after, beforeEach } from "node:test";
import { createServer } from "vite";

// Links a creator draws between two lorebook rows on the canvas live on the
// entry they are drawn from. Drawing, turning round, undoing and deleting one
// end all go through the editor store; none may leave a link to a ghost.

const memory = new Map<string, string>();
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => void memory.set(key, value),
  removeItem: (key: string) => void memory.delete(key),
} });
const appRoot = fileURLToPath(new URL("../..", import.meta.url));
const vite = await createServer({
  root: appRoot, configFile: false, envFile: false, appType: "custom", logLevel: "silent",
  server: { middlewareMode: true, watch: null },
  resolve: { alias: { "@": `${appRoot}/src`, "@yumina/engine": `${appRoot}/../engine/src/index.ts` } },
});
const editor = await vite.ssrLoadModule("/src/stores/editor.ts") as typeof import("./editor");
const store = editor.useEditorStore;
const engine = await vite.ssrLoadModule("/@fs/" + fileURLToPath(new URL("../../../engine/src/index.ts", import.meta.url))) as typeof import("@yumina/engine");
const initial = structuredClone(store.getState().worldDraft);

const lore = (id: string) => ({
  id, name: id, content: id, role: "lore" as const, alwaysSend: false, keywords: [], conditions: [],
  conditionLogic: "all" as const, enabled: true, position: 0, section: "system-presets" as const,
});

beforeEach(() => {
  store.setState({
    worldDraft: { ...structuredClone(initial), entries: [lore("a"), lore("b"), lore("c")] },
    serverWorldId: null, isDirty: false, _past: [], _future: [],
  });
});
after(async () => {
  store.getState().stopAutosave();
  await vite.close();
  if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

const entry = (id: string) => store.getState().worldDraft.entries.find((e) => e.id === id)!;
const draw = (from: string, to: string, kind?: string) =>
  store.getState().applyGraphPatch({ op: "add-edge", edge: { id: "", from: `entry:${from}`, fromPort: "link", to: `entry:${to}`, toPort: kind ? `link:${kind}` : "link" } });

test("drawing a link stores it on the entry it starts from, as depends", () => {
  draw("a", "b");
  assert.deepEqual(entry("a").links, [{ to: "b", kind: "depends" }]);
  assert.equal(entry("b").links, undefined);
});

test("choosing another kind changes the same link, and undo puts it back", () => {
  draw("a", "b");
  draw("a", "b", "before");
  assert.deepEqual(entry("a").links, [{ to: "b", kind: "before" }]);
  store.getState().undo();
  assert.deepEqual(entry("a").links, [{ to: "b", kind: "depends" }]);
});

test("removing the wire removes the field", () => {
  draw("a", "b", "loads-with");
  store.getState().applyGraphPatch({ op: "remove-edge", edgeId: engine.entryLinkEdgeId("a", "b") });
  assert.equal("links" in entry("a"), false);
});

test("deleting an entry takes the links drawn to it", () => {
  draw("a", "b");
  draw("c", "b", "loads-with");
  draw("c", "a", "before");
  store.getState().removeEntry("b");
  assert.equal("links" in entry("a"), false);
  assert.deepEqual(entry("c").links, [{ to: "a", kind: "before" }]);
});

test("copying linked entries together points the copies at each other", () => {
  draw("a", "b", "before");
  draw("a", "c");
  const st = store.getState();
  const a2 = st.duplicateEntry("a")!;
  const b2 = st.duplicateEntry("b")!;
  // a single copy keeps its links to the originals
  assert.deepEqual(entry(a2).links, [{ to: "b", kind: "before" }, { to: "c", kind: "depends" }]);
  store.getState().relinkCopies({ a: a2, b: b2 });
  assert.deepEqual(entry(a2).links, [{ to: b2, kind: "before" }, { to: "c", kind: "depends" }]);
  assert.deepEqual(entry("a").links, [{ to: "b", kind: "before" }, { to: "c", kind: "depends" }]);
});

test("an installed pack's links follow its entries' new ids", () => {
  const world = editor.createEmptyWorld();
  const pack = {
    bundleVersion: "3.0.0", name: "Pack", description: "", tags: [], createdAt: "2026-11-23T00:00:00.000Z",
    entries: [
      { ...lore("p1"), links: [{ to: "p2", kind: "loads-with" }, { to: "elsewhere", kind: "depends" }] },
      lore("p2"),
    ],
    variables: [], rules: [], audioTracks: [],
  } as unknown as import("@yumina/engine").YuminaBundle;
  const out = editor.mergeBundleIntoWorld(world, pack);
  const p1 = out.entries.find((e) => e.name === "p1")!;
  const p2 = out.entries.find((e) => e.name === "p2")!;
  assert.notEqual(p2.id, "p2");
  assert.deepEqual(p1.links, [{ to: p2.id, kind: "loads-with" }, { to: "elsewhere", kind: "depends" }]);
});

