import assert from "node:assert/strict";
import test from "node:test";
import { SEALED_NAME, holdsSealedFrom, parseRetained, redactSchemaFor, restoreSealed, sealCopy } from "./sealed-entries.js";

const AUTHOR = "author";
const COPIER = "copier";

const entry = (id: string, extra: Record<string, unknown> = {}) => ({
  id, name: `name-${id}`, content: `text-${id}`, role: "lore", keywords: ["k"], conditions: [], enabled: true, position: 0, section: "system-presets", ...extra,
});
const card = () => ({
  name: "card",
  entries: [
    entry("rules", { folderId: "core" }),
    entry("ending", { folderId: "core" }),
    entry("hero", { role: "character" }),
    entry("culprit"),
    entry("opening", { role: "greeting" }),
    entry("map"),
  ],
  entryFolders: [{ id: "core", name: "Core", section: "system-presets", order: 0 }],
});
const source = { id: "w1", creatorId: AUTHOR, retained: { entryIds: ["culprit", "hero", "opening"], folderIds: ["core"] } };
const byId = (schema: unknown, id: string) => (schema as ReturnType<typeof card>).entries.find((e) => e.id === id)! as Record<string, unknown>;

test("the author is sent their own card untouched", () => {
  const schema = card();
  assert.equal(redactSchemaFor({ ...source, schema }, schema, AUTHOR, "edit"), schema);
});

test("a card nobody kept anything on is sent as it is", () => {
  const schema = card();
  assert.equal(redactSchemaFor({ id: "w1", creatorId: AUTHOR, schema }, schema, COPIER, "play"), schema);
});

test("a player gets kept entries without their text, but keeps a character's name", () => {
  const schema = card();
  const sent = redactSchemaFor({ ...source, schema }, schema, null, "play");
  for (const id of ["rules", "ending", "culprit", "hero"]) {
    assert.equal(byId(sent, id).content, "");
    assert.deepEqual(byId(sent, id).keywords, []);
    assert.deepEqual(byId(sent, id).sealed, { by: AUTHOR, from: "w1" });
  }
  assert.equal(byId(sent, "culprit").name, SEALED_NAME);
  assert.equal(byId(sent, "hero").name, "name-hero");
  assert.equal(byId(sent, "map").content, "text-map");
  // An opening is the first message every player reads: it cannot be kept.
  assert.equal(byId(sent, "opening").content, "text-opening");
  assert.equal(JSON.stringify(sent).includes("text-rules"), false);
  // The stored schema is not changed.
  assert.equal(byId(schema, "rules").content, "text-rules");
});

test("an editor never gets a kept name, and a kept folder loses its name", () => {
  const schema = card();
  const sent = redactSchemaFor({ ...source, schema }, schema, COPIER, "edit") as ReturnType<typeof card>;
  assert.equal(byId(sent, "hero").name, SEALED_NAME);
  assert.equal(sent.entryFolders[0]!.name, SEALED_NAME);
});

test("a copy carries the marks, and its owner is sent blanks", () => {
  const copy = sealCopy(card(), source);
  assert.equal(holdsSealedFrom(copy, COPIER), true);
  assert.equal(holdsSealedFrom(copy, AUTHOR), false);
  assert.equal(holdsSealedFrom(card(), COPIER), false);
  const row = { id: "w2", creatorId: COPIER, schema: copy };
  const sent = redactSchemaFor(row, copy, COPIER, "edit");
  assert.equal(JSON.stringify(sent).includes("text-culprit"), false);
  assert.equal(byId(sent, "map").content, "text-map");
  // The author opening that copy reads their own text.
  assert.equal(redactSchemaFor(row, copy, AUTHOR, "edit"), copy);
});

