import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test, { after, beforeEach } from "node:test";
import { createServer } from "vite";

// The list's 选择: several lorebook rows ticked and deleted in one go. It is
// one undo step, so Ctrl+Z (or the undo button) brings every row back, in its
// place, and a link drawn to a deleted row comes back with it.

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

const ids = () => store.getState().worldDraft.entries.map((e) => e.id);
/** What the list's delete button does with the picked rows. */
const deletePicked = (picked: string[]) => {
  const s = store.getState();
  s.beginBatch();
  try {
    for (const id of picked) s.removeEntry(id);
  } finally {
    store.getState().commitBatch();
  }
};

test("deleting several picked rows is one undo step", () => {
  deletePicked(["a", "c"]);
  assert.deepEqual(ids(), ["b"]);
  store.getState().undo();
  assert.deepEqual(ids(), ["a", "b", "c"]);
  store.getState().redo();
  assert.deepEqual(ids(), ["b"]);
});

test("a link drawn to a deleted row comes back with it", () => {
  store.getState().applyGraphPatch({ op: "add-edge", edge: { id: "", from: "entry:b", fromPort: "link", to: "entry:c", toPort: "link" } });
  deletePicked(["a", "c"]);
  assert.equal("links" in store.getState().worldDraft.entries[0]!, false);
  store.getState().undo();
  assert.deepEqual(store.getState().worldDraft.entries.find((e) => e.id === "b")!.links, [{ to: "c", kind: "depends" }]);
});
