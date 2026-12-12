// ── AI media generation (ComfyUI workers) ────────────────────────────
// Shared between server (pricing enforcement, template validation) and app
// (generation panel). Prices are in mushies ($1 ≈ 1000 mushies) and are the
// single source of truth — the server must never trust a client-sent price.

export type GenerationKind = "image" | "video";

export interface GenerationTemplateInfo {
  id: string;
  kind: GenerationKind;
  /** Price in mushies, deducted on submit and refunded on failure. */
  priceMushies: number;
  /** Video templates animate a reference image (image-to-video). */
  requiresReferenceImage: boolean;
  /** Approximate output length for video templates. */
  durationSeconds?: number;
  /** Rough wall-clock expectation surfaced in the UI. */
  etaMinutes: number;
}

export const GENERATION_TEMPLATES: GenerationTemplateInfo[] = [
  {
    id: "image-smart", kind: "image", priceMushies: 60,
    requiresReferenceImage: false, etaMinutes: 1,
  },
  {
    id: "image-anime",
    kind: "image",
    priceMushies: 10,
    requiresReferenceImage: false,
    etaMinutes: 1,
  },
  {
    id: "video-text",
    kind: "video",
    priceMushies: 40,
    requiresReferenceImage: false,
    durationSeconds: 4,
    etaMinutes: 2,
  },
  {
    id: "video-fast",
    kind: "video",
    priceMushies: 40,
    requiresReferenceImage: true,
    durationSeconds: 5,
    etaMinutes: 2,
  },
  {
    id: "video-hq",
    kind: "video",
    priceMushies: 170,
    requiresReferenceImage: true,
    durationSeconds: 5,
    etaMinutes: 8,
  },  {
    // The video lane: price, wait and inputs depend on the chosen model
    // (constants/video-models.ts). The three drafts above stay closed.
    id: "video",
    kind: "video",
    priceMushies: 0,
    requiresReferenceImage: false,
    etaMinutes: 2,
  },
];

export function getGenerationTemplate(id: string): GenerationTemplateInfo | undefined {
  return GENERATION_TEMPLATES.find((t) => t.id === id);
}

/** Public submission allowlist. Historical video jobs remain readable. */
export const ENABLED_GENERATION_TEMPLATES = GENERATION_TEMPLATES.filter((t) => t.kind === "image" || t.id === "video");
export function getEnabledGenerationTemplate(id: string): GenerationTemplateInfo | undefined {
  return ENABLED_GENERATION_TEMPLATES.find((t) => t.id === id);
}

/** Jobs in "queued"/"running" per user — the real concurrency throttle. */
export const MAX_ACTIVE_GENERATION_JOBS = 2;

/** A picture's description. Raised from 2000 on 2026-11-19: about 1% of prod pictures hit the old cap, and
 *  none of the long ones that failed was refused for length (all were moderation). */
export const MAX_GENERATION_PROMPT_LENGTH = 5000;
/** A clip's description stays at 2000: Kling's API caps a prompt at 2500, Runway at 1000. */
export const MAX_VIDEO_PROMPT_LENGTH = 2000;

/** The model a creator gets without choosing one, and what the Studio assistant
 *  falls back to. Seedream Lite is the cheapest by a wide margin and holds up
 *  across ordinary illustration work, so it stays the default; the sizes it
 *  cannot render are shown in the picker as unavailable rather than hidden, so
 *  a creator who wants a 512px icon is told which way to go instead of never
 *  learning the option exists. */
export const SMART_IMAGE_MODEL = "bytedance-seed/seedream-5-0-lite";

/** The model a picture edited from a reference (立绘差分: her outfit, face, what she holds, where she
 *  stands) opens on, where the creator has not picked one. In a four-step chained edit of our own portraits
 *  (2026-11-20) Seedream 5.5 kept the face, the line art and every untouched pixel best of six models;
 *  Seedream 5.0 Lite, the text-to-image default, redrew the face and oversaturated a little more each step. */
export const SMART_IMAGE_EDIT_MODEL = "bytedance-seed/seedream-5-5";

/** Every aspect ratio any of our models accepts. The UI shows the intersection
 *  with the selected model's own list, never this union, because a provider
 *  rejects a ratio it does not know. Ordered for display: squares and the
 *  familiar photo/screen shapes first, letterbox strips last. */
export const SMART_IMAGE_ASPECTS = [
  "1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "4:5", "5:4",
  "21:9", "9:21", "2:1", "1:2", "4:1", "1:4", "8:1", "1:8",
] as const;
export type SmartImageAspect = typeof SMART_IMAGE_ASPECTS[number];

/** Output size tiers, smallest first. `512` is the only sub-1K option any
 *  provider exposes and the one creators asked for: card icons and avatars do
 *  not want a 2K render they then have to shrink themselves. */
export const SMART_IMAGE_RESOLUTIONS = ["512", "1K", "2K", "4K"] as const;
export type SmartImageResolution = typeof SMART_IMAGE_RESOLUTIONS[number];

/** Balance-check estimate only; the real charge is reconciled from the
 *  provider's reported cost (billingMode "openrouter-actual-v1").
 *
 *  `estimatedCostUsd` is the 2K price. Token-priced models (the Gemini pair)
 *  really do cost more at 4K, so the reservation scales UP for that tier and
 *  never scales down: over-reserving briefly is harmless, under-reserving lets
 *  a run start that the wallet cannot cover.
 *
 *  `aspectRatios` / `resolutions` mirror OpenRouter's per-model
 *  `supported_parameters`, read from /api/v1/images/models (2026-09-19, the
 *  2026-10-08 additions on that day), and for the models only Comfy Router
 *  serves, each provider's own schema. Every entry drew a real picture through
 *  our client before it was listed. smart-image-capabilities.test.mjs re-checks
 *  the OpenRouter ones against that endpoint. */
export const SMART_IMAGE_4K_COST_FACTOR = 1.5;

