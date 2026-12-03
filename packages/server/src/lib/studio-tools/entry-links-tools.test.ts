import test from "node:test";
import assert from "node:assert/strict";
import { executeApplyChanges, executeReadEntities, toolCallsToSchemaChanges } from "./tool-executor.js";
import { buildInventory } from "./context-resolver.js";
import { cardOutline, entryLinkLines } from "../studio-advisor.js";
import { entryLinkTraceField } from "../lorebook-retriever.js";
import type { WorldDefinition, WorldEntry } from "@yumina/engine";
import { worldDefinitionSchema } from "@yumina/engine";

// Links the creator draws between entries are part of the card the AI works
// on: the Studio assistant and outside agents (MCP) read them, write them,
// and deleting an entry takes the links drawn to it.

const lore = (id: string, extra: Partial<WorldEntry> = {}): WorldEntry => ({
  id, name: id.toUpperCase(), content: `${id} text`, role: "lore", section: "system-presets", position: 0,
  keywords: [], conditions: [], conditionLogic: "all", enabled: true, alwaysSend: true, ...extra,
});

function makeWorld(entries: WorldEntry[]): WorldDefinition {
  return {
    id: "w", version: "19.0.0", name: "W", description: "", author: "t",
    entries, variables: [], rules: [], reactions: [], components: [], audioTracks: [], customUI: [],
    settings: { maxTokens: 4000, temperature: 1, playerName: "User" },
  } as WorldDefinition;
}

const call = (name: string, args: Record<string, unknown>) => ({ id: `tc-${Math.random()}`, function: { name, arguments: JSON.stringify(args) } });

test("write_entry creates, replaces and clears links", () => {
  let world = makeWorld([lore("a"), lore("b")]);
  const apply = (args: Record<string, unknown>) => {
    const changes = toolCallsToSchemaChanges([call("write_entry", args)], world).map((p) => p.change!);
    const result = executeApplyChanges(world, changes);
    assert.equal(result.success, true, result.summary);
    world = result.world;
  };
  apply({ id: "c", name: "C", content: "c", links: [{ to: "a", kind: "depends" }] });
  assert.deepEqual(world.entries.find((e) => e.id === "c")!.links, [{ to: "a", kind: "depends" }]);
  apply({ id: "a", links: [{ to: "b", kind: "loads_with" }, { to: "a", kind: "before" }] });
  assert.deepEqual(world.entries.find((e) => e.id === "a")!.links, [{ to: "b", kind: "loads-with" }]);
  apply({ id: "a", links: [] });
  assert.equal("links" in world.entries.find((e) => e.id === "a")!, false);
  assert.equal(worldDefinitionSchema.safeParse(world).success, true);
});

test("write_entry refuses a link with no kind it knows", () => {
  const world = makeWorld([lore("a"), lore("b")]);
  const changes = toolCallsToSchemaChanges([call("write_entry", { id: "a", links: [{ to: "b", kind: "sometimes" }] })], world).map((p) => p.change!);
  const result = executeApplyChanges(world, changes);
  assert.equal(result.success, false);
  assert.equal(world.entries[0]!.links, undefined);
});

test("deleting an entry takes the links drawn to it", () => {
  const world = makeWorld([lore("a", { links: [{ to: "b", kind: "depends" }, { to: "c", kind: "before" }] }), lore("b"), lore("c")]);
  const changes = toolCallsToSchemaChanges([call("delete_entities", { ids: ["b"] })], world).map((p) => p.change!).filter(Boolean);
  const result = executeApplyChanges(world, changes);
  assert.equal(result.success, true, result.summary);
  assert.deepEqual(result.world.entries.find((e) => e.id === "a")!.links, [{ to: "c", kind: "before" }]);
});

test("read_entities shows both ends of a link", () => {
  const world = makeWorld([lore("a", { links: [{ to: "b", kind: "depends" }] }), lore("b")]);
  const { results } = executeReadEntities(world, ["a", "b"]);
  assert.deepEqual((results.a as { links?: unknown }).links, [{ to: "b", kind: "depends" }]);
  assert.deepEqual((results.b as { linkedFrom?: unknown }).linkedFrom, [{ from: "a", kind: "depends" }]);
  assert.equal("linkedFrom" in (results.a as object), false);
});

test("the assistant's outline and snapshot list the links", () => {
  const world = makeWorld([lore("a", { links: [{ to: "b", kind: "loads-with" }, { to: "gone", kind: "depends" }] }), lore("b")]);
  assert.deepEqual(entryLinkLines(world.entries), ["A loads with B"]);
  assert.match(cardOutline(world, []), /Entry links \(1\): A loads with B/);
  assert.match(buildInventory(world, []), /a: "A".*links=\[loads-with b; depends gone\]/);
  assert.doesNotMatch(cardOutline(makeWorld([lore("a")]), []), /Entry links/);
});

test("a turn's done payload carries what links changed, and nothing on a link-free card", () => {
  assert.deepEqual(entryLinkTraceField({ alwaysSend: [], triggered: [], triggeredTokens: 0 }), {});
  assert.deepEqual(entryLinkTraceField({ alwaysSend: [], triggered: [], triggeredTokens: 0, links: { pulled: [], dropped: [], ordered: [] } }), {});
  const links = { pulled: [{ id: "b", with: "a" }], dropped: [], ordered: [] };
  assert.deepEqual(entryLinkTraceField({ alwaysSend: [], triggered: [], triggeredTokens: 0, links }), { entryLinkTrace: links });
});
