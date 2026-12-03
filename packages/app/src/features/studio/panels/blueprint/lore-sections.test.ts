import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { Block, LoreSection } from "@yumina/engine";
import { sectionMove, endOfSection, hidesEmptySection } from "./lore-sections";
import { CARD_TILE_WIDTHS, tileBoardLayout, tileFrame, tileSections } from "./tile-board";
import { canvasWritingNodeHeight, CANVAS_WRITING_NODE_HEADER_HEIGHT } from "./canvas-writing-node";

// The canvas's lore as the lorebook's own sections, one under another: the
// section a row stands in is what kind of entry it is.

const entry = (over: Record<string, unknown> = {}) => ({ role: "custom", section: "system-presets", variableBound: false, conditions: [], ...over }) as never;

test("a drop into another section writes what the full editor writes for that section", () => {
  assert.deepEqual(sectionMove(entry(), "chat-history"), { ok: true, patch: { section: "chat-history", alwaysSend: false, depth: 4 } });
  assert.deepEqual(sectionMove(entry({ section: "chat-history" }), "system-presets"), { ok: true, patch: { section: "system-presets", alwaysSend: true } });
  assert.deepEqual(sectionMove(entry({ section: "chat-history" }), "post-history"), { ok: true, patch: { section: "post-history", alwaysSend: true } });
});

test("a drop into its own section changes nothing", () => {
  assert.deepEqual(sectionMove(entry({ section: "post-history" }), "post-history"), { ok: true, patch: null });
  assert.deepEqual(sectionMove(entry({ section: undefined }), "system-presets"), { ok: true, patch: null });
});

test("greetings, presets, sealed entries and dialogue examples refuse to move", () => {
  assert.deepEqual(sectionMove(entry({ role: "greeting" }), "chat-history"), { ok: false, reason: "fixed" });
  assert.deepEqual(sectionMove(entry({ presetId: "p" }), "chat-history"), { ok: false, reason: "fixed" });
  assert.deepEqual(sectionMove(entry({ sealed: { by: "a" } }), "chat-history"), { ok: false, reason: "fixed" });
  assert.deepEqual(sectionMove(entry({ section: "examples", role: "example" }), "system-presets"), { ok: false, reason: "examples" });
  assert.deepEqual(sectionMove(entry(), "examples"), { ok: false, reason: "examples" });
});

test("an entry gated by variables cannot go in the always section, and moves freely elsewhere", () => {
  const gated = entry({ section: "chat-history", conditions: [{ variableId: "hp", operator: "gt", value: 1 }] });
  assert.deepEqual(sectionMove(gated, "system-presets"), { ok: false, reason: "gated" });
  // Never turned always-on by a move: its conditions stay in charge.
  assert.deepEqual(sectionMove(gated, "post-history"), { ok: true, patch: { section: "post-history", alwaysSend: false } });
});

test("a row dropped on a section lands last in it", () => {
  const all = [
    { id: "a", section: "chat-history", position: 0 },
    { id: "b", section: "chat-history", position: 4 },
    { id: "c", section: "system-presets", position: 9 },
  ] as never;
  assert.equal(endOfSection(all, "chat-history"), 5);
  assert.equal(endOfSection(all, "post-history"), 0);
  assert.equal(endOfSection(all, "chat-history", "b"), 1);
});

const section = (name: LoreSection, rows: number, ownerId?: string): Block => ({
  id: ownerId ? `block:m:${ownerId}:lore:${name}` : `block:lore:${name}`,
  kind: "lore", section: name, total: rows, sharedCount: 0, hiddenCount: 0, headSlots: [],
  ...(ownerId ? { ownerId } : {}),
  rows: Array.from({ length: rows }, (_, i) => ({ g: { id: `entry:${name}${i}`, kind: "entry", title: `r${i}`, ports: [], data: {} }, slots: [] })),
});
const plain = (id: string, kind: Block["kind"]): Block => ({ id, kind, total: 1, sharedCount: 0, hiddenCount: 0, headSlots: [], rows: [] });
const loreSections = () => [section("system-presets", 4), section("examples", 0), section("chat-history", 2), section("post-history", 0)];
const ORDER = ["block:lore:system-presets", "block:lore:examples", "block:context", "block:lore:chat-history", "block:lore:post-history"];

test("the sections stand one under another, full width, in the editor's order, the conversation after the examples", () => {
  const sections = tileSections([plain("block:opening:a", "opening"), ...loreSections(), plain("block:context", "context"), plain("block:state", "state")]);
  assert.ok(sections.every((s) => s.blocks.length === 1));
  assert.deepEqual(sections.map((s) => s.blocks[0]!.id), ["block:opening:a", ...ORDER, "block:state"]);
  const tile = tileFrame({ id: "module:a", blocks: [...loreSections(), plain("block:context", "context")] }, () => 120, { widths: [720] });
  for (const id of ORDER) assert.equal(tile.blocks[id]!.w, 720);
});

test("a section's module frame keeps the same order", () => {
  const blocks = [section("system-presets", 1, "a"), section("examples", 0, "a"), plain("block:m:a:context", "context"), section("chat-history", 0, "a"), section("post-history", 0, "a")];
  assert.deepEqual(tileSections(blocks).map((s) => s.blocks[0]!.id), ["block:m:a:lore:system-presets", "block:m:a:lore:examples", "block:m:a:context", "block:m:a:lore:chat-history", "block:m:a:lore:post-history"]);
});

test("the card's tile keeps its usual widths", () => {
  const blocks = [...loreSections(), plain("block:context", "context")];
  const [card] = tileBoardLayout([{ id: "frame:card", blocks }], () => 120, { isOpen: () => true, rowW: 4000 });
  assert.ok(CARD_TILE_WIDTHS.includes(card!.width));
});

test("an empty section is a one-line strip: its head alone", () => {
  assert.equal(canvasWritingNodeHeight({ kind: "setting", entries: [], loreSection: true }), CANVAS_WRITING_NODE_HEADER_HEIGHT + 2);
  // One that counts the card's entries still says so in a line.
  assert.ok(canvasWritingNodeHeight({ kind: "setting", entries: [], loreSection: true, shared: 3, compact: true }) > CANVAS_WRITING_NODE_HEADER_HEIGHT + 2);
});

test("at rest only sections with rows show; a place with no lore keeps 每次都给 AI; a drag brings the rest back", () => {
  const card = [section("system-presets", 1), section("examples", 0), section("chat-history", 0), section("post-history", 0)];
  const shown = (blocks: Block[], dragging: boolean) => blocks.filter((b) => !hidesEmptySection(b, blocks, dragging)).map((b) => b.id);
  assert.deepEqual(shown(card, false), ["block:lore:system-presets"]);
  assert.deepEqual(shown(card, true), card.map((b) => b.id));
  // Only a keyword entry: its section shows, the empty always section goes.
  const keyed = [section("system-presets", 0), section("examples", 0), section("chat-history", 2), section("post-history", 0)];
  assert.deepEqual(shown(keyed, false), ["block:lore:chat-history"]);
  // A situation with nothing keeps its own first section, whatever the card has.
  const both = [...keyed, section("system-presets", 0, "a"), section("examples", 0, "a"), section("chat-history", 0, "a"), section("post-history", 0, "a")];
  assert.deepEqual(shown(both, false), ["block:lore:chat-history", "block:m:a:lore:system-presets"]);
  // Other blocks are never touched.
  assert.equal(hidesEmptySection(plain("block:context", "context"), card, false), false);
});