/** A picture costs the creator the provider's price × this, like a clip (VIDEO_PARTNER_MARKUP) and a tool
 *  (MEDIA_TOOL_MARKUP). Set here, not read from model_prices: the image rows there are inactive (they are not chat
 *  models), so their 1.2 never applied and pictures were sold at cost until 2026-11-18. */
export const SMART_IMAGE_MARKUP = 1.2;

export const SMART_IMAGE_MODELS = [
  // ── Seedream (ByteDance) ──
  { id: "bytedance-seed/seedream-5-0-flash", key: "seedreamFlash", family: "seedream", name: "Seedream 5.0 Flash", estimatedCostUsd: 0.018, resolution: "2K", quality: undefined, supportsSeed: true, supportsReference: true,
    resolutions: ["1K", "2K"],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "4:5", "5:4", "21:9", "9:21", "2:1", "1:2"] },
  { id: SMART_IMAGE_MODEL, key: "seedreamLite", family: "seedream", name: "Seedream 5.0 Lite", estimatedCostUsd: 0.035, resolution: "2K", quality: undefined, supportsSeed: true, supportsReference: true,
    resolutions: ["2K", "4K"],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "4:5", "5:4", "21:9", "9:21", "2:1", "1:2"] },
  // 5.5 (2026-10-28) goes to OpenRouter first ($0.035 at 2K plus $0.008 an input picture, 2026-11-20), with
  // Comfy Router as the fallback ($0.05-0.06 there). It draws a real alpha channel when the prompt asks for a
  // transparent background (PNG out).
  { id: "bytedance-seed/seedream-5-5", key: "seedream55", family: "seedream", name: "Seedream 5.5", estimatedCostUsd: 0.05, resolution: "2K", quality: undefined, supportsSeed: true, supportsReference: true,
    resolutions: ["1K", "2K"],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "4:5", "5:4", "21:9", "9:21", "2:1", "1:2"] },
  { id: "bytedance-seed/seedream-5-0-pro", key: "seedreamPro", family: "seedream", name: "Seedream 5.0 Pro", estimatedCostUsd: 0.093, resolution: "2K", quality: undefined, supportsSeed: true, supportsReference: true,
    resolutions: ["1K", "2K"],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "4:5", "5:4", "21:9", "9:21", "2:1", "1:2"] },
  // ── Nano Banana (Google). 2.1 succeeded 2 on 2026-10-06; 2 stays for its 512 tier until Google retires it.
  //    3 (2026-12-08): an edit stays where the picture has it (eyes and mouths drawn on a face moved 0.1 px at
  //    most, Seedream 5.0 Flash up to 3.5) and it cuts the background out when asked ($0.064 a 2K edit). ──
  { id: "google/gemini-nano-banana-3", key: "nanoBanana3", family: "nanoBanana", name: "Nano Banana 3", estimatedCostUsd: 0.07, resolution: "2K", quality: undefined, supportsSeed: false, supportsReference: true,
    resolutions: ["1K", "2K", "4K"],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "4:5", "5:4", "21:9", "4:1", "1:4", "8:1", "1:8"] },
  { id: "google/gemini-nano-banana-2.1", key: "nanoBanana21", family: "nanoBanana", name: "Nano Banana 2.1", estimatedCostUsd: 0.07, resolution: "2K", quality: undefined, supportsSeed: false, supportsReference: true,
    resolutions: ["1K", "2K", "4K"],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "4:5", "5:4", "21:9", "4:1", "1:4", "8:1", "1:8"] },
  { id: "google/gemini-3.1-flash-image", key: "nanoBanana2", family: "nanoBanana", name: "Nano Banana 2", estimatedCostUsd: 0.14, resolution: "2K", quality: undefined, supportsSeed: false, supportsReference: true,
    resolutions: ["512", "1K", "2K", "4K"],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "4:5", "5:4", "21:9", "4:1", "1:4", "8:1", "1:8"] },
  { id: "google/gemini-3-pro-image", key: "nanoBananaPro", family: "nanoBanana", name: "Nano Banana Pro", estimatedCostUsd: 0.24, resolution: "2K", quality: undefined, supportsSeed: false, supportsReference: true,
    resolutions: ["1K", "2K", "4K"],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "4:5", "5:4", "21:9"] },
  // ── GPT Image (OpenAI). No resolution knob: these are sized by `quality`.
  //    2.5's tiers sit one step below 2's, so Flare runs xhigh and Sunburst max. 2.6 (2026-11-04) replaced
  //    2.5 on 2026-11-22: same token prices, Flare about half again as fast. ──
  { id: "openai/gpt-image-2.6-flare", key: "gptImage26Flare", family: "gptImage", name: "GPT Image 2.6 Flare", estimatedCostUsd: 0.075, resolution: undefined, quality: "xhigh", supportsSeed: false, supportsReference: true,
    resolutions: [],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "21:9"] },
  { id: "openai/gpt-image-2.6-sunburst", key: "gptImage26Sunburst", family: "gptImage", name: "GPT Image 2.6 Sunburst", estimatedCostUsd: 0.17, resolution: undefined, quality: "max", supportsSeed: false, supportsReference: true,
    resolutions: [],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "21:9"] },
  { id: "openai/gpt-image-2", key: "gptImage2", family: "gptImage", name: "GPT Image 2", estimatedCostUsd: 0.45, resolution: undefined, quality: "high", supportsSeed: false, supportsReference: true,
    resolutions: [],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "21:9"] },
  // ── FLUX (Black Forest Labs). FLUX 3 at 4K is $0.61 an image, so it stops at 2K. ──
  { id: "black-forest-labs/flux.2-pro", key: "flux2Pro", family: "flux", name: "FLUX.2 Pro", estimatedCostUsd: 0.045, resolution: undefined, quality: undefined, supportsSeed: true, supportsReference: true,
    resolutions: [],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "21:9"] },
  { id: "black-forest-labs/flux.2-max", key: "flux2Max", family: "flux", name: "FLUX.2 Max", estimatedCostUsd: 0.1, resolution: undefined, quality: undefined, supportsSeed: true, supportsReference: true,
    resolutions: [],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "21:9"] },
  { id: "black-forest-labs/flux-3-image", key: "flux3", family: "flux", name: "FLUX 3", estimatedCostUsd: 0.1, resolution: "2K", quality: undefined, supportsSeed: false, supportsReference: true,
    resolutions: ["1K", "2K"],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "4:5", "5:4", "21:9", "9:21", "2:1", "1:2"] },
  // ── Qwen Image (Alibaba) ──
  { id: "qwen/qwen-image-3", key: "qwenImage3", family: "qwenImage", name: "Qwen Image 3", estimatedCostUsd: 0.03, resolution: "2K", quality: undefined, supportsSeed: true, supportsReference: true,
    resolutions: ["1K", "2K"],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "4:5", "5:4", "2:1", "1:2", "4:1", "1:4"] },
  { id: "qwen/qwen-image-3-pro", key: "qwenImage3Pro", family: "qwenImage", name: "Qwen Image 3 Pro", estimatedCostUsd: 0.075, resolution: "2K", quality: undefined, supportsSeed: true, supportsReference: true,
    resolutions: ["1K", "2K"],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "4:5", "5:4", "2:1", "1:2", "4:1", "1:4"] },
  // ── Grok Imagine (xAI). The plain model is served by Comfy Router only. ──
  { id: "xai/grok-imagine-image", key: "grokImagine", family: "grokImagine", name: "Grok Imagine", estimatedCostUsd: 0.02, resolution: "2K", quality: undefined, supportsSeed: false, supportsReference: false,
    resolutions: ["1K", "2K"],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "2:1", "1:2"] },
  { id: "x-ai/grok-imagine-image-2.0", key: "grokImagine2", family: "grokImagine", name: "Grok Imagine 2.0", estimatedCostUsd: 0.08, resolution: "2K", quality: "medium", supportsSeed: false, supportsReference: true,
    resolutions: ["1K", "2K"],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "2:1", "1:2"] },
  // ── Served by Comfy Router only: Kling, Luma, Ideogram, Wan ──
  { id: "kling/kling-image-o1", key: "klingO1", family: "kling", name: "Kling Image O1", estimatedCostUsd: 0.028, resolution: undefined, quality: undefined, supportsSeed: false, supportsReference: true,
    resolutions: [],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "21:9"] },
  { id: "luma_2/uni-1", key: "lumaUni1", family: "luma", name: "Luma Uni-1", estimatedCostUsd: 0.043, resolution: undefined, quality: undefined, supportsSeed: false, supportsReference: true,
    resolutions: [],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "21:9", "2:1", "1:2"] },
  { id: "luma_2/uni-1-max", key: "lumaUni1Max", family: "luma", name: "Luma Uni-1 Max", estimatedCostUsd: 0.103, resolution: undefined, quality: undefined, supportsSeed: false, supportsReference: true,
    resolutions: [],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "21:9", "2:1", "1:2"] },
  // 4.6 (2026-11-18) replaced 4.5: same body and the same 18.1 credits on Router, a true local edit from a reference.
  { id: "ideogram/ideogram-4-6", key: "ideogram46", family: "ideogram", name: "Ideogram 4.6", estimatedCostUsd: 0.086, resolution: undefined, quality: undefined, supportsSeed: true, supportsReference: true,
    resolutions: [],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "4:5", "5:4", "2:1", "1:2"] },
  { id: "wan/wan2.5-t2i-preview", key: "wan25", family: "wan", name: "Wan 2.5", estimatedCostUsd: 0.03, resolution: undefined, quality: undefined, supportsSeed: true, supportsReference: false,
    resolutions: [],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "4:5", "5:4", "21:9", "9:21", "2:1", "1:2", "4:1", "1:4"] },
  // ── Recraft, Krea, Microsoft MAI, Tencent Hunyuan ──
  { id: "recraft/recraft-v4.1", key: "recraft41", family: "recraft", name: "Recraft V4.1", estimatedCostUsd: 0.035, resolution: undefined, quality: undefined, supportsSeed: false, supportsReference: false,
    resolutions: [],
    aspectRatios: ["1:1", "4:3", "3:4", "16:9", "9:16"] },
  { id: "krea/krea-2-medium-turbo", key: "krea2Turbo", family: "krea", name: "Krea 2 Turbo", estimatedCostUsd: 0.015, resolution: "1K", quality: undefined, supportsSeed: true, supportsReference: false,
    resolutions: ["1K"],
    aspectRatios: ["1:1", "4:3", "3:2", "2:3", "16:9", "9:16", "4:5"] },
  { id: "krea/krea-2-medium", key: "krea2Medium", family: "krea", name: "Krea 2 Medium", estimatedCostUsd: 0.03, resolution: "1K", quality: undefined, supportsSeed: true, supportsReference: false,
    resolutions: ["1K"],
    aspectRatios: ["1:1", "4:3", "3:2", "2:3", "16:9", "9:16", "4:5"] },
  { id: "krea/krea-2-large", key: "krea2Large", family: "krea", name: "Krea 2 Large", estimatedCostUsd: 0.06, resolution: "1K", quality: undefined, supportsSeed: true, supportsReference: false,
    resolutions: ["1K"],
    aspectRatios: ["1:1", "4:3", "3:2", "2:3", "16:9", "9:16", "4:5"] },
  { id: "microsoft/mai-image-2.6", key: "maiImage26", family: "mai", name: "MAI-Image 2.6", estimatedCostUsd: 0.035, resolution: undefined, quality: undefined, supportsSeed: false, supportsReference: true,
    resolutions: [],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16"] },
  // MiniMax H3 Image was taken down 2026-11-22: OpenRouter now serves it only with the caller's own MiniMax
  // key ("the Minimax endpoint is BYOK-only", 404), its last good run was 11-20, and 14 of 19 runs that week
  // were content-filtered.
  { id: "tencent/hy-image-v3.5-preview", key: "hunyuan35", family: "hunyuan", name: "HunyuanImage 3.5", estimatedCostUsd: 0.025, resolution: "2K", quality: undefined, supportsSeed: true, supportsReference: true,
    resolutions: ["1K", "2K"],
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "4:5", "5:4", "2:1", "1:2", "4:1", "1:4"] },
] as const;
export type SmartImageFamily = typeof SMART_IMAGE_MODELS[number]["family"];
/** Families in picker order; each family's versions follow in SMART_IMAGE_MODELS order, cheapest first. */
/** Brand names are not translated: a creator looks for "FLUX", not a gloss of it.
 *  The image page's family cards and the public Atelier pages both read this. */