test("saving a copy puts the kept text back and ignores edits to it", () => {
  const stored = sealCopy(card(), source);
  const sent = redactSchemaFor({ id: "w2", creatorId: COPIER, schema: stored }, stored, COPIER, "edit") as ReturnType<typeof card>;
  const edited = {
    ...sent,
    entries: sent.entries
      .filter((e) => e.id !== "ending")
      .map((e) => (e.id === "culprit" ? { ...e, content: "mine now", name: "renamed", enabled: false, position: 9, sealed: undefined } : e))
      .map((e) => (e.id === "map" ? { ...e, content: "new map" } : e)),
    entryFolders: [{ ...sent.entryFolders[0]!, name: "renamed folder" }],
  };
  const saved = restoreSealed(stored, edited, COPIER) as ReturnType<typeof card>;
  const culprit = byId(saved, "culprit");
  assert.equal(culprit.content, "text-culprit");
  assert.equal(culprit.name, "name-culprit");
  assert.deepEqual(culprit.sealed, { by: AUTHOR, from: "w1" });
  assert.equal(culprit.enabled, false);
  assert.equal(culprit.position, 9);
  assert.equal(byId(saved, "rules").content, "text-rules");
  assert.equal(byId(saved, "map").content, "new map");
  assert.equal(saved.entries.some((e) => e.id === "ending"), false);
  assert.equal(saved.entryFolders[0]!.name, "Core");
  assert.deepEqual((saved.entryFolders[0] as Record<string, unknown>).sealed, { by: AUTHOR, from: "w1" });
});

test("a deleted kept entry cannot be brought back blank, and a blank one cannot shed its mark", () => {
  const stored = sealCopy(card(), source);
  const sent = redactSchemaFor({ id: "w2", creatorId: COPIER, schema: stored }, stored, COPIER, "edit") as ReturnType<typeof card>;
  const withoutCulprit = { ...stored, entries: (stored.entries as Array<{ id: string }>).filter((e) => e.id !== "culprit") };
  const saved = restoreSealed(withoutCulprit, sent, COPIER) as ReturnType<typeof card>;
  assert.equal(saved.entries.some((e) => e.id === "culprit"), false);
  // History kept on the server arrives with its text and keeps the mark.
  const restored = restoreSealed(withoutCulprit, stored, COPIER);
  assert.deepEqual(byId(restored, "culprit").sealed, { by: AUTHOR, from: "w1" });
  assert.equal(byId(restored, "culprit").content, "text-culprit");
});

test("a copy of a copy keeps the first author's marks", () => {
  const first = sealCopy(card(), source);
  const second = sealCopy(first, { id: "w2", creatorId: COPIER, retained: { entryIds: ["map"], folderIds: [] } });
  assert.deepEqual(byId(second, "culprit").sealed, { by: AUTHOR, from: "w1" });
  assert.deepEqual(byId(second, "map").sealed, { by: COPIER, from: "w2" });
  const sent = redactSchemaFor({ id: "w3", creatorId: "third", schema: second }, second, "third", "edit");
  assert.equal(JSON.stringify(sent).includes("text-"), true);
  assert.equal(JSON.stringify(sent).includes("text-culprit"), false);
  assert.equal(JSON.stringify(sent).includes("text-map"), false);
});

test("the stored choice is cleaned on the way in", () => {
  assert.equal(parseRetained(null), null);
  assert.equal(parseRetained({ entryIds: [], folderIds: [] }), null);
  assert.deepEqual(parseRetained({ entryIds: ["a", "a", 3, ""], folderIds: ["f"] }), { entryIds: ["a"], folderIds: ["f"] });
});

// ── Variables, behaviours and the interface ──

import { COMPILED_FORMAT_VERSION, hashRootFiles } from "@yumina/shared";

