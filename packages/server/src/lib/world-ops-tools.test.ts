import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorldDefinition } from "@yumina/engine";
import { ACCOUNT_OPS } from "./account-ops.js";
import { executeAnalyzeTokenCost, executeValidateWorld } from "./studio-tools/tool-executor.js";
import { outsideCorePrompt } from "./studio-tools/system-prompt.js";
import { CARD_FREE_OPS, WORLD_OPS, isWorldOp, overview, worldOpKind } from "./world-ops.js";

test("an outside AI gets the unified workbench library: elements, recipes, and view_asset", () => {
  for (const name of ["list_elements", "create_element", "list_recipes", "use_recipe", "view_asset"]) {
    assert.ok(WORLD_OPS.some((t) => t.function.name === name), name);
    assert.ok(CARD_FREE_OPS.has(name), `${name} works with or without a card`);
  }
  assert.equal(worldOpKind("list_elements"), "read");
  assert.equal(worldOpKind("list_recipes"), "read");
  assert.equal(worldOpKind("view_asset"), "read");
  assert.equal(worldOpKind("create_element"), "run", "it writes the creator's library: not read-only");
  assert.equal(worldOpKind("use_recipe"), "run");

  // Legacy single-image & duplicate job tools are retired from MCP listings (unified under generate_images + wait_jobs),
  // while legacy execution names still resolve in isWorldOp for older callers.
  for (const retired of ["generate_image", "get_media_job", "list_skills", "use_skill"]) {
    assert.ok(!WORLD_OPS.some((t) => t.function.name === retired), `${retired} should not clutter WORLD_OPS`);
    assert.ok(isWorldOp(retired), `${retired} remains accepted as a backwards-compatible execution alias`);
  }
});

test("account ops support language on create_card, search/limit on list_my_cards, and delete_draft_card", () => {
  const createCard = ACCOUNT_OPS.find((t) => t.function.name === "create_card")!;
  const createProps = (createCard.function.parameters as { properties: Record<string, unknown> }).properties;
  assert.ok("language" in createProps);

  const listCards = ACCOUNT_OPS.find((t) => t.function.name === "list_my_cards")!;
  const listProps = (listCards.function.parameters as { properties: Record<string, unknown> }).properties;
  assert.ok("query" in listProps && "limit" in listProps);

  const deleteDraft = ACCOUNT_OPS.find((t) => t.function.name === "delete_draft_card");
  assert.ok(deleteDraft, "delete_draft_card is offered to account callers");

  const updateSettings = WORLD_OPS.find((t) => t.function.name === "update_settings")!;
  const settingsProps = (updateSettings.function.parameters as { properties: Record<string, unknown> }).properties;
  for (const field of ["language", "tags", "ageRating", "targetAudience", "announcement", "approxTime"]) {
    assert.ok(field in settingsProps, `update_settings exposes ${field}`);
  }
});

test("an outside AI gets the free behavior check, as a read", () => {
  assert.ok(WORLD_OPS.some((t) => t.function.name === "simulate_behaviors"));
  assert.equal(worldOpKind("simulate_behaviors"), "read");
});

test("an outside AI's playtest rule and core prompt match the unified MCP tool surface", () => {
  const description = WORLD_OPS.find((t) => t.function.name === "playtest")!.function.description;
  assert.match(description, /say how many moves you will play before you do/);
  assert.doesNotMatch(description, /job the creator started/);
  assert.match(description, /simulate_behaviors, which is free/);

  const core = outsideCorePrompt();
  assert.match(core, /generate_images/);
  assert.match(core, /wait_jobs/);
  assert.doesNotMatch(core, /call get_media_job/);
});