export const SMART_IMAGE_FAMILY_INFO: Record<SmartImageFamily, { name: string; maker: string }> = {
  seedream: { name: "Seedream", maker: "ByteDance" },
  nanoBanana: { name: "Nano Banana", maker: "Google" },
  gptImage: { name: "GPT Image", maker: "OpenAI" },
  flux: { name: "FLUX", maker: "Black Forest Labs" },
  qwenImage: { name: "Qwen Image", maker: "Alibaba" },
  grokImagine: { name: "Grok Imagine", maker: "xAI" },
  kling: { name: "Kling", maker: "Kuaishou" },
  luma: { name: "Luma", maker: "Luma AI" },
  ideogram: { name: "Ideogram", maker: "Ideogram" },
  wan: { name: "Wan", maker: "Alibaba" },
  recraft: { name: "Recraft", maker: "Recraft" },
  krea: { name: "Krea", maker: "Krea" },
  mai: { name: "MAI-Image", maker: "Microsoft" },
  hunyuan: { name: "HunyuanImage", maker: "Tencent" },
};

export const SMART_IMAGE_FAMILIES = [...new Set(SMART_IMAGE_MODELS.map(model => model.family))] as SmartImageFamily[];
export type SmartImageModelId = typeof SMART_IMAGE_MODELS[number]["id"];
export const SMART_IMAGE_MODEL_IDS = SMART_IMAGE_MODELS.map(model => model.id) as [SmartImageModelId, ...SmartImageModelId[]];
/** Ids of models a newer version replaced: a saved draft, a history item's "again", an older recipe or an
 *  outside AI may still name them, and each is read as its replacement. */
