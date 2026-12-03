import { describe, it, expect, beforeEach } from "vitest";
import { LorebookMatcher } from "../lorebook/lorebook-matcher.js";
import { PromptBuilder } from "../prompts/prompt-builder.js";
import {
  linkedEntriesOf,
  orderEntriesByLinks,
  removeEntryLink,
  removeLinksTo,
  resolveEntryLinks,
  reverseEntryLink,
  setEntryLink,
  entryLinksOf,
  ENTRY_LINKS_MAX,
  parseEntryLinks,
  remapLinkTargets,
} from "../lorebook/entry-links.js";
import { diffWorldSchemas } from "../diff/world-diff.js";
import { applyGraphEdit, entryLinkEdgeId, parseEntryLinkEdgeId, toGraph } from "../graph/compiler.js";
import { worldEntrySchema } from "../world/schema.js";
import type { WorldDefinition, WorldEntry, GameState } from "../types/index.js";
import { createMockEntry, createMockGameState, createMockWorld, resetIdCounter } from "./test-utils.js";

beforeEach(() => resetIdCounter());

const entry = (id: string, overrides: Partial<WorldEntry> = {}): WorldEntry =>
  createMockEntry({ id, name: id, content: `<${id}>`, role: "lore", ...overrides });
const always = (id: string, position: number, overrides: Partial<WorldEntry> = {}) =>
  entry(id, { alwaysSend: true, position, ...overrides });
const keyword = (id: string, word: string, position: number, overrides: Partial<WorldEntry> = {}) =>
  entry(id, { keywords: [word], position, ...overrides });

/** The prompt the way the chat route assembles it: matcher, then the four
 *  builders, flattened to one string. */
function renderPrompt(world: WorldDefinition, said: string, state: GameState = createMockGameState()): string {
  const matched = new LorebookMatcher().matchWithBudget(world.entries, [said], state, Infinity, world.settings, undefined, world.loreUiBindings, world.entries);
  const all = [...matched.alwaysSend, ...matched.triggered];
  const b = new PromptBuilder();
  const parts = [
    ...b.buildSystemMessages(world, state, undefined, [], [], {}),
    ...b.buildTriggeredSystemMessages(world, state, matched.triggered, {}),
    ...b.buildExampleMessages(world, state, all),
  ].map((m) => `[${m.role}] ${m.content}`);
  for (const d of b.buildDepthEntries(world, state, all)) parts.push(`[depth ${d.depth} ${d.apiRole}] ${d.content}`);
  for (const p of b.buildPostHistoryEntries(world, state, all)) parts.push(`[post ${p.apiRole}] ${p.content}`);
  return parts.join("\n");
}

const sentIds = (world: WorldDefinition, said: string) => {
  const r = new LorebookMatcher().matchWithBudget(world.entries, [said], createMockGameState(), Infinity, undefined, undefined, undefined, world.entries);
  return [...r.alwaysSend, ...r.triggered].map((e) => e.id).sort();
};

