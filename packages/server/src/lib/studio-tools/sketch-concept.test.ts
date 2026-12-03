import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { WorldDefinition } from "@yumina/engine";
import { applyConceptChange } from "./tool-executor.js";

const world = () => ({ id: "w", name: "w", entries: [], variables: [], graphLayout: { version: 1, nodes: {}, notes: [{ id: "n1", x: 0, y: 0, w: 280, h: 56, text: "keep" }] } }) as unknown as WorldDefinition;

test("sketch_concept draws a board in the ideas area, replaces it by id and takes it off, leaving the notes alone", () => {
  const w = world();
  const made = applyConceptChange(w, { kind: "sparks", title: "雨夜书店", data: { seed: "a bookshop open only on rainy nights", sparks: [{ id: "s1", text: "the owner never ages", tag: "secret" }] } }, 0);
  assert.equal(made.status, "success");
  const id = made.id;
  assert.equal(w.graphLayout!.concepts!.length, 1);
  assert.equal(w.graphLayout!.notes!.length, 1, "notes untouched");
  assert.equal(applyConceptChange(w, { kind: "sparks", id, title: "雨夜书店 2", data: { seed: "x", sparks: [{ id: "s2", text: "a cat that remembers" }] } }, 1).status, "success");
  assert.equal(w.graphLayout!.concepts!.length, 1, "replaced, not added");
  assert.equal(w.graphLayout!.concepts![0]!.title, "雨夜书店 2");
  assert.equal(applyConceptChange(w, { kind: "sparks", id, remove: true }, 2).status, "success");
  assert.equal(w.graphLayout!.concepts!.length, 0);
  assert.equal(applyConceptChange(w, { kind: "directions", data: {} }, 3).status, "error", "options to pick from are not drawn");
});