const UI_SOURCE = `export default function App() {\n${"  // the author's secret interface\n".repeat(60)}  return <div>hi</div>;\n}\n`;
const uiRoot = () => {
  const files = { "index.tsx": UI_SOURCE };
  return { id: "root", name: "UI", entryFile: "index.tsx", files, updatedAt: "", compiled: { code: "return function App(){}", filesHash: hashRootFiles("index.tsx", files), compilerVersion: COMPILED_FORMAT_VERSION, minified: true } };
};
const richCard = () => ({
  ...card(),
  variables: [
    { id: "trust", name: "Trust", type: "number", defaultValue: 0, description: "secret-desc", behaviorRules: "secret-rules", updateHints: "secret-hints" },
    { id: "gold", name: "Gold", type: "number", defaultValue: 5, description: "open-desc" },
  ],
  reactions: [
    { id: "twist", name: "The twist", description: "secret-twist", when: { eventType: "turn:end", match: { a: 1 } }, conditions: [{ x: 1 }], conditionLogic: "all", then: [{ type: "inject-directive", content: "secret-directive" }], priority: 3, enabled: true, code: "secret-code()" },
    { id: "shop", name: "Shop", when: { eventType: "action" }, conditions: [], conditionLogic: "all", then: [], priority: 0, enabled: true },
  ],
  rules: [{ id: "old", name: "Old rule", trigger: { type: "variable-crossed", variableId: "trust" }, conditions: [], conditionLogic: "all", actions: [{ type: "x", text: "secret-rule-action" }], priority: 0, enabled: true }],
  rootComponent: uiRoot(),
  uiDoc: { secret: "secret-uidoc" },
});
type Rich = ReturnType<typeof richCard>;
const richSource = { id: "w1", creatorId: AUTHOR, retained: { entryIds: [], folderIds: [], variableIds: ["trust"], behaviorIds: ["twist", "old"], ui: true } };

test("the stored choice keeps variables, behaviours and the interface", () => {
  assert.deepEqual(parseRetained({ entryIds: [], folderIds: [], variableIds: ["v", "v"], behaviorIds: ["b"], ui: true }), { entryIds: [], folderIds: [], variableIds: ["v"], behaviorIds: ["b"], ui: true });
  assert.deepEqual(parseRetained({ entryIds: [], folderIds: [], ui: true }), { entryIds: [], folderIds: [], ui: true });
  assert.equal(parseRetained({ entryIds: [], folderIds: [], ui: "yes" }), null);
});

test("a player gets a kept variable without its AI text, and the interface as compiled code only", () => {
  const schema = richCard();
  const sent = redactSchemaFor({ ...richSource, schema }, schema, null, "play") as Rich;
  const trust = sent.variables.find((v) => v.id === "trust")!;
  assert.equal(trust.name, "Trust");
  assert.equal(trust.defaultValue, 0);
  assert.equal(trust.description, "");
  assert.equal((trust as Record<string, unknown>).behaviorRules, "");
  assert.equal(sent.variables.find((v) => v.id === "gold")!.description, "open-desc");
  assert.deepEqual(sent.rootComponent.files, {});
  assert.equal((sent.rootComponent.compiled as Record<string, unknown>).sourceOmitted, true);
  assert.equal(sent.rootComponent.compiled.code, "return function App(){}");
  assert.equal("uiDoc" in sent, false);
  // A player's browser runs behaviours, so they arrive whole.
  assert.equal(sent.reactions[0]!.code, "secret-code()");
  const text = JSON.stringify(sent);
  for (const secret of ["secret-desc", "secret-rules", "secret-hints", "secret interface", "secret-uidoc"]) assert.equal(text.includes(secret), false, secret);
  // Stored schema untouched.
  assert.equal(schema.rootComponent.files["index.tsx"], UI_SOURCE);
  // A stamp that is current but not minified (the editor's own) is not sent:
  // its code reads like the source.
  const plain = richCard();
  delete (plain.rootComponent.compiled as Record<string, unknown>).minified;
  const sentPlain = redactSchemaFor({ ...richSource, id: "w-plain", schema: plain }, plain, null, "play") as Rich;
  assert.deepEqual(sentPlain.rootComponent.files, {});
  assert.equal("compiled" in sentPlain.rootComponent, false);
  // Already sent source-omitted (card-code/source.ts) but not minified: dropped too.
  const omitted = richCard();
  omitted.rootComponent = { ...omitted.rootComponent, files: {}, compiled: { ...omitted.rootComponent.compiled, sourceOmitted: true, minified: false } } as unknown as Rich["rootComponent"];
  const sentOmitted = redactSchemaFor({ ...richSource, id: "w-omitted", schema: omitted }, omitted, null, "play") as Rich;
  assert.equal("compiled" in sentOmitted.rootComponent, false);
  const omittedMin = richCard();
  omittedMin.rootComponent = { ...omittedMin.rootComponent, files: {}, compiled: { ...omittedMin.rootComponent.compiled, sourceOmitted: true } } as unknown as Rich["rootComponent"];
  const sentMin = redactSchemaFor({ ...richSource, id: "w-omitted-min", schema: omittedMin }, omittedMin, null, "play") as Rich;
  assert.equal(sentMin.rootComponent.compiled.code, "return function App(){}");
});