export const SMART_IMAGE_MODEL_ALIASES: Readonly<Record<string, SmartImageModelId>> = {
  "ideogram/ideogram-4-5": "ideogram/ideogram-4-6",
  "openai/gpt-image-2.5-flare": "openai/gpt-image-2.6-flare",
  "openai/gpt-image-2.5-sunburst": "openai/gpt-image-2.6-sunburst",
};
/** Taken down from the pickers because they mostly fail (why, with the numbers; a model few use stays listed), like VideoModelSpec.retired: kept in SMART_IMAGE_MODELS so
 *  past pictures still name their model, never offered again. A saved draft, an "again", a recipe or an outside AI
 *  that still names one is drawn with `replacedBy` (priced as that model). Prod numbers are all-time runs to
 *  2026-11-27, cancelled runs left out. */
export const RETIRED_SMART_IMAGE_MODELS: Readonly<Partial<Record<SmartImageModelId, { why: string; replacedBy: SmartImageModelId }>>> = {
  "black-forest-labs/flux.2-pro": { why: "2026-11-27: 35 of 43 runs refused by Black Forest Labs' content filter (81%)", replacedBy: "black-forest-labs/flux-3-image" },
  "microsoft/mai-image-2.6": { why: "2026-11-27: 22 of 26 runs refused by Azure's content filter (85%)", replacedBy: "tencent/hy-image-v3.5-preview" },
  "xai/grok-imagine-image": { why: "2026-11-27: 20 of 27 runs refused by the content filter (74%); Grok Imagine 2.0 stays", replacedBy: "x-ai/grok-imagine-image-2.0" },
  "wan/wan2.5-t2i-preview": { why: "2026-11-27: 11 of 16 runs failed (69%), mostly the content filter; 7 runs in 30 days", replacedBy: "tencent/hy-image-v3.5-preview" },
  "luma_2/uni-1": { why: "2026-11-27: 12 of 21 runs failed (57%, 8 of the last 10); Uni-1 Max stays", replacedBy: "luma_2/uni-1-max" },
};
/** Taken down from the pickers (see RETIRED_SMART_IMAGE_MODELS). */
export function smartImageRetired(id: string | undefined): boolean {
  return id !== undefined && canonicalSmartImageModelId(id) in RETIRED_SMART_IMAGE_MODELS;
}
/** The model a request naming `id` is drawn with: a replaced id's replacement, a retired model's stand-in. */
export function smartImageServedModelId<T extends string | undefined>(id: T): T | SmartImageModelId {
  const canonical = canonicalSmartImageModelId(id);
  return canonical !== undefined && canonical in RETIRED_SMART_IMAGE_MODELS
    ? RETIRED_SMART_IMAGE_MODELS[canonical as SmartImageModelId]!.replacedBy : canonical;
}
/** The id as it is listed today (a replaced model's id becomes its replacement's); anything else unchanged. */
export function canonicalSmartImageModelId<T extends string | undefined>(id: T): T | SmartImageModelId {
  return id !== undefined && id in SMART_IMAGE_MODEL_ALIASES ? SMART_IMAGE_MODEL_ALIASES[id]! : id;
}
export function getSmartImageModel(id: string = SMART_IMAGE_MODEL) {
  const wanted = canonicalSmartImageModelId(id);
  return SMART_IMAGE_MODELS.find(model => model.id === wanted);
}

/** Reference pictures a model is sent at most, where more than one: OpenRouter's image API takes a list
 *  (`input_references`), and these families keep a face across several (a character's portrait plus her
 *  outfits and expressions). Every other model that takes a reference takes one; Comfy Router, which serves some
 *  models only and catches some of OpenRouter's refusals, is sent the first. */
