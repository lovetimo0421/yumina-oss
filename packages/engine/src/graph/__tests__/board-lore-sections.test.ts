import { describe, it, expect } from "vitest";
import { blockHostMap, blockId, blockIdForNode, buildBoard, LORE_SECTION_ORDER, loreSectionOfBlockId, packOwnerId } from "../board.js";
import { toGraph } from "../compiler.js";
import { keywordAutoFilePatch } from "../../entries/section-defaults.js";
import type { CardGraph, GraphNode } from "../types.js";
import type { WorldEntry } from "../../types/index.js";

// Lore laid out the way the lorebook editor lays it out: one column per
// section, in its order, each column there even empty.

const node = (id: string, kind: GraphNode["kind"], data: Record<string, unknown> = {}, parentId?: string): GraphNode => ({
  id,
  kind,
  title: id,
  ports: [],
  data,
  ...(parentId ? { parentId } : {}),
});
const graph = (nodes: GraphNode[]): CardGraph => ({ nodes, edges: [] });
const world = node("world:root", "world");

describe("lore by section", () => {
  it("groups entries by their section, not their trigger", () => {
    const g = graph([
      world,
      node("entry:a", "entry", { trigger: "always", section: "system-presets" }),
      node("entry:b", "entry", { trigger: "keywords", section: "system-presets" }),
      node("entry:c", "entry", { trigger: "keywords", section: "chat-history" }),
      node("entry:d", "entry", { trigger: "always", section: "post-history" }),
    ]);
    const blocks = buildBoard(g, { cardFrame: true, loreBy: "section" });
    const lore = blocks.filter((b) => b.kind === "lore");
    expect(lore.map((b) => b.section)).toEqual([...LORE_SECTION_ORDER]);
    expect(lore.every((b) => b.trigger === undefined)).toBe(true);
    expect(lore.find((b) => b.section === "system-presets")!.rows.map((r) => r.g.id)).toEqual(["entry:a", "entry:b"]);
    expect(lore.find((b) => b.section === "examples")!.rows).toEqual([]);
    expect(lore.find((b) => b.section === "chat-history")!.rows.map((r) => r.g.id)).toEqual(["entry:c"]);
    expect(lore.find((b) => b.section === "post-history")!.rows.map((r) => r.g.id)).toEqual(["entry:d"]);
  });

  it("reads a projection without a section as the editor does: the first section", () => {
    const blocks = buildBoard(graph([world, node("entry:old", "entry", { trigger: "manual" })]), { loreBy: "section" });
    expect(blocks.find((b) => b.id === blockId.loreSection("system-presets"))!.rows.map((r) => r.g.id)).toEqual(["entry:old"]);
  });

  it("gives every situation its columns, and a pack only the ones it fills", () => {
    const g = graph([
      world,
      node("module:a", "module", { worldbookId: "a" }),
      node("entry:own", "entry", { section: "chat-history" }, "module:a"),
      node("entry:pk", "entry", { section: "post-history", pack: "p1" }, "module:a"),
    ]);
    const blocks = buildBoard(g, { cardFrame: true, loreBy: "section" });
    const inA = blocks.filter((b) => b.kind === "lore" && b.ownerId === "a");
    expect(inA.map((b) => b.section)).toEqual([...LORE_SECTION_ORDER]);
    const inPack = blocks.filter((b) => b.kind === "lore" && b.ownerId === packOwnerId("p1"));
    expect(inPack.map((b) => b.section)).toEqual(["post-history"]);
  });

  it("hosts an entry on its section's column, so its wires find it", () => {
    const entry = node("entry:c", "entry", { trigger: "keywords", section: "chat-history" });
    const g = graph([world, entry]);
    const blocks = buildBoard(g, { cardFrame: true, loreBy: "section" });
    expect(blockIdForNode(entry, undefined, "section")).toBe(blockId.loreSection("chat-history"));
    expect(blockHostMap(blocks, g).get("entry:c")?.host).toBe(blockId.loreSection("chat-history"));
    // The trigger board is untouched.
    const byTrigger = buildBoard(g, { cardFrame: true });
    expect(blockHostMap(byTrigger, g).get("entry:c")?.host).toBe(blockId.lore("keywords"));
  });

  it("names the section a column id is for", () => {
    expect(loreSectionOfBlockId(blockId.loreSection("examples"))).toBe("examples");
    expect(loreSectionOfBlockId(blockId.loreSection("post-history", "a"))).toBe("post-history");
    expect(loreSectionOfBlockId(blockId.lore("keywords"))).toBeNull();
    expect(loreSectionOfBlockId(blockId.state())).toBeNull();
  });

  it("carries the section in the projection", () => {
    const entry = { id: "e1", name: "E", content: "", role: "custom", section: "post-history", alwaysSend: true, keywords: [], conditions: [], enabled: true, position: 0 };
    const g = toGraph({ id: "w", name: "W", entries: [entry], variables: [], rules: [] } as never, { foldPlainEntries: false });
    expect(g.nodes.find((n) => n.id === "entry:e1")?.data.section).toBe("post-history");
  });
});

describe("keywords file an entry under sent-when-mentioned", () => {
  const base = { keywords: [], section: "system-presets", role: "custom", variableBound: false, conditions: [] } as Pick<WorldEntry, "keywords" | "section" | "role" | "variableBound" | "conditions">;

  it("moves an always-sent entry the moment it is given keywords", () => {
    expect(keywordAutoFilePatch({ ...base, section: "system-presets" } as never, { keywords: ["inn"] })).toEqual({ section: "chat-history", alwaysSend: false, depth: 4 });
    expect(keywordAutoFilePatch({ ...base, section: "post-history" } as never, { keywords: ["inn"] })).toEqual({ section: "chat-history", alwaysSend: false, depth: 4 });
  });

  it("does nothing when keywords are removed, kept or already there", () => {
    expect(keywordAutoFilePatch({ ...base, keywords: ["inn"] } as never, { keywords: [] })).toEqual({});
    expect(keywordAutoFilePatch({ ...base, keywords: ["inn"] } as never, { keywords: ["inn", "bar"] })).toEqual({});
    expect(keywordAutoFilePatch({ ...base, section: "chat-history" } as never, { keywords: ["inn"] })).toEqual({});
    expect(keywordAutoFilePatch(base as never, { content: "x" })).toEqual({});
    expect(keywordAutoFilePatch(base as never, { keywords: [] })).toEqual({});
  });

  it("leaves examples, greetings, presets, sealed entries and explicit placements alone", () => {
    expect(keywordAutoFilePatch({ ...base, section: "examples", role: "example" } as never, { keywords: ["a"] })).toEqual({});
    expect(keywordAutoFilePatch({ ...base, role: "greeting" } as never, { keywords: ["a"] })).toEqual({});
    expect(keywordAutoFilePatch({ ...base, presetId: "p" } as never, { keywords: ["a"] })).toEqual({});
    expect(keywordAutoFilePatch({ ...base, sealed: { by: "x" } } as never, { keywords: ["a"] })).toEqual({});
    expect(keywordAutoFilePatch(base as never, { keywords: ["a"], section: "post-history" })).toEqual({});
    expect(keywordAutoFilePatch(base as never, { keywords: ["a"], alwaysSend: true })).toEqual({});
  });

  it("never turns always-send on for an entry gated by variables", () => {
    const gated = { ...base, conditions: [{ variableId: "hp", operator: "gt", value: 1 }] };
    expect(keywordAutoFilePatch(gated as never, { keywords: ["a"] })).toEqual({ section: "chat-history", alwaysSend: false, depth: 4 });
  });
});