test("get_world overview marks greetings as openings, surfaces audio/sceneImages/uiDoc/customSlots, and analyze_token_cost excludes greetings", () => {
  const world = {
    id: "w1",
    version: "2.0.0",
    name: "Test Card",
    description: "Hook",
    entries: [
      { id: "g1", name: "Opening 1", content: "A".repeat(4000), role: "greeting", section: "system-presets", alwaysSend: true, enabled: true, position: 0, keywords: [], conditions: [], conditionLogic: "all" },
      { id: "c1", name: "Heroine", content: "Core persona", role: "character", section: "system-presets", alwaysSend: true, enabled: true, position: 1, portrait: "@asset:11111111-1111-1111-1111-111111111111", keywords: [], conditions: [], conditionLogic: "all" },
      { id: "d1", name: "Off Entry", content: "Hidden", role: "system", section: "system-presets", alwaysSend: true, enabled: false, position: 2, keywords: [], conditions: [], conditionLogic: "all" },
    ],
    variables: [
      { id: "gold", name: "Gold", type: "number", defaultValue: 10, aiAccess: "read" },
    ],
    rules: [],
    reactions: [
      { id: "slot-beh", name: "Custom Slot", custom: true, enabled: true, priority: 0, when: { eventType: "action:fired" }, conditions: [], conditionLogic: "all", then: [] },
    ],
    audioTracks: [{ id: "bgm1", name: "Rain", type: "bgm", url: "@asset:22222222-2222-2222-2222-222222222222", aiNote: "quiet rain" }],
    sceneImages: [{ id: "cg1", name: "Arrival", url: "", scene: "When arriving" }],
    worldbooks: [
      { id: "judge-ai", name: "Judge", activation: { mode: "always" }, station: { kind: "custom", takes: "move" } },
    ],
    components: [],
    customUI: [],
    uiDoc: {
      version: 1,
      entryPageId: "page-1",
      surface: "chat",
      pages: [{ id: "page-1", name: "Main", elements: [] }],
      base: {
        file: "base.tsx",
        groups: [{ id: "g-theme", label: "Theme", knobs: [{ id: "accent", label: "Accent", kind: "color", value: "#ffaa00" }] }],
      },
    },
    rootComponent: {
      id: "rc",
      name: "Root",
      entryFile: "index.tsx",
      generatedFrom: "uiDoc",
      files: { "index.tsx": "export default function App(){ return null; }", "base.tsx": "export function Base(){ return null; }" },
    },
    settings: {},
  } as unknown as WorldDefinition;

  const dir = overview(world, { language: "zh", siblings: [] }, { status: "draft", thumbnailUrl: "worlds/w1/thumb", language: "zh", tags: ["奇幻"], ageRating: "sensitive" });
  assert.equal(dir.hasCover, true);
  assert.equal(dir.language, "zh");
  assert.deepEqual(dir.tags, ["奇幻"]);
  assert.equal(dir.entries.find((e) => e.id === "g1")?.sent, "opening");
  assert.equal(dir.entries.find((e) => e.id === "d1")?.sent, "disabled");
  assert.equal(dir.entries.find((e) => e.id === "c1")?.portrait, "@asset:11111111-1111-1111-1111-111111111111");
  assert.equal(dir.audioTracks?.length, 1);
  assert.equal(dir.sceneImages?.length, 1);
  assert.ok(dir.uiDoc);
  assert.equal(dir.uiKnobs?.[0]?.knobs[0]?.id, "accent");
  assert.ok(dir.interface?.compiledFromUiDoc?.includes("index.tsx"));
  assert.equal(dir.customSlots?.ais?.[0]?.id, "judge-ai");
  assert.equal(dir.customSlots?.behaviors?.[0]?.id, "slot-beh");

  const cost = executeAnalyzeTokenCost(world);
  assert.ok(cost.alwaysSendTokens < 20, `greeting must not inflate alwaysSendTokens (got ${cost.alwaysSendTokens})`);

  const validation = executeValidateWorld(world);
  assert.equal(validation.issues.find((i) => i.code === "variable-no-behavior-rules"), undefined, "aiAccess='read' variable needs no behaviorRules");
});