const SMART_IMAGE_MULTI_REFERENCES: Partial<Record<string, number>> = {
  "bytedance-seed/seedream-5-0-flash": 4, "bytedance-seed/seedream-5-0-lite": 4, "bytedance-seed/seedream-5-0-pro": 4,
  "bytedance-seed/seedream-5-5": 4,
  "google/gemini-nano-banana-3": 4, "google/gemini-nano-banana-2.1": 4, "google/gemini-3.1-flash-image": 4, "google/gemini-3-pro-image": 4,
  "openai/gpt-image-2.6-flare": 4, "openai/gpt-image-2.6-sunburst": 4, "openai/gpt-image-2": 4,
  "black-forest-labs/flux.2-pro": 4, "black-forest-labs/flux.2-max": 4,
};

/** How many reference pictures this model takes: 0 when none, 1 for most, up to 4 for the families above. */
export function smartImageMaxReferences(id: string): number {
  const model = getSmartImageModel(id);
  if (!model?.supportsReference) return 0;
  return SMART_IMAGE_MULTI_REFERENCES[model.id] ?? 1;
}

/** The ratios/sizes this model really accepts, in SMART_IMAGE_ASPECTS display
 *  order. Both the picker and the server's validation read this, so an option
 *  a creator can see is always an option the provider will take. */
export function getSmartImageCapabilities(id: string = SMART_IMAGE_MODEL): {
  aspectRatios: SmartImageAspect[];
  resolutions: SmartImageResolution[];
} {
  const model = getSmartImageModel(id) ?? getSmartImageModel(SMART_IMAGE_MODEL)!;
  return {
    aspectRatios: SMART_IMAGE_ASPECTS.filter(ratio => (model.aspectRatios as readonly string[]).includes(ratio)),
    resolutions: SMART_IMAGE_RESOLUTIONS.filter(size => (model.resolutions as readonly string[]).includes(size)),
  };
}

/** Pick the size to send. Falls back to the model's own default whenever the
 *  request names one this model cannot do — a stored recipe, an older draft, or
 *  a model switch that left a 512 selection behind on a model without it. */
export function resolveSmartImageResolution(id: string | undefined, requested: string | undefined): string | undefined {
  const model = getSmartImageModel(id) ?? getSmartImageModel(SMART_IMAGE_MODEL)!;
  if (requested && (model.resolutions as readonly string[]).includes(requested)) return requested;
  return model.resolution;
}

export function resolveSmartImageAspect(id: string | undefined, requested: string | undefined): SmartImageAspect {
  const { aspectRatios } = getSmartImageCapabilities(id);
  if (requested && (aspectRatios as string[]).includes(requested)) return requested as SmartImageAspect;
  return (aspectRatios[0] ?? "1:1") as SmartImageAspect;
}

export type SmartImageParams = {
  billing?: "actual-v1";
  model?: SmartImageModelId;
  aspectRatio: SmartImageAspect;
  /** Output size tier. Absent means "this model's default", which is what every
   *  job created before the picker existed carries. */
  resolution?: SmartImageResolution;
  batchSize: number;
  seed?: number;
  /** 表情全套: also land each panel of the sheet as its own picture (server grid-split.ts). */
  split?: "grid";
};

export type GenerationJobStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled";

// ── Advanced mode (image template) ──────────────────────────────────

export const IMAGE_SAMPLERS = [
  "euler_ancestral",
  "res_multistep",
  "euler",
  "dpmpp_2m",
  "dpmpp_2m_sde",
  "dpmpp_sde",
  "er_sde",
] as const;
export type ImageSampler = (typeof IMAGE_SAMPLERS)[number];

/** SDXL-native resolutions — arbitrary sizes degrade quality and cost. */
export const IMAGE_ASPECTS = [
  { id: "portrait", width: 832, height: 1216 },
  { id: "landscape", width: 1216, height: 832 },
  { id: "square", width: 1024, height: 1024 },
  { id: "wide", width: 1344, height: 768 },
  { id: "tall", width: 768, height: 1344 },
] as const;

export const ADVANCED_LIMITS = {
  // Z-Image Turbo (写实) runs at 9 steps.
  stepsMin: 4,
  stepsMax: 40,
  cfgMin: 1,
  cfgMax: 12,
  maxLoras: 3,
  loraWeightMin: 0,
  loraWeightMax: 1.5,
  maxNegativeLength: 1000,
  /** Images per submit — one worker run, one model load, N samples. */
  batchMin: 1,
  batchMax: 4,
} as const;

/** Video length options, in seconds (the model samples a frame count). */
export const VIDEO_DURATIONS = [3, 5, 8] as const;
export type VideoDuration = (typeof VIDEO_DURATIONS)[number];

export const VIDEO_ADVANCED_LIMITS = {
  stepsMin: 15,
  stepsMax: 40,
  cfgMin: 1,
  cfgMax: 8,
  maxNegativeLength: 1000,
} as const;

/**
 * Video price scales with duration and steps off each template's baseline
 * (the listed price covers the default 5s recipe).
 */
export function computeVideoPrice(opts: {
  basePrice: number;
  durationSeconds: number;
  steps: number;
  baseSteps: number;
}): number {
  const scale =
    (opts.durationSeconds / 5) * (opts.steps / Math.max(opts.baseSteps, 1));
  return Math.max(Math.ceil(opts.basePrice * Math.max(scale, 0.5)), 5);
}

export const LORA_PRICE_MUSHIES = 2;
/**
 * A custom base model has to be read off the network volume and swapped into
 * VRAM before sampling begins — minutes of billed GPU time the pixels×steps
 * term knows nothing about, and each distinct checkpoint evicts the previous
 * one from the worker's cache. Priced for that load, not for the sampling.
 */
export const CUSTOM_CHECKPOINT_PRICE_MUSHIES = 60;
/** Library files this large can register as checkpoints; smaller = LoRA. */
export const MAX_MODEL_FILE_BYTES = 8 * 1024 * 1024 * 1024;

/**
 * Dynamic image price: the base 10-mushie price covers the default recipe
 * (832×1216 @ 28 steps); cost scales with pixels × steps, plus flat add-ons
 * for LoRAs (small load overhead) and custom checkpoints (large load
 * overhead). The SERVER is the source of truth — the client only previews.
 */