test("an editor of a copy gets kept behaviours as locked shells", () => {
  const copy = sealCopy(richCard(), richSource) as Rich;
  assert.equal(holdsSealedFrom(copy, COPIER), true);
  const sent = redactSchemaFor({ id: "w2", creatorId: COPIER, schema: copy }, copy, COPIER, "edit") as Rich;
  const twist = sent.reactions.find((r) => r.id === "twist")! as Record<string, unknown>;
  assert.equal(twist.name, SEALED_NAME);
  assert.deepEqual(twist.then, []);
  assert.deepEqual(twist.when, { eventType: "turn:end" });
  assert.equal("code" in twist, false);
  assert.deepEqual(twist.sealed, { by: AUTHOR, from: "w1" });
  assert.equal(sent.reactions.find((r) => r.id === "shop")!.name, "Shop");
  const old = sent.rules[0]! as Record<string, unknown>;
  assert.deepEqual(old.trigger, { type: "variable-crossed" });
  assert.deepEqual(old.actions, []);
  const text = JSON.stringify(sent);
  for (const secret of ["secret-twist", "secret-directive", "secret-code", "secret-rule-action", "secret-desc", "secret interface", "secret-uidoc"]) assert.equal(text.includes(secret), false, secret);
  // The author opening that copy sees everything.
  assert.equal(redactSchemaFor({ id: "w2", creatorId: COPIER, schema: copy }, copy, AUTHOR, "edit"), copy);
});

test("a card that does not allow derivative works sends its interface minified once a minified copy exists", () => {
  const schema = richCard();
  const row = { id: "w-noderiv", creatorId: AUTHOR, allowEdit: false, schema };
  const sent = redactSchemaFor(row, schema, null, "play") as Rich;
  assert.deepEqual(sent.rootComponent.files, {});
  assert.equal(sent.rootComponent.compiled.minified, true);
  assert.equal(JSON.stringify(sent).includes("secret interface"), false);
  // Only the interface: entries and variables are sent as they are.
  assert.equal(byId(sent, "culprit").content, "text-culprit");
  assert.equal(sent.variables[0]!.description, "secret-desc");
  // The author and the card's team still get the source.
  assert.equal(redactSchemaFor(row, schema, AUTHOR, "play"), schema);
  assert.equal(redactSchemaFor({ ...row, team: true }, schema, COPIER, "play"), schema);
  // Already sent source-omitted with a minified copy: stays that way.
  const omitted = { ...schema, rootComponent: { ...schema.rootComponent, files: {}, compiled: { ...schema.rootComponent.compiled, sourceOmitted: true } } } as unknown as Rich;
  const again = redactSchemaFor(row, omitted, null, "play") as Rich;
  assert.deepEqual(again.rootComponent.files, {});
  assert.equal(again.rootComponent.compiled.minified, true);
});