describe("entry links — no links, no change", () => {
  const fixture = () => createMockWorld({
    entries: [
      always("sys", 0, { role: "system" }),
      always("char", 1, { role: "character" }),
      keyword("inn", "inn", 2),
      keyword("fest", "festival", 3),
      always("ex", 4, { role: "example", section: "examples", content: "<START>\n{{user}}: hi\n{{char}}: hello" }),
      entry("note", { section: "chat-history", depth: 2, alwaysSend: true, position: 5 }),
      always("jb", 6, { section: "post-history" }),
      entry("off", { alwaysSend: true, enabled: false, position: 7 }),
    ],
  });

  it("renders the same prompt as before links existed", () => {
    // Written out by hand from the pre-links behaviour: position order,
    // always-send first, triggered after, depth and post-history last.
    expect(renderPrompt(fixture(), "we reach the inn")).toBe([
      "[system] <sys>\n\n<char>",
      "[system] <inn>",
      "[system] [Example Chat]",
      "[user] hi",
      "[assistant] hello",
      "[depth 2 system] <note>",
      "[post system] <jb>",
    ].join("\n"));
  });

  it("an empty links array changes nothing either", () => {
    const plain = fixture();
    const empty = { ...plain, entries: plain.entries.map((e) => ({ ...e, links: [] })) };
    expect(renderPrompt(empty, "the festival at the inn")).toBe(renderPrompt(plain, "the festival at the inn"));
  });

  it("orderEntriesByLinks hands back the very same array", () => {
    const list = fixture().entries;
    expect(orderEntriesByLinks(list)).toBe(list);
    const withOther = list.map((e) => (e.id === "inn" ? { ...e, links: [{ to: "fest", kind: "depends" as const }] } : e));
    expect(orderEntriesByLinks(withOther)).toBe(withOther);
  });

  it("schema leaves an entry without links without the field", () => {
    const parsed = worldEntrySchema.parse({ id: "a", name: "a", content: "", role: "lore", section: "system-presets" });
    expect("links" in parsed).toBe(false);
    const linked = worldEntrySchema.parse({ id: "a", name: "a", content: "", role: "lore", section: "system-presets", links: [{ to: "b", kind: "loads-with" }] });
    expect(linked.links).toEqual([{ to: "b", kind: "loads-with" }]);
    expect(worldEntrySchema.safeParse({ id: "a", name: "a", content: "", role: "lore", section: "system-presets", links: [{ to: "b", kind: "nope" }] }).success).toBe(false);
  });
});

describe("depends on", () => {
  it("a keyword entry is sent only when its target is", () => {
    const world = createMockWorld({
      entries: [keyword("secret", "inn", 0, { links: [{ to: "fest", kind: "depends" }] }), keyword("fest", "festival", 1)],
    });
    expect(sentIds(world, "the inn")).toEqual([]);
    expect(sentIds(world, "the inn during the festival")).toEqual(["fest", "secret"]);
  });

  it("an always-send entry waits for its target, and moves out of the cached prefix", () => {
    const world = createMockWorld({
      entries: [always("rumor", 0, { links: [{ to: "fest", kind: "depends" }] }), keyword("fest", "festival", 1), always("base", 2)],
    });
    expect(sentIds(world, "hello")).toEqual(["base"]);
    expect(renderPrompt(world, "hello")).toBe("[system] <base>");
    expect(renderPrompt(world, "the festival")).toBe("[system] <base>\n[system] <rumor>\n\n<fest>");
  });

  it("chains: A depends on B depends on C", () => {
    const world = createMockWorld({
      entries: [
        always("a", 0, { links: [{ to: "b", kind: "depends" }] }),
        always("b", 1, { links: [{ to: "c", kind: "depends" }] }),
        keyword("c", "storm", 2),
      ],
    });
    expect(sentIds(world, "calm")).toEqual([]);
    expect(sentIds(world, "a storm")).toEqual(["a", "b", "c"]);
  });

  it("a link to an entry that no longer exists is ignored", () => {
    const world = createMockWorld({ entries: [always("a", 0, { links: [{ to: "gone", kind: "depends" }] })] });
    expect(sentIds(world, "x")).toEqual(["a"]);
    expect(renderPrompt(world, "x")).toBe("[system] <a>");
  });

  it("a target in a module that is off counts as not sent", () => {
    const target = keyword("t", "word", 1);
    const dependent = always("d", 0, { links: [{ to: "t", kind: "depends" }] });
    const r = new LorebookMatcher().matchWithBudget([dependent], ["word"], createMockGameState(), Infinity, undefined, undefined, undefined, [dependent, target]);
    expect([...r.alwaysSend, ...r.triggered]).toEqual([]);
  });
});