export function computeImagePrice(opts: {
  width: number;
  height: number;
  steps: number;
  loraCount: number;
  customCheckpoint: boolean;
  batchSize?: number;
}): number {
  const referencePixelSteps = 832 * 1216 * 28;
  const scale = (opts.width * opts.height * opts.steps) / referencePixelSteps;
  const base = Math.min(Math.max(Math.ceil(10 * Math.max(scale, 0.6)), 6), 60);
  // Extra images in a batch reuse the loaded model, so they cost less than a
  // fresh run — the sampling is the only part that repeats.
  const batch = Math.max(1, Math.min(opts.batchSize ?? 1, ADVANCED_LIMITS.batchMax));
  const sampling = base * (1 + (batch - 1) * 0.8);
  return (
    Math.ceil(sampling) +
    opts.loraCount * LORA_PRICE_MUSHIES +
    (opts.customCheckpoint ? CUSTOM_CHECKPOINT_PRICE_MUSHIES : 0)
  );
}

// ── Platform styles (multi-checkpoint image generation) ─────────────
// Each style maps to a base model baked into the warm Comfy deployment's
// build (and imported by the shared pool from `sourceUri` when it overflows
// there). A style with a `family` is a second base model under that
// family's card (动漫 · 经典 / 新番): same card, a variant switch.
export type PlatformStyleArch = "sdxl" | "zimage" | "anima";

export interface PlatformStyleInfo {
  slug: string;
  /** Worker-side model filename: a checkpoint (sdxl) or a diffusion model (zimage). */
  checkpointFilename: string;
  /** "zimage" = Z-Image Turbo, "anima" = Anima: each with its own text
   *  encoder and VAE, no SDXL LoRAs. */
  arch?: PlatformStyleArch;
  /** Variant of another style's card (that style's slug). */
  family?: string;
  /** Prompt dialect the enhance layer should emit. */
  dialect: "danbooru" | "prose";
  /** Added to the image price — covers the checkpoint swap's GPU load time. */
  surchargeMushies: number;
  defaultNegative: string;
  /** Tags placed before the creator's words (a style made from a general base). */
  promptPrefix?: string;
  recommended: { steps: number; cfg: number; sampler: ImageSampler; scheduler?: string };
  /** Where the shared Comfy pool imports the file from. */
  sourceUri?: string;
  /** Civitai model id (license audit trail). */
  civitaiModelId?: number;
  /** Offered only when the server lists it (IMAGE_OPT_IN_STYLES): its file
   *  ships in a newer deployment build than the one serving traffic. */
  optIn?: boolean;
}

// Anima's model card negative, plus the sheets and panels it falls into on a lone "1girl, solo".
const ANIMA_NEGATIVE = "worst quality, low quality, artist name, blurry, jpeg artifacts, chromatic aberration, multiple views, character sheet, reference sheet, split screen, comic";

