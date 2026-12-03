import assert from "node:assert/strict";
import test from "node:test";
import type { GameState, WorldDefinition, WorldEntry } from "@yumina/engine";
import { explainLore, scannedTexts, stateBefore } from "./lore-explain";
import { appendRuntimeRecord, type RuntimeRecord } from "./runtime-records";

const entry = (over: Partial<WorldEntry> & { id: string }): WorldEntry => ({
  name: over.id, content: "", role: "lore", alwaysSend: false, keywords: [], conditions: [], conditionLogic: "all",
  enabled: true, position: 0, section: "system-presets", ...over,
} as WorldEntry);

const state = (vars: Record<string, unknown>, toggledEntries: Record<string, boolean> = {}): GameState => ({
  variables: vars, turnCount: 1,
  ruleState: { activeDirectives: [], disabledRules: [], fireCounts: {}, cooldowns: {}, toggledEntries },
} as unknown as GameState);

const world = (entries: WorldEntry[], extra: Partial<WorldDefinition> = {}) => ({
  variables: [{ id: "rep", name: "声望", type: "number", defaultValue: 0 }],
  entries, ...extra,
} as unknown as WorldDefinition);

test("explainLore: says why each sent entry went", () => {
  const w = world([
    entry({ id: "base", alwaysSend: true }),
    entry({ id: "inn", keywords: ["酒馆"] }),
    entry({ id: "cellar", keywords: ["地窖"] }),
    entry({ id: "door", content: "酒馆后面有个地窖" , keywords: ["后门"] }),
    entry({ id: "vip", conditions: [{ variableId: "rep", operator: "gte", value: 30 }] }),
    entry({ id: "side", links: [{ to: "inn", kind: "loads-with" }] }),
  ]);
  const out = explainLore(w, ["base", "inn", "door", "cellar", "vip", "side"], state({ rep: 40 }), ["我推开酒馆的后门"]);
  const why = Object.fromEntries(out.sent.map((r) => [r.id, r.reason]));
  assert.deepEqual(why.base, { kind: "always" });
  assert.deepEqual(why.inn, { kind: "keyword", keyword: "酒馆", via: null });
  assert.deepEqual(why.cellar, { kind: "keyword", keyword: "地窖", via: "door" }, "found in another sent entry's words");
  assert.equal(why.vip!.kind, "condition");
  assert.deepEqual(why.side, { kind: "link", to: "inn" });
  assert.deepEqual(out.unsent, []);
});

test("explainLore: says why the rest did not, the surprising reasons first", () => {
  const w = world([
    entry({ id: "off", keywords: ["x"], enabled: false }),
    entry({ id: "quiet", keywords: ["龙"] }),
    entry({ id: "vip", conditions: [{ variableId: "rep", operator: "gte", value: 30 }] }),
    entry({ id: "big", keywords: ["城"] }),
    entry({ id: "needs", alwaysSend: true, links: [{ to: "quiet", kind: "depends" }] }),
    entry({ id: "standby" }),
    entry({ id: "pair", keywords: ["城"], secondaryKeywords: ["夜"], secondaryKeywordLogic: "AND_ANY" }),
  ]);
  const out = explainLore(w, [], state({ rep: 10 }), ["进城"]);
  const why = Object.fromEntries(out.unsent.map((r) => [r.id, r.reason]));
  assert.deepEqual(why.off, { kind: "off" });
  assert.deepEqual(why.quiet, { kind: "no-keyword", keywords: ["龙"] });
  assert.equal(why.vip!.kind, "condition");
  assert.equal((why.vip as { failing: unknown[] }).failing.length, 1);
  assert.deepEqual(why.big, { kind: "budget" });
  assert.deepEqual(why.needs, { kind: "depends", to: "quiet" });
  assert.deepEqual(why.standby, { kind: "standby" });
  assert.deepEqual(why.pair, { kind: "secondary", keyword: "城" });
  assert.deepEqual(out.unsent.slice(0, 3).map((r) => r.reason.kind), ["budget", "depends", "secondary"]);
});

test("explainLore: the server's word on links (entryLinkTrace) wins", () => {
  const w = world([entry({ id: "a", keywords: ["城"] }), entry({ id: "b", keywords: ["城"] }), entry({ id: "c", keywords: ["龙"] })]);
  // As the server sends it, through the record parser.
  const [record] = appendRuntimeRecord([], "s", "s", "turn", { entryLinkTrace: {
    pulled: [{ id: "c", with: "a" }], dropped: [{ id: "b", waitingFor: "x" }], ordered: [{ id: "a", before: "c" }],
  } });
  const out = explainLore(w, ["a", "c"], state({}), ["进城"], record!.entryLinkTrace ?? null);
  assert.deepEqual(out.sent.find((r) => r.id === "c")!.reason, { kind: "link", to: "a" });
  assert.equal(out.sent.find((r) => r.id === "a")!.before, "c");
  assert.deepEqual(out.unsent.find((r) => r.id === "b")!.reason, { kind: "depends", to: "x" });
});

test("explainLore: an entry in a closed situation says so", () => {
  const w = world([entry({ id: "cave", keywords: ["洞"], worldbookId: "wb" })], {
    worldbooks: [{ id: "wb", name: "洞穴", activation: { mode: "keywords", keywords: ["洞穴"] } }],
  } as Partial<WorldDefinition>);
  const out = explainLore(w, [], state({}), ["洞"]);
  assert.deepEqual(out.unsent[0]!.reason, { kind: "situation", worldbookId: "wb", open: false });
});

test("stateBefore / scannedTexts: what the matcher saw", () => {
  const rec = (over: Partial<RuntimeRecord>): RuntimeRecord => ({
    id: "r", sessionId: "s", kind: "turn", at: "", turnCount: 1, firedIds: [], injectedEntryIds: [], changes: [], trace: null,
    prompt: null, storyEvents: [], repaired: false, state: null, ...over,
  });
  const first = rec({ changes: [{ variableId: "rep", oldValue: 5, newValue: 8 }], state: state({ rep: 8 }) });
  assert.equal(stateBefore([first], 0)!.variables.rep, 5, "the first turn takes its own changes back");
  const second = rec({ state: state({ rep: 9 }) });
  assert.equal(stateBefore([first, second], 1)!.variables.rep, 8, "later turns start where the last ended");
  const msgs = [{ id: "1", content: "a" }, { id: "2", content: "b" }, { id: "3", content: "c" }, { id: "4", content: "reply" }];
  assert.deepEqual(scannedTexts(msgs, "4", 2), ["b", "c"]);
  assert.deepEqual(scannedTexts(msgs, "missing", 2), []);
});
