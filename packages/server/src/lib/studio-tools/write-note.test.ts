import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { WorldDefinition } from "@yumina/engine";
import { applyNoteChange } from "./tool-executor.js";

const world = () => ({ id: "w", name: "w", entries: [], variables: [], graphLayout: { version: 1, nodes: {}, notes: [{ id: "n1", x: 5, y: 5, w: 200, h: 44, text: "keep me", targets: ["var:hp"] }] } }) as unknown as WorldDefinition;

test("write_note makes a note stuck to one thing, replaces its text, and peels it off with \"\"", () => {
  const w = world();
  assert.equal(applyNoteChange(w, { on: "ai:code:index.tsx:12", text: "Judges each line." }, 0).status, "success");
  const made = w.graphLayout!.notes!.find((n) => n.targets?.[0] === "ai:code:index.tsx:12");
  assert.equal(made?.text, "Judges each line.");
  applyNoteChange(w, { on: "ai:code:index.tsx:12", text: "Judges each line and sets suspicion." }, 0);
  assert.equal(w.graphLayout!.notes!.filter((n) => n.targets?.[0] === "ai:code:index.tsx:12").length, 1, "the same note, not a second");
  assert.equal(w.graphLayout!.notes!.find((n) => n.targets?.[0] === "ai:code:index.tsx:12")?.text, "Judges each line and sets suspicion.");
  applyNoteChange(w, { on: "ai:code:index.tsx:12", text: "" }, 0);
  assert.equal(w.graphLayout!.notes!.some((n) => n.targets?.[0] === "ai:code:index.tsx:12"), false);
  assert.equal(w.graphLayout!.notes!.find((n) => n.id === "n1")?.text, "keep me", "other notes untouched");
  assert.equal(applyNoteChange(w, { on: "", text: "x" }, 0).status, "error");
});

test("write_note leaves a comment on the same thing alone", () => {
  const w = { id: "w", name: "w", entries: [], variables: [], graphLayout: { version: 1, nodes: {}, notes: [
    { id: "c1", kind: "comment", x: 0, y: 0, w: 28, h: 28, text: "Ann's question", targets: ["var:hp"], author: { id: "u1", name: "Ann" }, at: "2026-11-19T10:00:00.000Z" },
  ] } } as unknown as WorldDefinition;
  applyNoteChange(w, { on: "var:hp", text: "HP ends the run at 0." }, 0);
  const notes = w.graphLayout!.notes!;
  assert.equal(notes.length, 2, "a note of its own beside the comment");
  assert.equal(notes.find((n) => n.id === "c1")?.text, "Ann's question");
  applyNoteChange(w, { on: "var:hp", text: "" }, 0);
  assert.deepEqual(w.graphLayout!.notes!.map((n) => n.id), ["c1"], "peeling the note off keeps the comment");
});

test("write_note never rewrites or peels off the idea note, an area, or a sheet of pictures", () => {
  const w = { id: "w", name: "w", entries: [], variables: [], graphLayout: { version: 1, nodes: {}, notes: [
    { id: "idea-1", kind: "idea", x: 0, y: 0, w: 300, h: 120, text: "The game: a bookshop in the rain", targets: ["frame:card"] },
    { id: "pics", x: 0, y: 0, w: 0, h: 0, text: "", targets: ["entry:lin"], images: [{ src: "@asset:a" }] },
  ] } } as unknown as WorldDefinition;
  applyNoteChange(w, { on: "frame:card", text: "An AI's note on the card." }, 0);
  applyNoteChange(w, { on: "entry:lin", text: "" }, 0);
  const notes = w.graphLayout!.notes!;
  assert.equal(notes.find((n) => n.id === "idea-1")?.text, "The game: a bookshop in the rain", "the idea stays the creator's");
  assert.ok(notes.find((n) => n.id === "pics"), "the pictures stay pinned");
  assert.ok(notes.some((n) => n.text === "An AI's note on the card." && n.id !== "idea-1"), "the AI's words get a note of their own");
});