export const PLATFORM_STYLES: PlatformStyleInfo[] = [
  {
    slug: "anime",
    checkpointFilename: "animagine-xl-4.0.safetensors",
    dialect: "danbooru",
    surchargeMushies: 0,
    defaultNegative: "",
    recommended: { steps: 28, cfg: 5.5, sampler: "euler_ancestral" },
    sourceUri: "https://huggingface.co/cagliostrolab/animagine-xl-4.0/resolve/main/animagine-xl-4.0.safetensors",
  },
  {
    // 动漫 · 新番: an Illustrious model trained through mid-2026 characters.
    slug: "anime-new",
    family: "anime",
    checkpointFilename: "plat_anime_raehoshi11.safetensors",
    dialect: "danbooru",
    surchargeMushies: 10,
    defaultNegative: "bad quality, worst quality, jpeg artifacts, sketch, bad anatomy, signature, watermark",
    promptPrefix: "masterpiece, best quality, very aesthetic, absurdres",
    recommended: { steps: 28, cfg: 6, sampler: "euler_ancestral" },
    sourceUri: "https://civitai.com/api/download/models/3141506",
    civitaiModelId: 846917, // Raehoshi illust XL v11.0
  },
  {
    // 动漫 · 剧情: Z-Anime (a Z-Image finetune, Apache-2.0). Reads plain
    // sentences: actions, several people, signs and scenery come out as
    // written, where the SDXL styles drop them (bench 2026-10-07). Explicit
    // content comes out toned down; NSFW 动漫 stays the explicit style.
    slug: "anime-story",
    family: "anime",
    checkpointFilename: "z-anime-distill-8step-fp8.safetensors",
    arch: "zimage",
    dialect: "prose",
    surchargeMushies: 10,
    defaultNegative: "",
    recommended: { steps: 8, cfg: 1, sampler: "euler_ancestral", scheduler: "beta" },
    sourceUri: "https://huggingface.co/SeeSee21/Z-Anime/resolve/main/diffusion_models/z-anime-distill-8step-fp8.safetensors",
    optIn: true,
  },
  {
    // 动漫 · Anima: CircleStone's anime DiT (commercial use through Comfy's
    // agreement with its creator). Tags and sentences both; groups, actions
    // and scenery as written (bench 2026-10-10).
    slug: "anime-anima",
    family: "anime",
    checkpointFilename: "anima-aesthetic-v1.1.safetensors",
    arch: "anima",
    dialect: "danbooru",
    surchargeMushies: 10,
    defaultNegative: ANIMA_NEGATIVE,
    promptPrefix: "masterpiece, best quality, newest",
    recommended: { steps: 30, cfg: 4, sampler: "er_sde", scheduler: "simple" },
    sourceUri: "https://huggingface.co/circlestone-labs/Anima/resolve/main/split_files/diffusion_models/anima-aesthetic-v1.1.safetensors",
    optIn: true,
  },
  {
    slug: "nsfw-anime",
    checkpointFilename: "plat_nsfw_anime.safetensors",
    dialect: "danbooru",
    surchargeMushies: 10,
    defaultNegative: "worst quality, bad quality, sketch, jpeg artifacts, signature",
    recommended: { steps: 28, cfg: 6, sampler: "euler_ancestral" },
    sourceUri: "https://civitai.com/api/download/models/2883731",
    civitaiModelId: 827184, // WAI-NSFW-illustrious-SDXL
  },
  {
    // NSFW 动漫 · Anima: the same model with its "nsfw" safety tag up front.
    slug: "nsfw-anima",
    family: "nsfw-anime",
    checkpointFilename: "anima-aesthetic-v1.1.safetensors",
    arch: "anima",
    dialect: "danbooru",
    surchargeMushies: 10,
    defaultNegative: ANIMA_NEGATIVE,
    promptPrefix: "masterpiece, best quality, newest, nsfw",
    recommended: { steps: 30, cfg: 4, sampler: "er_sde", scheduler: "simple" },
    sourceUri: "https://huggingface.co/circlestone-labs/Anima/resolve/main/split_files/diffusion_models/anima-aesthetic-v1.1.safetensors",
    optIn: true,
  },
  {
    slug: "realistic",
    checkpointFilename: "z_image_turbo_bf16.safetensors",
    arch: "zimage",
    dialect: "prose",
    surchargeMushies: 10,
    defaultNegative: "",
    recommended: { steps: 9, cfg: 1, sampler: "res_multistep", scheduler: "simple" },
    sourceUri: "https://huggingface.co/Comfy-Org/z_image_turbo/resolve/main/split_files/diffusion_models/z_image_turbo_bf16.safetensors",
  },
  {
    // 写实 XL: CyberRealistic XL v10 (Civitai allows Rent and Sell, checked 2026-12-04). Photoreal SDXL,
    // so creators' SDXL LoRAs still load and story illustrations can draw on it; reads sentences and tags.
    slug: "realistic-xl",
    checkpointFilename: "CyberRealisticXLPlay_V10.0_FP16.safetensors",
    dialect: "prose",
    surchargeMushies: 10,
    defaultNegative: "anime, cartoon, illustration, drawing, painting, 3d render, cgi, doll, plastic skin, deformed, worst quality, low quality, blurry, watermark, text",
    promptPrefix: "photograph, realistic",
    recommended: { steps: 30, cfg: 4, sampler: "dpmpp_2m_sde", scheduler: "karras" },
    sourceUri: "https://civitai.com/api/download/models/2840768?type=Model&format=SafeTensor&fp=fp16",
    civitaiModelId: 312530, // CyberRealistic XL v10.0
  },
  {
    slug: "semireal",
    checkpointFilename: "plat_semireal_pd10.safetensors",
    dialect: "danbooru",
    surchargeMushies: 10,
    defaultNegative: "worst quality, low quality, watermark",
    promptPrefix: "masterpiece, best quality",
    recommended: { steps: 28, cfg: 6, sampler: "euler_ancestral" },
    sourceUri: "https://civitai.com/api/download/models/3187704",
    civitaiModelId: 24350, // PerfectDeliberate v10
  },
  {
    // RouWei (Illustrious retrain) steered with guofeng tags: ink-wash anime.
    slug: "guofeng",
    checkpointFilename: "rouwei_v080Epsilon.safetensors",
    dialect: "danbooru",
    surchargeMushies: 10,
    defaultNegative: "worst quality, low quality, watermark",
    promptPrefix: "masterpiece, best quality, chinese style, chinese clothes, ink wash painting",
    recommended: { steps: 28, cfg: 5, sampler: "euler_ancestral" },
    sourceUri: "https://civitai.com/api/download/models/1832460",
    civitaiModelId: 950531, // RouWei 0.8 epsilon
  },
  {
    slug: "western",
    checkpointFilename: "plat_western_arthemy3.safetensors",
    dialect: "danbooru",
    surchargeMushies: 10,
    defaultNegative: "sketch, lowres, low quality, worst quality, 3D, greyscale",
    promptPrefix: "best quality, absurdres",
    recommended: { steps: 30, cfg: 5, sampler: "euler_ancestral", scheduler: "karras" },
    sourceUri: "https://civitai.com/api/download/models/2715424",
    civitaiModelId: 2241572, // Arthemy Western Art v3.0
  },
];

/** The cards: one per family, variants folded under their family. */
export function platformStyleFamilies(styles: readonly PlatformStyleInfo[] = PLATFORM_STYLES): { family: string; styles: PlatformStyleInfo[] }[] {
  const families: { family: string; styles: PlatformStyleInfo[] }[] = [];
  for (const style of styles) {
    const key = style.family ?? style.slug;
    const existing = families.find((f) => f.family === key);
    if (existing) existing.styles.push(style); else families.push({ family: key, styles: [style] });
  }
  return families;
}

// ── Image quality (标准 / 高清 / 4K) ─────────────────────────────────
// 高清 redraws a 1.5x upscale at low denoise (the base model adds the detail
// the first pass had no pixels for); 4K then restores to 2x of that with
// SeedVR2 7B sharp (one diffusion step, no prompt, faithful to the picture).
export const IMAGE_QUALITIES = ["standard", "hd", "4k"] as const;
export type ImageQuality = (typeof IMAGE_QUALITIES)[number];
export const IMAGE_QUALITY_SPECS: Record<ImageQuality, { scale: number; surchargeMushies: number; extraSeconds: number }> = {
  standard: { scale: 1, surchargeMushies: 0, extraSeconds: 0 },
  // Measured on the warm deployment (2026-10-04, RTX Pro 6000, 832x1216 base):
  // standard ≈7 s, 高清 ≈+4 s, 4K ≈+13 s; priced at ~1 mushie per GPU second.
  hd: { scale: 1.5, surchargeMushies: 5, extraSeconds: 5 },
  "4k": { scale: 3, surchargeMushies: 15, extraSeconds: 15 },
};
/** Output size for a base size at a quality (multiples of 8). */
export function imageQualitySize(width: number, height: number, quality: ImageQuality): { width: number; height: number } {
  const k = IMAGE_QUALITY_SPECS[quality].scale;
  const r8 = (n: number) => Math.round((n * k) / 8) * 8;
  return { width: r8(width), height: r8(height) };
}