test("a card that does not allow derivative works keeps its source until a minified copy of it exists", () => {
  for (const change of ["not minified", "stale"] as const) {
    const schema = richCard();
    if (change === "not minified") delete (schema.rootComponent.compiled as Record<string, unknown>).minified;
    else schema.rootComponent.compiled.filesHash = "old";
    const sent = redactSchemaFor({ id: `w-noderiv-${change}`, creatorId: AUTHOR, allowEdit: false, schema }, schema, null, "play");
    assert.equal(sent, schema, change);
  }
  const allowed = richCard();
  assert.equal(redactSchemaFor({ id: "w-allowed", creatorId: AUTHOR, allowEdit: true, schema: allowed }, allowed, null, "play"), allowed);
});

test("a gallery source the browser rewrites is kept once its copy was compiled after the same rewrite", () => {
  const gallery = `const KEY = "oncin:gallery:v2:";\nconst oswGalleryEmptyData = {};\nfunction oswNormalizeGalleryPayload(x) { return x; }\nfunction oswUseGalleryStore(api) {\n  return null;\n}\n${UI_SOURCE}`;
  const files = { "index.tsx": gallery };
  const stamp = { code: "return function App(){}", filesHash: hashRootFiles("index.tsx", files), compilerVersion: COMPILED_FORMAT_VERSION, minified: true };
  const plain = { ...richCard(), rootComponent: { ...uiRoot(), files, compiled: { ...stamp } } };
  const row = { id: "w-gallery", creatorId: AUTHOR, allowEdit: false };
  // A copy compiled from the stored source is not what the browser runs: the source stays.
  assert.equal(redactSchemaFor({ ...row, schema: plain }, plain, null, "play"), plain);
  const adapted = { ...richCard(), rootComponent: { ...uiRoot(), files, compiled: { ...stamp, galleryAdapted: true } } };
  const sent = redactSchemaFor({ ...row, schema: adapted }, adapted, null, "play") as Rich;
  assert.deepEqual(sent.rootComponent.files, {});
  assert.equal(JSON.stringify(sent).includes("secret interface"), false);
});

test("a kept interface with no current compiled copy goes out with neither; a tiny one is not kept", () => {
  const stale = richCard();
  stale.rootComponent.compiled.filesHash = "old";
  const sent = redactSchemaFor({ ...richSource, id: "w-stale", schema: stale }, stale, null, "play") as Rich;
  assert.deepEqual(sent.rootComponent.files, {});
  assert.equal("compiled" in sent.rootComponent, false);
  assert.ok((sent.rootComponent as { sealed?: unknown }).sealed);
  assert.equal(JSON.stringify(sent).includes("secret interface"), false);
  const tiny = richCard();
  const files = { "index.tsx": "export default () => <Chat />;" };
  tiny.rootComponent = { ...tiny.rootComponent, files, compiled: { ...tiny.rootComponent.compiled, filesHash: hashRootFiles("index.tsx", files) } };
  const sentTiny = redactSchemaFor({ ...richSource, id: "w-tiny", schema: tiny }, tiny, null, "play") as Rich;
  assert.equal(sentTiny.rootComponent.files["index.tsx"], files["index.tsx"]);
});

test("saving a copy puts back kept variables, behaviours and the interface", () => {
  const stored = sealCopy(richCard(), richSource) as Rich;
  const sent = redactSchemaFor({ id: "w2", creatorId: COPIER, schema: stored }, stored, COPIER, "edit") as Rich;
  const edited = {
    ...sent,
    variables: sent.variables.map((v) => (v.id === "trust" ? { ...v, name: "Faith", defaultValue: 10, description: "mine" } : v)),
    reactions: sent.reactions.map((r) => (r.id === "twist" ? { ...r, enabled: false, priority: 9, name: "renamed", then: [{ type: "x" }] } : r)),
    rules: [],
  };
  const saved = restoreSealed(stored, edited, COPIER) as Rich;
  const trust = saved.variables.find((v) => v.id === "trust")! as Record<string, unknown>;
  assert.equal(trust.name, "Faith");
  assert.equal(trust.defaultValue, 10);
  assert.equal(trust.description, "secret-desc");
  assert.equal(trust.behaviorRules, "secret-rules");
  const twist = saved.reactions.find((r) => r.id === "twist")! as Record<string, unknown>;
  assert.equal(twist.name, "The twist");
  assert.equal(twist.code, "secret-code()");
  assert.equal(twist.enabled, false);
  assert.equal(twist.priority, 9);
  assert.deepEqual((twist.then as unknown[])[0], { type: "inject-directive", content: "secret-directive" });
  // The owner deleted the kept rule: it stays deleted.
  assert.equal(saved.rules.length, 0);
  assert.equal(saved.rootComponent.files["index.tsx"], UI_SOURCE);
  assert.deepEqual(saved.uiDoc, { secret: "secret-uidoc" });
});