describe("loads with", () => {
  it("is sent whenever its target is, whatever its own trigger", () => {
    const world = createMockWorld({
      entries: [entry("stew", { position: 0, links: [{ to: "inn", kind: "loads-with" }] }), keyword("inn", "inn", 1)],
    });
    expect(sentIds(world, "hello")).toEqual([]);
    expect(sentIds(world, "the inn")).toEqual(["inn", "stew"]);
  });

  it("follows chains and respects the entry's own switch", () => {
    const world = createMockWorld({
      entries: [
        keyword("a", "go", 0),
        entry("b", { position: 1, links: [{ to: "a", kind: "loads-with" }] }),
        entry("c", { position: 2, links: [{ to: "b", kind: "loads-with" }] }),
        entry("off", { position: 3, enabled: false, links: [{ to: "a", kind: "loads-with" }] }),
      ],
    });
    expect(sentIds(world, "go")).toEqual(["a", "b", "c"]);
  });

  it("counts against the token budget", () => {
    const big = entry("big", { content: "word ".repeat(400), links: [{ to: "k", kind: "loads-with" }] });
    const k = keyword("k", "inn", 0, { content: "inn" });
    const r = new LorebookMatcher().matchWithBudget([big, k], ["inn"], createMockGameState(), 50);
    expect(r.triggered.map((e) => e.id)).toEqual(["k"]);
  });

  it("an entry pulled in for a dependent that is then dropped goes too", () => {
    const parts = resolveEntryLinks({
      base: [entry("a", { links: [{ to: "missing-but-known", kind: "depends" }] })],
      pool: [entry("b", { links: [{ to: "a", kind: "loads-with" }] })],
      knownIds: new Set(["a", "b", "missing-but-known"]),
    });
    expect([...parts.sent]).toEqual([]);
    expect(parts.pulled).toEqual([]);
  });
});

describe("runs before", () => {
  it("puts the entry right in front of its target and leaves the rest", () => {
    const list = [entry("b", { position: 0 }), entry("x", { position: 1 }), entry("a", { position: 2, links: [{ to: "b", kind: "before" }] })];
    expect(orderEntriesByLinks(list).map((e) => e.id)).toEqual(["a", "b", "x"]);
  });

  it("survives a cycle", () => {
    const list = [
      entry("a", { position: 0, links: [{ to: "b", kind: "before" }] }),
      entry("b", { position: 1, links: [{ to: "a", kind: "before" }] }),
    ];
    expect(orderEntriesByLinks(list).map((e) => e.id).sort()).toEqual(["a", "b"]);
  });

  it("orders the prompt", () => {
    const world = createMockWorld({
      entries: [always("first", 0), always("second", 1, { links: [{ to: "first", kind: "before" }] })],
    });
    expect(renderPrompt(world, "x")).toBe("[system] <second>\n\n<first>");
  });
});

describe("editing links", () => {
  const base = () => [entry("a"), entry("b"), entry("c")];

  it("sets, changes, reverses and removes", () => {
    let list = setEntryLink(base(), "a", "b", "depends");
    expect(list[0]!.links).toEqual([{ to: "b", kind: "depends" }]);
    list = setEntryLink(list, "a", "b", "before");
    expect(list[0]!.links).toEqual([{ to: "b", kind: "before" }]);
    list = reverseEntryLink(list, "a", "b");
    expect("links" in list[0]!).toBe(false);
    expect(list[1]!.links).toEqual([{ to: "a", kind: "before" }]);
    list = removeEntryLink(list, "b", "a");
    expect(list.every((e) => !("links" in e))).toBe(true);
  });

  it("refuses a link to itself or to nothing", () => {
    const list = base();
    expect(setEntryLink(list, "a", "a", "depends")).toBe(list);
    expect(setEntryLink(list, "a", "zzz", "depends")).toBe(list);
  });

  it("lists both directions, and forgets links to a deleted entry", () => {
    let list = setEntryLink(setEntryLink(base(), "a", "b", "depends"), "c", "a", "loads-with");
    expect(linkedEntriesOf(list, "a")).toEqual([
      { id: "b", kind: "depends", direction: "out" },
      { id: "c", kind: "loads-with", direction: "in" },
    ]);
    list = removeLinksTo(list, "a");
    expect(linkedEntriesOf(list, "a")).toEqual([{ id: "b", kind: "depends", direction: "out" }]);
  });
});

