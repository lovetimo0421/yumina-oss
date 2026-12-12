import assert from "node:assert/strict";
import test from "node:test";
import { env } from "../env.js";
import { baseKeyOfStyle, chooseBase, illustrationBases, readBaseKey, sdxlRecipe } from "./bases.js";
import { buildTurnWorkflow, turnRoute, type TurnPrompt } from "./illustrate.js";

type Node = { class_type: string; inputs: Record<string, unknown> };
const KEYS = ["PER_TURN_IMAGE_ANIMA_MODEL", "PER_TURN_IMAGE_ANIMA_DETAILED_MODEL", "PER_TURN_IMAGE_VIVID_CHECKPOINT", "PER_TURN_IMAGE_SDXL_BASES", "PER_TURN_IMAGE_EDIT_MODEL"] as const;

function withBases(run: () => void, extra: Partial<Record<(typeof KEYS)[number], string>> = {}) {
  const saved = Object.fromEntries(KEYS.map((k) => [k, env[k]]));
  Object.assign(env, {
    PER_TURN_IMAGE_ANIMA_MODEL: "anima-turbo.safetensors", PER_TURN_IMAGE_ANIMA_DETAILED_MODEL: "anima-full.safetensors",
    PER_TURN_IMAGE_VIVID_CHECKPOINT: "wai.safetensors", PER_TURN_IMAGE_SDXL_BASES: "anime-new, semireal, anime-anima, nope",
    PER_TURN_IMAGE_EDIT_MODEL: "", ...extra,
  });
  try { run(); } finally { Object.assign(env, saved); }
}

test("bases: Anima first, then vivid, then the SDXL platform styles that read tags", () => withBases(() => {
  assert.deepEqual(illustrationBases().map((b) => `${b.key}/${b.family}`),
    ["turbo/anima", "detailed/anima", "vivid/sdxl", "plat:anime-new/sdxl", "plat:semireal/sdxl"]);
  // anime-anima is an Anima-arch style, "nope" isn't one: neither is offered.
  assert.equal(readBaseKey("plat:anime-anima"), undefined);
  assert.equal(readBaseKey("plat:nope"), undefined);
  assert.equal(baseKeyOfStyle("default"), undefined);
  assert.equal(baseKeyOfStyle("vivid"), "vivid");
}));

test("chooseBase: the player's pick for the card wins, even against the card's LoRAs", () => withBases(() => {
  assert.deepEqual(chooseBase({ pick: "plat:semireal", mine: "detailed", card: "turbo", cardLoraFamilies: ["anima"] }), { base: { key: "plat:semireal", family: "sdxl" } });
}));

test("chooseBase: the player's default gives way to the card's LoRAs of another family, and says so", () => withBases(() => {
  assert.deepEqual(chooseBase({ mine: "vivid", cardLoraFamilies: ["anima"] }), { base: { key: "turbo", family: "anima" }, why: "card-lora" });
  assert.deepEqual(chooseBase({ mine: "vivid", card: "detailed", cardLoraFamilies: ["anima"] }), { base: { key: "detailed", family: "anima" }, why: "card-lora" });
  // Same family: the player's default stands over the card's base.
  assert.deepEqual(chooseBase({ mine: "plat:anime-new", card: "vivid", cardLoraFamilies: ["sdxl"] }), { base: { key: "plat:anime-new", family: "sdxl" } });
  // No LoRAs on the card: the player's default stands.
  assert.deepEqual(chooseBase({ mine: "vivid", card: "turbo", cardLoraFamilies: [] }), { base: { key: "vivid", family: "sdxl" } });
}));

test("chooseBase: no choice anywhere is the card's base, else Turbo; an SDXL-only card without a base draws on SDXL", () => withBases(() => {
  assert.equal(chooseBase({ card: "plat:anime-new", cardLoraFamilies: [] }).base.key, "plat:anime-new");
  assert.equal(chooseBase({ cardLoraFamilies: [] }).base.key, "turbo");
  assert.equal(chooseBase({ cardLoraFamilies: ["sdxl"] }).base.key, "vivid");
  // A retired key reads as no choice.
  assert.equal(chooseBase({ pick: "plat:gone", card: "turbo", cardLoraFamilies: [] }).base.key, "turbo");
}));

test("an SDXL base draws on its checkpoint with its LoRAs, any head count; vivid keeps groups on Anima", () => withBases(() => {
  const recipe = sdxlRecipe("plat:anime-new")!;
  const prompt: TurnPrompt = { scene: "masterpiece, 2girls, park", bodies: [], sdxl: recipe,
    loras: [{ modelId: "m1", file: "sdxl_style.safetensors", weight: 0.8, trigger: "stl" }], styleTrigger: "stl" };
  assert.equal(turnRoute(prompt), "sdxl");
  const g = buildTurnWorkflow(prompt, 1, "worst quality") as Record<string, Node>;
  assert.equal(g.ckpt!.inputs.ckpt_name, recipe.checkpoint);
  assert.equal(g.lora0!.class_type, "LoraLoader");
  assert.equal(g.lora0!.inputs.lora_name, "sdxl_style.safetensors");
  assert.match(String(g.pos!.inputs.text), /stl/);
  assert.equal(g.ks!.inputs.steps, recipe.steps);
  // Vivid draws one person only: a group without LoRAs goes to Anima.
  assert.equal(turnRoute({ scene: "2girls, park", bodies: [], sdxl: sdxlRecipe("vivid")! }), "anima");
  assert.equal(turnRoute({ scene: "1girl, park", bodies: [], sdxl: sdxlRecipe("vivid")! }), "sdxl");
}));

test("an SDXL LoRA prompt that names a minor is never drawn", () => withBases(() => {
  const prompt: TurnPrompt = { scene: "1girl, child, park", bodies: [], sdxl: sdxlRecipe("plat:anime-new")!,
    loras: [{ modelId: "m1", file: "x.safetensors", weight: 0.8, trigger: "" }] };
  assert.throws(() => buildTurnWorkflow(prompt, 1, ""), /minor/);
}));