test("a copy's owner can remove the kept interface or replace it with their own", () => {
  const stored = sealCopy(richCard(), richSource) as Rich;
  const sent = redactSchemaFor({ id: "w2", creatorId: COPIER, schema: stored }, stored, COPIER, "edit") as Rich;
  const { rootComponent: _gone, ...withoutUi } = sent;
  const removed = restoreSealed(stored, withoutUi, COPIER) as Partial<Rich>;
  assert.equal(removed.rootComponent, undefined);
  const mine = { ...sent, rootComponent: { id: "root", name: "UI", entryFile: "index.tsx", files: { "index.tsx": "my own" }, updatedAt: "" } };
  const replaced = restoreSealed(stored, mine, COPIER) as Rich;
  assert.equal(replaced.rootComponent.files["index.tsx"], "my own");
  assert.equal((replaced.rootComponent as Record<string, unknown>).sealed, undefined);
});

test("a kept legacy rule the editor turned into a behaviour comes back whole", () => {
  const stored = sealCopy(richCard(), richSource) as Rich;
  const sent = redactSchemaFor({ id: "w2", creatorId: COPIER, schema: stored }, stored, COPIER, "edit") as Rich;
  // What the editor saves after converting rules (editableBehaviors + materializeBehaviors).
  const blankRule = sent.rules[0]! as Record<string, unknown>;
  const converted = { ...sent, rules: [], reactions: [...sent.reactions, { id: "old", name: blankRule.name, when: { eventType: "state:changed" }, conditions: [], conditionLogic: "all", then: [], priority: 0, enabled: false, sealed: blankRule.sealed }] };
  const saved = restoreSealed(stored, converted, COPIER) as Rich;
  assert.equal(saved.rules.length, 0);
  const old = saved.reactions.find((r) => r.id === "old")! as Record<string, unknown>;
  assert.equal(old.name, "Old rule");
  assert.equal(old.enabled, false);
  assert.equal(JSON.stringify(old.then).includes("secret-rule-action") || JSON.stringify(old).includes("variable-crossed"), true);
  assert.deepEqual(old.sealed, { by: AUTHOR, from: "w1" });
});

test("the Studio assistant is told a kept part cannot be written, instead of it vanishing on save", async () => {
  const { keptPartWrite } = await import("./studio-tools/tool-executor.js");
  const stored = sealCopy(richCard(), richSource) as Rich;
  const world = redactSchemaFor({ id: "w2", creatorId: COPIER, schema: stored }, stored, COPIER, "edit") as never;
  assert.match(keptPartWrite(world, "write_custom_ui", { id: "index.tsx", code: "x" }) ?? "", /interface code/);
  assert.ok(keptPartWrite(world, "write_behavior", { id: "old", name: "x" }));
  const varId = (stored.variables.find((v) => (v as { sealed?: unknown }).sealed) as { id: string }).id;
  assert.ok(keptPartWrite(world, "write_variable", { id: varId, behaviorRules: "x" }));
  assert.equal(keptPartWrite(world, "write_variable", { id: varId, defaultValue: 3 }), null);
  assert.equal(keptPartWrite(world, "write_entry", { id: "brand-new", content: "x" }), null);
});