describe("canvas wiring", () => {
  it("projects one wire per link and edits through graph patches", () => {
    let world = createMockWorld({ entries: [entry("a"), entry("b")] });
    expect(toGraph(world, { foldPlainEntries: false }).edges.some((e) => parseEntryLinkEdgeId(e.id))).toBe(false);
    world = applyGraphEdit(world, { op: "add-edge", edge: { id: "", from: "entry:a", fromPort: "link", to: "entry:b", toPort: "link" } });
    expect(world.entries[0]!.links).toEqual([{ to: "b", kind: "depends" }]);
    const wire = toGraph(world, { foldPlainEntries: false }).edges.find((e) => e.id === entryLinkEdgeId("a", "b"));
    expect(wire).toMatchObject({ from: "entry:a", to: "entry:b", labelKey: "link.depends" });
    world = applyGraphEdit(world, { op: "remove-edge", edgeId: entryLinkEdgeId("a", "b") });
    expect("links" in world.entries[0]!).toBe(false);
  });

  it("a linked entry is never folded away", () => {
    const world = createMockWorld({ entries: [entry("a", { links: [{ to: "b", kind: "before" }] }), entry("b"), entry("c")] });
    const ids = toGraph(world).nodes.map((n) => n.id);
    expect(ids).toContain("entry:a");
    expect(ids).toContain("entry:b");
    expect(ids).not.toContain("entry:c");
  });
});

describe("bounded work (public cards, every message)", () => {
  const N = 5000;
  /** Worst order for a scan-until-stable loop: each entry's target comes
   *  after it, so the chain is only found from the far end. */
  const chain = (kind: "depends" | "loads-with" | "before") =>
    Array.from({ length: N }, (_, i) => entry(`e${i}`, {
      position: i,
      ...(i < N - 1 ? { links: [{ to: `e${i + 1}`, kind }] } : {}),
    }));
  const time = (run: () => void) => {
    const t0 = performance.now();
    run();
    return performance.now() - t0;
  };

  it("resolves a 5,000-entry loads-with chain well under 100ms", () => {
    const pool = chain("loads-with");
    let sent = 0;
    const ms = time(() => {
      sent = resolveEntryLinks({ base: [pool[N - 1]!], pool, knownIds: new Set(pool.map((e) => e.id)) }).sent.size;
    });
    expect(sent).toBe(N);
    expect(ms).toBeLessThan(100);
  });

  it("cascades a 5,000-entry depends chain well under 100ms", () => {
    const base = chain("depends");
    const knownIds = new Set([...base.map((e) => e.id), "absent"]);
    base[N - 1] = { ...base[N - 1]!, links: [{ to: "absent", kind: "depends" }] };
    let sent = -1;
    const ms = time(() => { sent = resolveEntryLinks({ base, pool: [], knownIds }).sent.size; });
    expect(sent).toBe(0);
    expect(ms).toBeLessThan(100);
  });

  it("orders a 5,000-entry before chain without recursion, well under 100ms", () => {
    const list = chain("before");
    let out: WorldEntry[] = [];
    const ms = time(() => { out = orderEntriesByLinks(list); });
    expect(out.map((e) => e.id)).toEqual(list.map((e) => e.id));
    // Reversed: every entry must come out ahead of the one before it.
    const reversed = Array.from({ length: N }, (_, i) => entry(`r${i}`, {
      position: i,
      ...(i > 0 ? { links: [{ to: `r${i - 1}`, kind: "before" as const }] } : {}),
    }));
    const ms2 = time(() => { out = orderEntriesByLinks(reversed); });
    expect(out[0]!.id).toBe(`r${N - 1}`);
    expect(out[N - 1]!.id).toBe("r0");
    expect(ms).toBeLessThan(100);
    expect(ms2).toBeLessThan(100);
  });

  it("matches a 5,000-entry card with chained links well under 100ms", () => {
    const entries = Array.from({ length: N }, (_, i) => keyword(`k${i}`, `word${i}`, i, {
      links: [{ to: `k${(i + 1) % N}`, kind: (["depends", "loads-with", "before"] as const)[i % 3] }],
    }));
    const said = Array.from({ length: 50 }, (_, i) => `word${i * 7}`).join(" ");
    const world = createMockWorld({ entries });
    const ms = time(() => sentIds(world, said));
    expect(ms).toBeLessThan(100);
  });

  it("ignores links past the cap, refuses to add them, and the schema rejects them", () => {
    const many = Array.from({ length: ENTRY_LINKS_MAX + 8 }, (_, i) => ({ to: `t${i}`, kind: "depends" as const }));
    const e = entry("a", { links: many });
    expect(entryLinksOf(e)).toHaveLength(ENTRY_LINKS_MAX);
    expect(entryLinksOf(e)).toBe(entryLinksOf(e));
    const full = [entry("a", { links: many.slice(0, ENTRY_LINKS_MAX) }), entry("z")];
    expect(setEntryLink(full, "a", "z", "depends")).toEqual(full);
    expect(worldEntrySchema.safeParse({ id: "a", name: "a", content: "", role: "lore", section: "system-presets", links: many }).success).toBe(false);
  });
});

