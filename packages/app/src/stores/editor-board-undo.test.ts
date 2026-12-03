import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test, { after, afterEach, beforeEach } from "node:test";
import { createServer } from "vite";
import type { GraphLayout } from "@yumina/engine";

const memory = new Map<string, string>();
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
const { useEditorStore: store } = await vite.ssrLoadModule("/src/stores/editor.ts") as typeof import("./editor");
const initial = structuredClone(store.getState().worldDraft);
const note = (id: string, text: string, x = 0) => ({ id, x, y: 0, w: 280, h: 56, text });
const layout = (notes: NonNullable<GraphLayout["notes"]>, extra: Partial<GraphLayout> = {}): GraphLayout => ({ version: 5, nodes: { "module:a": { x: 10, y: 10 } }, notes, ...extra });

beforeEach(() => {
  store.setState({ worldDraft: structuredClone(initial), serverWorldId: null, isDirty: false, layoutDirty: false, saving: false, guestMode: false, readOnlyInspect: false, _past: [], _future: [] });
});
afterEach(() => { store.getState().stopAutosave(); store.getState().createNew(); memory.clear(); });
after(async () => { await vite.close(); });

const notesNow = () => (store.getState().worldDraft.graphLayout?.notes ?? []).map((n) => `${n.id}:${n.text}@${n.x}`);

test("a note added, written in or deleted on the board is a step Ctrl+Z takes back; moving one is not", () => {
  const s = store.getState;
  s().setGraphLayout(layout([note("n1", "")]));
  assert.equal(s().canUndo, true, "adding a note is a step");
  s().setGraphLayout(layout([note("n1", "the owner never ages")]));
  const steps = s()._past.length;
  s().setGraphLayout(layout([note("n1", "the owner never ages", 400)]));
  assert.equal(s()._past.length, steps, "moving a note is not a step");
  s().setGraphLayout(layout([]));
  assert.deepEqual(notesNow(), []);
  s().undo();
  assert.deepEqual(notesNow(), ["n1:the owner never ages@400"], "the deleted note comes back where it stood");
  s().undo();
  assert.deepEqual(notesNow(), ["n1:@400"], "its words go back a step, the note stays where it was moved");
  s().redo(); s().redo();
  assert.deepEqual(notesNow(), []);
});

test("undoing an unrelated edit keeps the notes and where they stand", () => {
  const s = store.getState;
  s().setGraphLayout(layout([note("n1", "keep me")]));
  s().setField("name", "Renamed");
  s().setGraphLayout(layout([note("n1", "keep me", 300)]));
  s().undo();
  assert.notEqual(s().worldDraft.name, "Renamed", "the rename is what was undone");
  assert.deepEqual(notesNow(), ["n1:keep me@300"]);
});

test("a 构思区 board drawn on the board is undone with the rest of the board's content", () => {
  const s = store.getState;
  s().setGraphLayout(layout([], { concepts: [{ id: "c1", kind: "sparks", data: { seed: "x", sparks: [{ id: "s1", text: "y" }] } }] }));
  assert.equal(s().worldDraft.graphLayout?.concepts?.length, 1);
  s().undo();
  assert.equal(s().worldDraft.graphLayout?.concepts?.length ?? 0, 0);
});