export function getPlatformStyle(slug: string): PlatformStyleInfo | undefined {
  return PLATFORM_STYLES.find((s) => s.slug === slug);
}

export type ImageAspectId = (typeof IMAGE_ASPECTS)[number]["id"];

/** The recipe a platform base model runs at when nobody tunes it: the style's
 *  recommended steps/cfg/sampler at one SDXL-native size. This is what the
 *  creator's own 自定义生图 page starts from after picking a base model, and
 *  what the Studio assistant submits on the creator's behalf. */
export function platformStyleRecipe(slug: string, aspectId: string, batchSize = 1) {
  const style = getPlatformStyle(slug) ?? PLATFORM_STYLES[0]!;
  const aspect = IMAGE_ASPECTS.find((a) => a.id === aspectId) ?? IMAGE_ASPECTS[0];
  return {
    width: aspect.width,
    height: aspect.height,
    steps: style.recommended.steps,
    cfg: style.recommended.cfg,
    sampler: style.recommended.sampler,
    batchSize: Math.max(ADVANCED_LIMITS.batchMin, Math.min(ADVANCED_LIMITS.batchMax, Math.round(batchSize) || 1)),
  };
}

/** Price of that recipe: computeImagePrice plus the base model's swap
 *  surcharge — the same sum POST /generation/jobs charges for it. */
export function platformStylePrice(slug: string, aspectId: string, batchSize = 1): number {
  const style = getPlatformStyle(slug) ?? PLATFORM_STYLES[0]!;
  const recipe = platformStyleRecipe(slug, aspectId, batchSize);
  return computeImagePrice({ ...recipe, loraCount: 0, customCheckpoint: false }) + style.surchargeMushies;
}

// ── Job failure codes ────────────────────────────────────────────────
//
// Stable machine-readable reasons written to generation_jobs.error_code and
// returned to the client, which localizes them (library ns,
// generation.errors.<CODE>). error_message stays the raw English/provider
// diagnostic for logs and admin — never the primary user-facing string.

export const GENERATION_ERROR_CODES = [
  /** Hard 30-min ceiling hit (cold start + queue + render). */
  "TIMED_OUT",
  /** The server running the job shut down (a deploy) before the image returned. */
  "INTERRUPTED",
  /** Row inserted but the provider submit never happened (crash window). */
  "NEVER_STARTED",
  /** Worker finished without producing any output files. */
  "NO_OUTPUT",
  /** Outputs existed but persisting them to storage failed. */
  "STORE_FAILED",
  "PROVIDER_BUSY",
  "PROVIDER_CREDITS",
  "PROVIDER_UNAVAILABLE",
  "PROVIDER_REQUEST",
  /** A proxy in front of the model gave up waiting (Cloudflare 522/524, 504). */
  "PROVIDER_TIMEOUT",
  /** The model answered 4xx with a reason we do not recognise. Not our crash. */
  "PROVIDER_REJECTED",
  "CONTENT_FILTERED",
  "BILLING_UNAVAILABLE",
  "INSUFFICIENT_CREDITS",
  "PRICING_UPDATED",
  "GENERATION_BUSY",
  "GENERATION_BUDGET",
  /** One creator's own share of a lane's daily provider budget is used up (the lane still runs for others). */
  "GENERATION_USER_BUDGET",
  "REFERENCE_NOT_FOUND",
  "REFERENCE_FORMAT",
  "REFERENCE_TOO_LARGE",
  "REFERENCE_DIMENSIONS",
  "REFERENCE_UNAVAILABLE",
  /** A reference video we cannot read as video (or any picture at all). */
  "REFERENCE_VIDEO_FORMAT",
  /** A reference video shorter than the 2 s a model can follow. */
  "REFERENCE_VIDEO_LENGTH",
  /** The output would exceed the user's asset storage allowance. */
  "STORAGE_LIMIT",
  /** Job succeeded but its outputs could no longer be retrieved. */
  "OUTPUT_LOST",
  /** Worker/ComfyUI raised an execution error. */
  "WORKER_ERROR",
  /** Worker ran out of GPU memory. */
  "WORKER_OOM",
  /** A model file the workflow needs is missing on the worker volume. */
  "MODEL_MISSING",
  /** Submit failed on the provider side (no endpoint accepted the job). */
  "SUBMIT_FAILED",
  /** Cancelled by the user. */
  "CANCELLED",
  /** A live character's picture has the eyes drawn shut: nothing to blink or look with (open eyes can be drawn on it). */
  "PICTURE_EYES_CLOSED",
  /** Anything else. */
  "INTERNAL",
] as const;

export type GenerationErrorCode = (typeof GENERATION_ERROR_CODES)[number];

/** Classify a raw worker/provider error string into a stable code. */
export function classifyWorkerError(raw: string | undefined | null): GenerationErrorCode {
  if (!raw) return "WORKER_ERROR";
  const text = raw.toLowerCase();
  if (/out of memory|cuda oom|allocation on device|oom/.test(text)) return "WORKER_OOM";
  if (
    /(checkpoint|lora|model|safetensors|unet|vae|clip|text encoder)[^.]{0,60}(not found|does not exist|missing|no such file)/.test(text) ||
    /value not in list.*ckpt_name|invalid.*ckpt_name/.test(text)
  )
    return "MODEL_MISSING";
  if (/timed? ?out/.test(text)) return "TIMED_OUT";
  return "WORKER_ERROR";
}

// ── img2img ──────────────────────────────────────────────────────────

/** Denoise strength: low = keep the reference, high = loose reinterpretation. */
export const DENOISE_MIN = 0.3;
export const DENOISE_MAX = 0.95;
export const DENOISE_DEFAULT = 0.7;

/** Snap a source image's aspect to the closest SDXL-native resolution. */
export function closestAspect(width: number, height: number) {
  const ratio = width / Math.max(height, 1);
  return IMAGE_ASPECTS.reduce((best, a) =>
    Math.abs(a.width / a.height - ratio) < Math.abs(best.width / best.height - ratio) ? a : best,
  );
}

/** Saved prompt recipes per user. */
export const MAX_GENERATION_PRESETS = 50;