describe("what links did this turn (playtest trace)", () => {
  it("says who was pulled in, held back and placed ahead", () => {
    const world = createMockWorld({
      entries: [
        keyword("inn", "inn", 0),
        entry("stew", { position: 1, links: [{ to: "inn", kind: "loads-with" }] }),
        always("rumor", 2, { links: [{ to: "fest", kind: "depends" }] }),
        keyword("fest", "festival", 3),
        always("intro", 4, { links: [{ to: "inn", kind: "before" }] }),
      ],
    });
    const r = new LorebookMatcher().matchWithBudget(world.entries, ["the inn"], createMockGameState(), Infinity, undefined, undefined, undefined, world.entries);
    expect(r.links).toEqual({
      pulled: [{ id: "stew", with: "inn" }],
      dropped: [{ id: "rumor", waitingFor: "fest" }],
      ordered: [{ id: "intro", before: "inn" }],
    });
  });

  it("is absent on a card without links", () => {
    const world = createMockWorld({ entries: [keyword("inn", "inn", 0)] });
    const r = new LorebookMatcher().matchWithBudget(world.entries, ["the inn"], createMockGameState());
    expect("links" in r).toBe(false);
  });
});

describe("links from outside and through copies", () => {
  it("parses tool input, with close spellings, and refuses nonsense", () => {
    expect(parseEntryLinks([{ to: "b", kind: "Loads_With" }, { to: "a", kind: "depends" }, { to: "b", kind: "before" }], "a"))
      .toEqual({ links: [{ to: "b", kind: "loads-with" }] });
    expect(parseEntryLinks(null, "a")).toEqual({ links: [] });
    expect("error" in parseEntryLinks([{ to: "b", kind: "sometimes" }], "a")).toBe(true);
    expect("error" in parseEntryLinks("b", "a")).toBe(true);
  });

  it("follows a copied group to the copies and leaves other targets", () => {
    const list = [
      entry("a2", { links: [{ to: "b", kind: "depends" }, { to: "x", kind: "before" }] }),
      entry("b2"),
      entry("a", { links: [{ to: "b", kind: "depends" }] }),
    ];
    const out = remapLinkTargets(list, new Map([["a", "a2"], ["b", "b2"]]), new Set(["a2", "b2"]));
    expect(out[0]!.links).toEqual([{ to: "b2", kind: "depends" }, { to: "x", kind: "before" }]);
    expect(out[2]!.links).toEqual([{ to: "b", kind: "depends" }]);
  });

  it("a link change shows in the review diff", () => {
    const before = createMockWorld({ entries: [entry("a"), entry("b")] });
    const after = { ...before, entries: [entry("a", { links: [{ to: "b", kind: "depends" }] }), entry("b")] };
    const diff = diffWorldSchemas(before, after, { detail: true });
    expect(diff.changes.some((c) => c.id === "a" && c.fields?.some((f) => f.field === "links"))).toBe(true);
    expect(diffWorldSchemas(before, structuredClone(before)).changes).toEqual([]);
  });
});
