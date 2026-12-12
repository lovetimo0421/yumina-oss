import { listLorasResult } from "./studio-tools/loras.js";
import { withOwnedLiveVoices } from "./studio-tools/live-character-voice.js";
import { withInlineAssetsSaved } from "./inline-asset-upload.js";
import { and, eq } from "drizzle-orm";
import {
  describeConcept,
  extractAiCallsFromFiles,
  isContinuityEnabled,
  isContinuityOwned,
  migrateWorldDefinition,
  resolveStation,
  type Reaction,
  type WorldDefinition,
} from "@yumina/engine";
import { readOwn } from "../db/index.js";
import { worlds } from "../db/schema.js";
import { canEditWorldSql, UpdateInReviewError } from "./world-collaborators.js";
import type { ToolDefinition } from "./llm/types.js";
import { resolveWorkingSchema } from "./pending-edit.js";
import { getSkillContent } from "./studio-skills/index.js";
import { outsideCorePrompt } from "./studio-tools/system-prompt.js";
import { loadAssetCatalog } from "./studio-tools/asset-catalog.js";
import {
  MAX_ASSET_IMAGE_BYTES,
  MAX_VIEW_PER_CALL,
  loadOwnedAssetCandidates,
  parseAssetRef,
} from "./studio-tools/asset-vision.js";
import { listVoicesForAssistant } from "./tts/assistant-voices.js";
import { parseToolArgs } from "./studio-tools/parse-tool-args.js";
import { refusalNote, resolvePlaytestModel, runPlaytest } from "./studio-tools/playtest-runner.js";
import {
  executeAnalyzeTokenCost,
  executeApplyChanges,
  executeGrepWorld,
  executeReadEntities,
  executeValidateWorld,
  toolCallsToSchemaChanges,
} from "./studio-tools/tool-executor.js";
import { STUDIO_TOOLS } from "./studio-tools/tools.js";
import { executeReadUiDoc, uiDocOwnedFiles } from "./studio-tools/ui-doc-tools.js";
import { publishWorldEvent } from "./world-events.js";
import { PLAYTEST_TURNS_PER_HOUR, snapshotBeforeOutsideWrite, takePlaytestTurns } from "./outside-ai-guards.js";
import { writeStudioStep } from "./world-versioning.js";
import { LIST_MEDIA_TOOLS, RUN_MEDIA_TOOL, runGenerateImage, runMediaToolForOutsideAi } from "./outside-ai-media.js";
import { SET_COVER, runSetCover } from "./outside-ai-cover.js";
import { mediaToolsEnabled } from "./generation/media-tools.js";
import { WORKBENCH_LIBRARY_OPS, runCreateElement, runListElements, runListSkills, runUseSkill } from "./workbench/outside-ai.js";
import { listMediaToolsResult } from "./studio-tools/media-tool-defs.js";
import { mediaJobResult } from "./studio-tools/media-tool-proposal.js";
import { SCREENSHOT_UI, isScreenshotEnabled, runScreenshot } from "./outside-ai-screenshot.js";
import { stickyNotes } from "./studio-tools/sticky-notes.js";
import { INSTALLED_PACKS_INSTRUCTION, installedPacks } from "./studio-tools/installed-packs.js";
import { VARIANT_TOOL_NAMES, listLanguageVariants, resolveVariant, variantArg, variantKey, variantLabel, withVariantParam, type LanguageVariants } from "./studio-tools/language-variants.js";
import { executeSimulateBehaviors } from "./studio-tools/simulate-behaviors.js";
import { executeCheckRules } from "./rules-check/run.js";
import { TRANSLATE_CARD_DEFINITION, TRANSLATE_CARD_TOOL_NAME } from "./studio-tools/translate-card-def.js";
import { runTranslateCardTool } from "./card-translate-job.js";
import { getObjectBufferLimited, isS3Configured } from "../lib/s3.js";
import { callRoute, creator } from "./mcp/in-process.js";
import { normalizeWorldLanguage } from "./world-language.js";

/**
 * World ops — one set of operations on a card, for any AI that is not ours.
 *
 * These ARE the Studio assistant's tools: the same names, schemas and
 * executor, so an outside agent and the in-editor assistant cannot drift
 * apart. Served by /api/agent/v1 as REST and as a remote MCP server. Writes go
 * through the same save path as the assistant's (a published card's edit is
 * held, a concurrent editor save is merged), and every write is pushed to the
 * open editor.
 */

/** Read-only overview — the assistant gets this as its system prompt; an
 *  outside agent asks for it first. */
const GET_WORLD: ToolDefinition = {
  type: "function",
  function: {
    name: "get_world",
    description:
      "Start here. The card's directory: metadata (language, cover, tags, rating), every entry, variable, behavior, situation (worldbook), audio track, scene image, uiDoc/knobs, custom slots and interface files, plus sticky notes and concept boards. Read an item in full with read_entities; learn how Yumina cards are written with load_skill.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
};

const VIEW_ASSET: ToolDefinition = {
  type: "function",
  function: {
    name: "view_asset",
    description:
      `Look at 1-${MAX_VIEW_PER_CALL} picture assets (@asset:<id>) from the creator's library or this card so you can see what a character portrait, background or cover actually looks like. Free.`,
    parameters: {
      type: "object",
      properties: {
        assets: {
          type: "array",
          items: { type: "string" },
          description: `1-${MAX_VIEW_PER_CALL} @asset:<id> references from get_world, list_assets, browse_library or the creator's message.`,
        },
      },
      required: ["assets"],
      additionalProperties: false,
    },
  },
};

/** The assistant's load_skill says the core skills are already in its prompt;
 *  an outside agent has none of them, and a long skill must come in pages
 *  that fit a tool result (Claude Code caps one at ~25k tokens). */
const SKILL_NAMES = ["core", "entries", "variables", "rules", "tsx", "tsx-3d", "tsx-voice", "tsx-social", "front-ui", "world-design", "lore", "audio", "slim", "ui-doc", "multiplayer", "play-settings"];
const SKILL_PAGE_CHARS = 24_000;
/** Tools a skill may name that only the Studio assistant has (it talks to the creator in Studio). */
const STUDIO_ONLY_TOOLS = ["ask_user", "propose_job"];
const LOAD_SKILL: ToolDefinition = {
  type: "function",
  function: {
    name: "load_skill",
    description:
      "How Yumina cards are written (authoring manuals — not media recipes, which are list_recipes / use_recipe). Load core once before your first write in a conversation (how to plan, write and check a card), and a kind's skill before writing that kind of thing: entries (lore & characters), variables, rules (behaviors), tsx (the card's interface code), tsx-3d (3D scenes and models), tsx-voice (microphone, spoken lines, voices, live calls), tsx-social (leaderboards, player creations), front-ui (interface design), world-design (structuring a whole card), lore, audio, ui-doc (editing a card's ready-made interface: parts, knobs, openings), play-settings (a frontend's Settings button and navigation), slim (cutting what a card sends every turn), multiplayer (friends playing the card together: story rooms, turn-based rules files, realtime games the server runs, check_rules). Long skills come in pages: the first page says how many; ask for the next with page.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", enum: SKILL_NAMES },
        page: { type: "number", description: "1-based page, default 1." },
      },
      required: ["name"],
    },
  },
};

const SET_CARD_NAME: ToolDefinition = {
  type: "function",
  function: {
    name: "set_card_name",
    description: "Rename the card (the title players see).",
    parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
};

/** Split a skill at its "## " headings into pages of at most SKILL_PAGE_CHARS. */
function skillPages(content: string): string[] {
  const parts = content.split(/\n(?=## )/);
  const pages: string[] = [];
  let cur = "";
  for (const part of parts) {
    const piece = cur ? "\n" + part : part;
    if (cur && cur.length + piece.length > SKILL_PAGE_CHARS) { pages.push(cur); cur = part; } else cur += piece;
  }
  if (cur) pages.push(cur);
  // A single section longer than a page is cut at the page size.
  return pages.flatMap((p) => {
    const out: string[] = [];
    for (let i = 0; i < p.length; i += SKILL_PAGE_CHARS) out.push(p.slice(i, i + SKILL_PAGE_CHARS));
    return out;
  });
}

const PICKED_READS = ["read_entities", "grep_world", "load_skill", "list_assets", "list_voices", "list_loras", "read_ui_doc", "validate_world", "analyze_token_cost", "simulate_behaviors", "check_rules"];
const PICKED_WRITES = [
  "write_entry", "write_variable", "write_behavior", "write_worldbook", "write_custom_ui", "edit_custom_ui",
  "edit_ui_doc", "set_ui_knobs", "write_ui_knob_groups", "write_audio", "write_scene_image", "update_settings",
  "write_lore_binding", "write_note", "sketch_concept", "delete_entities",
];
const byName = new Map(STUDIO_TOOLS.map((t) => [t.function.name, t]));

/** Tools whose new things get an id minted when the caller gives none: the
 *  schema an outside agent sees must not demand one (MCP validates it). */
const ID_MINTED = new Set(["write_entry", "write_variable", "write_behavior", "write_worldbook"]);
function idOptional(tool: ToolDefinition): ToolDefinition {
  if (!ID_MINTED.has(tool.function.name)) return tool;
  const params = tool.function.parameters as { required?: string[] };
  if (!params.required?.includes("id")) return tool;
  return { ...tool, function: { ...tool.function, parameters: { ...params, required: params.required.filter((r) => r !== "id") } } };
}

const CARD_META_KEYS = ["language", "tags", "ageRating", "targetAudience", "announcement", "approxTime"] as const;

/** Extend update_settings for outside AIs so creators can also ask the AI to fill pre-publish Hub metadata
 *  (language, tags, age rating, target audience, creator announcement, estimated play time) without publishing. */
function outsideUpdateSettings(tool: ToolDefinition): ToolDefinition {
  if (tool.function.name !== "update_settings") return tool;
  const params = tool.function.parameters as { properties?: Record<string, unknown>; required?: string[] };
  return {
    ...tool,
    function: {
      ...tool.function,
      description:
        tool.function.description +
        " Also sets pre-publish card listing fields (`language`, `tags`, `ageRating`, `targetAudience`, `announcement`, `approxTime`) so the card is ready for the creator to review and publish.",
      parameters: {
        ...params,
        properties: {
          ...params.properties,
          language: {
            type: "string",
            enum: ["en", "zh", "ja", "es", "ko", "id", "ru"],
            description: "The card's primary language (required before running translate_card).",
          },
          tags: {
            type: "array",
            items: { type: "string" },
            description: "Up to 10 discovery tags shown on the card's Hub page.",
          },
          ageRating: {
            type: "string",
            enum: ["all", "sensitive", "r18"],
            description: "Content rating: 'all' (general audiences) or 'r18' / 'sensitive' (adult / restricted content; sets NSFW accordingly).",
          },
          targetAudience: {
            type: "string",
            enum: ["all", "male", "female"],
            description: "Target player audience for discovery recommendations.",
          },
          announcement: {
            type: "string",
            description: "Optional creator announcement banner shown on the card's Hub page (empty string clears it).",
          },
          approxTime: {
            type: "string",
            description: "Estimated play duration shown on the card (e.g. '30 分钟', '2-3 hours'; empty string clears it).",
          },
        },
      },
    },
  };
}

/** The in-editor playtest description speaks of the editor's jobs; an outside
 *  agent is in its own chat with the creator, so it gets the same rule in
 *  those terms. */
function outsidePlaytest(tool: ToolDefinition | undefined): ToolDefinition | undefined {
  if (!tool) return tool;
  const description = tool.function.description
    .replace(/Every move is billed[^]*?which is free\. /, "Every move is billed to the creator like a player's turn: say how many moves you will play before you do, unless the creator asked you to play. To check behaviors alone use simulate_behaviors, which is free. ");
  const parameters = tool.function.parameters as { properties?: Record<string, unknown>; required?: string[] };
  return { ...tool, function: { ...tool.function, description, parameters: { ...parameters, properties: { ...parameters.properties,
    session_id: { type: "string", description: "Continue an earlier playtest instead of starting over: the sessionId its result gave. The moves are played after what was already played there." },
  } } } };
}

/** What an outside agent may call. Jobs and questions to the creator stay with
 *  the in-editor assistant: they need the creator present. Picture & video
 *  generation are unified under STUDIO_OPS (generate_images + wait_jobs). */
export const WORLD_OPS: ToolDefinition[] = [
  GET_WORLD,
  VIEW_ASSET,
  ...withVariantParam(PICKED_READS.map((n) => n === "load_skill" ? LOAD_SKILL : byName.get(n)!).filter(Boolean)),
  SET_CARD_NAME,
  ...withVariantParam(PICKED_WRITES.map((n) => byName.get(n)!).filter(Boolean)).map(idOptional).map(outsideUpdateSettings),
  outsidePlaytest(byName.get("playtest"))!,
  SET_COVER,
  ...(isScreenshotEnabled() ? [SCREENSHOT_UI] : []),
  // The workbench's media tools (fal): run directly, capped per hour, billed as in the workbench; poll with wait_jobs.
  ...(mediaToolsEnabled() ? [LIST_MEDIA_TOOLS, RUN_MEDIA_TOOL] : []),
  TRANSLATE_CARD_DEFINITION,
  // The workbench library: elements (@name in prompts) and recipes (做法: list_recipes / use_recipe).
  ...WORKBENCH_LIBRARY_OPS,
].filter(Boolean);

const WRITE_SET = new Set([...PICKED_WRITES, "set_card_name", "set_cover"]);
const MINTS_ID = new Set(["write_entry", "write_variable", "write_behavior", "write_worldbook"]);
const READ_SET = new Set([
  "get_world", "view_asset", ...PICKED_READS, "playtest", "screenshot_ui", "list_media_tools", "run_media_tool",
  "list_elements", "create_element", "list_recipes", "use_recipe",
  // Legacy execution aliases kept so older REST / cached callers continue to resolve cleanly.
  "generate_image", "get_media_job", "list_skills", "use_skill",
]);

/** How an op touches the card, for MCP tool annotations. */
export function worldOpKind(name: string): "read" | "write" | "delete" | "run" {
  if (name === "delete_entities") return "delete";
  // A playtest or a picture changes nothing on the card but costs the creator.
  // create_element writes the creator's library, not the card; use_recipe counts a use.
  if (name === "playtest" || name === "generate_image" || name === "screenshot_ui" || name === "run_media_tool"
    || name === "create_element" || name === "use_recipe" || name === "use_skill" || name === "translate_card") return "run";
  return WRITE_SET.has(name) ? "write" : "read";
}

export function isWorldOp(name: string): boolean {
  return WRITE_SET.has(name) || READ_SET.has(name);
}

interface CardRowMeta {
  status: string | null;
  thumbnailUrl: string | null;
  language: string | null;
  tags: string[] | null;
  ageRating: string | null;
  targetAudience: string | null;
  announcement: string | null;
  approxTime: string | null;
}

/**
 * The card's working copy when `userId` may edit it: its creator or an editor
 * collaborator (a token acts as the person who issued it). `creatorId` is the
 * card's owner, in whose name its saves are recorded.
 */
async function loadWorking(worldId: string, userId: string): Promise<{ world: WorldDefinition; raw: Record<string, unknown>; updatedAt: number | null; creatorId: string; meta: CardRowMeta } | null> {
  const [row] = await (await readOwn(userId))
    .select({
      schema: worlds.schema,
      status: worlds.status,
      updatedAt: worlds.updatedAt,
      creatorId: worlds.creatorId,
      thumbnailUrl: worlds.thumbnailUrl,
      language: worlds.language,
      tags: worlds.tags,
      ageRating: worlds.ageRating,
      targetAudience: worlds.targetAudience,
      announcement: worlds.announcement,
      approxTime: worlds.approxTime,
    })
    .from(worlds)
    .where(and(eq(worlds.id, worldId), canEditWorldSql(userId)))
    .limit(1);
  if (!row) return null;
  const raw = await resolveWorkingSchema(worldId, row.status ?? "draft", (row.schema ?? {}) as Record<string, unknown>, userId);
  return {
    world: migrateWorldDefinition(raw as unknown as WorldDefinition),
    raw,
    updatedAt: row.updatedAt?.getTime() ?? null,
    creatorId: row.creatorId,
    meta: {
      status: row.status,
      thumbnailUrl: row.thumbnailUrl,
      language: row.language,
      tags: row.tags,
      ageRating: row.ageRating,
      targetAudience: row.targetAudience,
      announcement: row.announcement,
      approxTime: row.approxTime,
    },
  };
}

export function overview(world: WorldDefinition, variants: LanguageVariants, meta?: Partial<CardRowMeta>) {
  const packs = installedPacks(world);
  const uiFiles = world.rootComponent?.files ?? {};
  const ownedFiles = [...uiDocOwnedFiles(world)];
  const aiCalls = extractAiCallsFromFiles(uiFiles);
  const implementsAi = (bookId: string) => aiCalls
    .filter((c) => c.worldbookIds.includes(bookId) || c.worldbookIdPrefixes.some((p) => bookId.startsWith(p)))
    .map((c) => `${c.file}:${c.line} (api.ai.${c.kind})`);
  const firesBehavior = (reactionId: string): string[] => {
    const out: string[] = [];
    const re = /\bexecuteAction\s*\(\s*["'`]([^"'`]+)["'`]/g;
    for (const [file, src] of Object.entries(uiFiles)) {
      if (typeof src !== "string" || !src.includes("executeAction")) continue;
      let m: RegExpExecArray | null;
      for (re.lastIndex = 0; (m = re.exec(src)) !== null;) if (m[1] === reactionId) out.push(`${file}:${src.slice(0, m.index).split("\n").length}`);
    }
    return out;
  };

  const worldbooks = world.worldbooks ?? [];
  const customAis = worldbooks.filter((b) => b.station?.kind === "custom");
  const customBehaviors = (world.reactions ?? []).filter((r) => r.custom);
  const knobGroups = world.uiDoc?.base?.groups ?? [];
  const language = meta?.language ?? variants.language ?? null;

  return {
    name: world.name,
    description: world.description,
    language,
    published: meta?.status === "published",
    hasCover: Boolean(meta?.thumbnailUrl),
    ...(meta?.tags?.length ? { tags: meta.tags } : {}),
    ...(meta?.ageRating ? { ageRating: meta.ageRating } : {}),
    ...(meta?.targetAudience && meta.targetAudience !== "all" ? { targetAudience: meta.targetAudience } : {}),
    ...(meta?.announcement ? { announcement: meta.announcement } : {}),
    ...(meta?.approxTime ? { approxTime: meta.approxTime } : {}),
    entries: (world.entries ?? []).map((e) => {
      const disabled = e.enabled === false;
      const sent = disabled
        ? "disabled"
        : e.role === "greeting"
          ? "opening"
          : e.alwaysSend
            ? "every turn"
            : e.keywords?.length
              ? `on keywords: ${e.keywords.slice(0, 6).join(", ")}`
              : "conditions";
      return {
        id: e.id,
        name: e.name,
        role: e.role,
        situation: e.worldbookId ?? null,
        sent,
        chars: e.content?.length ?? 0,
        ...(disabled ? { enabled: false } : {}),
        ...(e.role === "character" && e.portrait ? { portrait: e.portrait } : {}),
        ...(e.role === "character" && e.portraitLive ? { portraitLive: e.portraitLive } : {}),
        ...(e.role === "character" && e.voice ? { voice: e.voice } : {}),
        ...(e.role === "character" && e.imageLora?.modelId ? { imageLora: e.imageLora.modelId } : {}),
        ...(e.links?.length ? { links: e.links } : {}),
      };
    }),
    variables: (world.variables ?? []).map((v) => ({
      id: v.id,
      name: v.name,
      type: v.type,
      default: v.defaultValue,
      situation: v.worldbookId ?? null,
      ...(v.enabled === false ? { enabled: false } : {}),
      ...(v.aiAccess && v.aiAccess !== "write" ? { aiAccess: v.aiAccess } : {}),
      ...(isContinuityOwned(world, v) ? { precise: true } : {}),
      ...(v.scope === "setup" ? { scope: "setup" } : {}),
    })),
    behaviors: [
      ...(world.rules ?? []).map((r) => ({ id: r.id, name: r.name, ...(r.enabled === false ? { enabled: false } : {}) })),
      ...(world.reactions ?? []).map((r: Reaction) => ({
        id: r.id,
        name: r.name,
        ...(r.enabled === false ? { enabled: false } : {}),
        ...(r.custom ? { custom: true } : {}),
      })),
    ],
    situations: worldbooks.map((b) => {
      const st = resolveStation(b);
      const ai = b.station?.kind === "custom"
        ? "custom — declared slot for interface code to implement (see customSlots)"
        : !st
          ? "none (its content joins whichever AI is speaking)"
          : st.kind === "narrator"
            ? "narrator (answers the player while active)"
            : `worker — wakes ${st.trigger ? JSON.stringify(st.trigger) : "never (no trigger)"}`;
      return {
        id: b.id,
        name: b.name,
        activation: b.activation,
        ...(b.enabled === false ? { enabled: false } : {}),
        ai,
      };
    }),
    ...(world.audioTracks?.length ? {
      audioTracks: world.audioTracks.map((a) => ({
        id: a.id,
        name: a.name,
        type: a.type,
        ...(a.aiNote?.trim() ? { aiNote: a.aiNote.trim().slice(0, 120) } : {}),
        ...(a.allowAiControl === false ? { manualOnly: true } : {}),
      })),
    } : {}),
    ...(world.sceneImages?.length ? {
      sceneImages: world.sceneImages.map((img) => ({
        id: img.id,
        name: img.name,
        scene: img.scene || "",
        hasImage: Boolean(img.url),
        ...(img.allowAiControl === false ? { manualOnly: true } : {}),
      })),
    } : {}),
    interface: world.rootComponent ? {
      entryFile: world.rootComponent.entryFile,
      files: Object.keys(uiFiles),
      ...(ownedFiles.length ? {
        compiledFromUiDoc: ownedFiles,
        note: "Files in compiledFromUiDoc are generated from uiDoc on every save — edit them via edit_ui_doc, never write_custom_ui.",
      } : {}),
    } : null,
    ...(world.uiDoc ? {
      uiDoc: {
        entryPageId: world.uiDoc.entryPageId,
        surface: world.uiDoc.surface ?? null,
        baseFile: world.uiDoc.base?.file ?? null,
        pages: world.uiDoc.pages.map((p) => ({ id: p.id, name: p.name, parts: p.elements.length })),
      },
    } : {}),
    ...(knobGroups.length ? {
      uiKnobs: knobGroups.map((g) => ({
        label: g.label,
        knobs: g.knobs.map((k) => ({
          id: k.id,
          kind: k.kind,
          value: k.value,
          ...(k.unit ? { unit: k.unit } : {}),
          label: k.label,
        })),
      })),
    } : {}),
    ...(world.continuity && Object.keys(world.continuity).length > 0 ? {
      smartTracking: { enabled: isContinuityEnabled(world), ...world.continuity },
    } : {}),
    ...(customAis.length > 0 || customBehaviors.length > 0 ? {
      customSlots: {
        note: "Slots the creator declared on the canvas for code to implement. Read the sticky note on each slot first; implement custom AIs via api.ai.complete({ worldbookIds: ['<id>'] }); when a contract fits a declared AI (write_worldbook station { kind: 'worker', trigger: { on: 'ui' }, task, sees, output, onError }, called with api.callAi('<name>', input)), offer the creator that swap instead of converting it yourself, and custom behaviors via write_behavior { code } or api.executeAction('<id>').",
        ...(customAis.length ? {
          ais: customAis.map((wb) => {
            const fields = (wb.station?.output ?? []).map((f) => `${f.name}: ${f.type === "choice" && f.options?.length ? f.options.map((o) => JSON.stringify(o)).join(" | ") : f.type}${f.hint ? ` (${f.hint})` : ""}`);
            return {
              id: wb.id,
              name: wb.name,
              contract: `api.callAi(${JSON.stringify(wb.station?.name?.trim() || wb.name)}, input)${wb.station?.takes?.trim() ? ` — input: ${wb.station.takes.trim()}` : ""} -> ${fields.length ? `{ ${fields.join(", ")} }` : "text"}`,
              implementedBy: implementsAi(wb.id),
            };
          }),
        } : {}),
        ...(customBehaviors.length ? {
          behaviors: customBehaviors.map((r) => ({
            id: r.id,
            name: r.name,
            implementedBy: [
              ...(r.code?.trim() ? [`code (${r.code.split("\n").length} lines)`] : []),
              ...firesBehavior(r.id).map((at) => `interface ${at} (api.executeAction)`),
            ],
          })),
        } : {}),
      },
    } : {}),
    // The creator's sticky notes: what a part is for, what to do with it.
    stickyNotes: stickyNotes(world),
    // Concept boards in the 构思区: the idea as laid out so far (★LIT: a thought the creator lit).
    ...(world.graphLayout?.concepts?.length ? { conceptBoards: world.graphLayout.concepts.map((c) => describeConcept(c)) } : {}),
    // Resource packs from the hub and their settings (each one a variable path).
    ...(packs.length ? { installedPacks: { packs, note: INSTALLED_PACKS_INSTRUCTION } } : {}),
    ...(variants.siblings.length ? {
      languageVariants: {
        language: variants.language,
        others: variants.siblings.map((s) => ({ variant: variantKey(s, variants), id: s.id, name: s.name, status: s.status, ...(s.held ? { heldEdit: true } : {}) })),
        note: "Separate cards with the same design and translated text. Work on this card unless the request needs them; then pass variant (language code or id) to read or write that version. Keep ids and structure aligned, and write each version's text in its own language.",
      },
    } : {}),
  };
}

export interface OpResult {
  ok: boolean;
  result?: unknown;
  error?: string;
  image?: { data: string; mimeType: string };
  images?: Array<{ data: string; mimeType: string }>;
}

const IMAGE_MIMES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

async function runViewAsset(args: { userId: string; worldId: string; input: Record<string, unknown> }): Promise<OpResult> {
  const { userId, worldId, input } = args;
  const raw = Array.isArray(input.assets) ? input.assets : input.asset !== undefined ? [input.asset] : [];
  const ids: string[] = [];
  for (const v of raw) {
    const id = parseAssetRef(v);
    if (!id) return { ok: false, error: `${JSON.stringify(v)} is not an @asset:<uuid> ref. Pass @asset:<id> from get_world, list_assets or browse_library.` };
    if (!ids.includes(id)) ids.push(id);
  }
  if (ids.length === 0) return { ok: false, error: "Pass assets: 1-4 @asset:<id> refs." };
  if (ids.length > MAX_VIEW_PER_CALL) return { ok: false, error: `At most ${MAX_VIEW_PER_CALL} pictures per call.` };
  if (!isS3Configured()) return { ok: false, error: "Asset storage is not configured on this server." };

  const candidates = await loadOwnedAssetCandidates(ids, { userId, worldId });
  const lines: string[] = [];
  const images: Array<{ data: string; mimeType: string }> = [];
  for (const id of ids) {
    const ref = `@asset:${id}`;
    const owned = candidates.find((c) => c.id.toLowerCase() === id && (c.source === "library" ? c.ownerUserId === userId : Boolean(worldId && c.worldId === worldId)));
    if (!owned) { lines.push(`${ref}: not found in this creator's library or card.`); continue; }
    if (owned.type !== "image") { lines.push(`${ref} (${owned.filename}): not an image (${owned.type}).`); continue; }
    if ((owned.sizeBytes ?? 0) > MAX_ASSET_IMAGE_BYTES) { lines.push(`${ref} (${owned.filename}): over 10 MB limit.`); continue; }
    const ext = owned.key.split(".").pop()?.toLowerCase() ?? "";
    const declared = owned.mimeType?.split(";")[0]?.trim().toLowerCase();
    const mimeType = declared && Object.values(IMAGE_MIMES).includes(declared) ? declared : IMAGE_MIMES[ext];
    if (!mimeType) { lines.push(`${ref} (${owned.filename}): unsupported image format.`); continue; }
    try {
      const buf = await getObjectBufferLimited(owned.key, MAX_ASSET_IMAGE_BYTES);
      images.push({ data: buf.toString("base64"), mimeType });
      lines.push(`${ref} "${owned.filename}" (${mimeType}, ${Math.max(1, Math.round(buf.length / 1024))} KB) — attached below.`);
    } catch {
      lines.push(`${ref} (${owned.filename}): could not read image bytes from storage.`);
    }
  }
  return { ok: true, result: lines.join("\n"), ...(images.length ? { images } : {}) };
}

/** Ops that work without a card: a signed-in caller may leave card_id out (the result then lands in the
 *  creator's assets, unfiled) or give one (filed with that card, after the same ownership check as any op). */
export const CARD_FREE_OPS = new Set([
  "load_skill", "view_asset", "list_voices", "list_media_tools", "run_media_tool",
  "list_elements", "create_element", "list_recipes", "use_recipe",
]);
const LEGACY_CARD_FREE_OPS = new Set(["generate_image", "get_media_job", "list_skills", "use_skill"]);

/** A card-free op with no card named. */
export async function runCardFreeOp(args: { userId: string; name: string; args: unknown }): Promise<OpResult> {
  const { userId, name } = args;
  if (!CARD_FREE_OPS.has(name) && !LEGACY_CARD_FREE_OPS.has(name)) return { ok: false, error: `${name} needs a card: pass card_id (list_my_cards).` };
  const input = (typeof args.args === "string" ? parseToolArgs(args.args) : (args.args ?? {})) as Record<string, unknown>;
  if (name === "load_skill") return runWorldOp({ userId, worldId: "", name, args: input, actor: "" });
  if (name === "view_asset") return runViewAsset({ userId, worldId: "", input });
  if (name === "list_voices") return { ok: true, result: await listVoicesForAssistant(userId, input) };
  if (name === "generate_image") return runGenerateImage({ userId, worldId: null, input });
  if (name === "list_media_tools") return { ok: true, result: listMediaToolsResult() };
  if (name === "run_media_tool") return runMediaToolForOutsideAi({ userId, worldId: null, input });
  if (name === "get_media_job") return mediaJobResult(userId, input.jobId);
  if (name === "list_elements") return runListElements(userId, input);
  if (name === "create_element") return runCreateElement(userId, input);
  if (name === "list_recipes" || name === "list_skills") return runListSkills(userId, input);
  return runUseSkill(userId, input);
}

async function applyCardRowMeta(userId: string, worldId: string, metaInput: Record<string, unknown>): Promise<{ ok: boolean; updated: string[]; error?: string }> {
  const patch: Record<string, unknown> = {};
  if (metaInput.language !== undefined) {
    const norm = typeof metaInput.language === "string" ? normalizeWorldLanguage(metaInput.language) : null;
    if (!norm) return { ok: false, updated: [], error: "language must be a valid language code (e.g. 'zh', 'en', 'ja', 'es')." };
    patch.language = norm;
  }
  if (metaInput.tags !== undefined) {
    if (!Array.isArray(metaInput.tags) || !metaInput.tags.every((t) => typeof t === "string")) {
      return { ok: false, updated: [], error: "tags must be an array of strings." };
    }
    patch.tags = metaInput.tags.map((t) => t.trim()).filter(Boolean).slice(0, 10);
  }
  if (metaInput.ageRating !== undefined) {
    if (!["all", "sensitive", "r18", "r18g"].includes(String(metaInput.ageRating))) {
      return { ok: false, updated: [], error: "ageRating must be 'all', 'sensitive', or 'r18'." };
    }
    const adult = String(metaInput.ageRating) !== "all";
    patch.ageRating = adult ? "sensitive" : "all";
    patch.isNsfw = adult;
  }
  if (metaInput.targetAudience !== undefined) {
    if (!["all", "male", "female"].includes(String(metaInput.targetAudience))) {
      return { ok: false, updated: [], error: "targetAudience must be 'all', 'male', or 'female'." };
    }
    patch.targetAudience = metaInput.targetAudience;
  }
  if (metaInput.announcement !== undefined) {
    if (metaInput.announcement !== null && typeof metaInput.announcement !== "string") {
      return { ok: false, updated: [], error: "announcement must be a string." };
    }
    patch.announcement = typeof metaInput.announcement === "string" ? (metaInput.announcement.trim() || null) : null;
  }
  if (metaInput.approxTime !== undefined) {
    if (metaInput.approxTime !== null && typeof metaInput.approxTime !== "string") {
      return { ok: false, updated: [], error: "approxTime must be a string." };
    }
    patch.approxTime = typeof metaInput.approxTime === "string" ? (metaInput.approxTime.trim() || null) : null;
  }
  const keys = Object.keys(patch);
  if (keys.length === 0) return { ok: true, updated: [] };
  const who = await creator(userId);
  if (!who) return { ok: false, updated: [], error: "Creator not found." };
  const { worldRoutes } = await import("../routes/worlds.js");
  const res = await callRoute(worldRoutes, { method: "PATCH", pattern: "/:id", url: `/${worldId}`, who, json: patch });
  if (res.status >= 400) {
    return { ok: false, updated: [], error: String(res.json?.error ?? `Could not update card metadata (${res.status}).`) };
  }
  return { ok: true, updated: keys };
}

export async function runWorldOp(args: { userId: string; worldId: string; name: string; args: unknown; actor: string }): Promise<OpResult> {
  try {
    return await runWorldOpUnguarded(args);
  } catch (error) {
    // An editor who can't publish, while the creator's update is in review:
    // the outside AI hears why its write didn't land.
    if (error instanceof UpdateInReviewError) return { ok: false, error: error.message };
    throw error;
  }
}

async function runWorldOpUnguarded(args: { userId: string; worldId: string; name: string; args: unknown; actor: string }): Promise<OpResult> {
  const { userId, worldId, name, actor } = args;
  if (!isWorldOp(name)) return { ok: false, error: `Unknown tool "${name}". Call get_world, or list tools.` };
  const input = (typeof args.args === "string" ? parseToolArgs(args.args) : (args.args ?? {})) as Record<string, unknown>;

  if (name === "load_skill") {
    const content = input.name === "core" ? outsideCorePrompt() : getSkillContent(input.name as string);
    if (!content) return { ok: false, error: `No skill "${String(input.name)}". Names: ${SKILL_NAMES.join(", ")}.` };
    const pages = skillPages(content);
    const page = Math.min(Math.max(1, Math.floor(Number(input.page) || 1)), pages.length);
    const header = pages.length > 1 ? `[${String(input.name)} — page ${page} of ${pages.length}${page < pages.length ? `; next: load_skill with page ${page + 1}` : ""}]\n\n` : "";
    const text = pages[page - 1] ?? "";
    // core carries its own note about the Studio-only tools.
    const studioOnly = input.name === "core" ? [] : STUDIO_ONLY_TOOLS.filter((t) => new RegExp(`\\b${t}\\b`).test(text));
    const note = studioOnly.length ? `[Where this mentions ${studioOnly.join(" or ")}: that tool belongs to Yumina's built-in assistant. Ask the creator in your own chat instead.]\n\n` : "";
    return { ok: true, result: header + note + text };
  }

  // Every card op checks the caller may edit the card first (its creator or an
  // editor collaborator). A signed-in (OAuth) caller names the card itself, so
  // nothing below may act on a worldId before this. Paid ops (playtest, images)
  // stay on `userId`, and so do restore points: rolling back undoes one
  // person's AI. Saves are recorded under the creator by writeStudioWorldSchema.
  const loaded = await loadWorking(worldId, userId);
  if (!loaded) return { ok: false, error: "Card not found." };
  const { world } = loaded;

  // Another language version of this card, named by `variant`: the same op,
  // run on that sibling. Only the creator's own versions in this card's group resolve.
  const variant = variantArg(input);
  if (variant !== undefined || "variant" in input) {
    delete input.variant;
    if (variant !== undefined) {
      if (!VARIANT_TOOL_NAMES.has(name)) return { ok: false, error: `${name} does not take variant.` };
      const target = resolveVariant(await listLanguageVariants(worldId, userId), worldId, variant);
      if (target.kind === "error") return { ok: false, error: target.error };
      if (target.kind === "sibling") {
        const r = await runWorldOp({ ...args, worldId: target.sibling.id, args: input });
        return r.ok ? { ...r, result: { variant: variantLabel(target), result: r.result } } : { ...r, error: `[${target.key}] ${r.error ?? "Failed"}` };
      }
    }
  }

  if (name === "playtest") {
    const moves = (Array.isArray(input.moves) ? input.moves : [])
      .filter((m): m is string => typeof m === "string" && m.trim().length > 0)
      .map((m) => m.trim().slice(0, 2000)).slice(0, 10);
    if (moves.length === 0) return { ok: false, error: "Give 1-10 moves: what a player would type." };
    const chosen = resolvePlaytestModel(input.model);
    if (chosen.error) return { ok: false, error: chosen.error };
    const allowed = takePlaytestTurns(userId, moves.length);
    if (allowed === 0) {
      return { ok: false, error: `Playtest limit reached: ${PLAYTEST_TURNS_PER_HOUR} turns per hour (each turn costs the creator what a real turn costs). Try again later.` };
    }
    try {
      const sessionId = typeof input.session_id === "string" && input.session_id.trim() ? input.session_id.trim() : undefined;
      const result = await runPlaytest({ userId, worldId, moves: moves.slice(0, allowed), sessionId, model: chosen.model });
      // A refusal is said in words, not left for the caller to spot in a flag.
      const notes = [
        allowed < moves.length ? `Only ${allowed} of ${moves.length} moves were played: ${PLAYTEST_TURNS_PER_HOUR} playtest turns per hour.` : null,
        refusalNote(result),
      ].filter(Boolean);
      return { ok: true, result: notes.length ? { ...result, note: notes.join(" ") } : result };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  if (name === "view_asset") return runViewAsset({ userId, worldId, input });
  if (name === "generate_image") return runGenerateImage({ userId, worldId, input });
  if (name === "list_media_tools") return { ok: true, result: listMediaToolsResult() };
  if (name === "run_media_tool") return runMediaToolForOutsideAi({ userId, worldId, input });
  if (name === "get_media_job") return mediaJobResult(userId, input.jobId);
  if (name === "list_elements") return runListElements(userId, input);
  if (name === "create_element") return runCreateElement(userId, input);
  if (name === "list_recipes" || name === "list_skills") return runListSkills(userId, input);
  if (name === "use_recipe" || name === "use_skill") return runUseSkill(userId, input);
  if (name === "screenshot_ui") return runScreenshot({ userId, worldId, input });
  if (name === TRANSLATE_CARD_TOOL_NAME) return runTranslateCardTool(userId, worldId, input);
  if (name === "set_cover") {
    const r = await runSetCover({ userId, worldId, input });
    if (r.ok) publishWorldEvent(worldId, { kind: "external-write", actor, tool: name, args: {}, ok: true, at: new Date().toISOString() });
    return r;
  }

  switch (name) {
    case "get_world": return { ok: true, result: overview(world, await listLanguageVariants(worldId, userId), loaded.meta) };
    case "list_assets": return { ok: true, result: await loadAssetCatalog(userId, worldId, input) };
    case "list_voices": return { ok: true, result: await listVoicesForAssistant(userId, input) };
    case "list_loras": return { ok: true, result: await listLorasResult(userId) };
    case "read_entities": return { ok: true, result: executeReadEntities(world, (input.ids as string[]) ?? [], { offset_lines: input.offset_lines as number | undefined, limit_lines: input.limit_lines as number | undefined }).results };
    case "grep_world": {
      const r = executeGrepWorld(world, { query: input.query as string, scope: input.scope as never, id: input.id as string | undefined, context_lines: input.context_lines as number | undefined });
      return r.error ? { ok: false, error: r.error } : { ok: true, result: r };
    }
    case "read_ui_doc": return { ok: true, result: executeReadUiDoc(world, { page: input.page as never, parts: input.parts as never }) };
    case "validate_world": return { ok: true, result: executeValidateWorld(world) };
    case "analyze_token_cost": return { ok: true, result: executeAnalyzeTokenCost(world) };
    case "check_rules": {
      const r = await executeCheckRules(world, input);
      return r.ok ? { ok: true, result: r.result } : { ok: false, error: r.error };
    }
    case "simulate_behaviors": {
      const r = executeSimulateBehaviors(world, input);
      return r.error ? { ok: false, error: r.error } : { ok: true, result: r };
    }
  }

  if (name === "set_card_name") {
    const next = typeof input.name === "string" ? input.name.trim().slice(0, 120) : "";
    if (!next) return { ok: false, error: "Give the new name." };
    const snapshotId = await snapshotBeforeOutsideWrite({ worldId, userId, actor, schema: loaded.raw });
    const renamed = { ...loaded.raw, name: next };
    // Based on what was read, so a save landing meanwhile is merged, not overwritten.
    const saved = await writeStudioStep(
      { worldId, actorId: userId, schema: renamed, base: { schema: loaded.raw, updatedAt: loaded.updatedAt } },
      { snapshotId, before: loaded.raw, after: renamed },
    );
    publishWorldEvent(worldId, { kind: "external-write", actor, tool: name, args: { name: next }, ok: true, at: new Date().toISOString() });
    return { ok: true, result: { name: next, ...(saved.held ? { held: "The card is published: the new name waits with its other held changes." } : {}) } };
  }

  // Extract pre-publish card listing metadata passed to update_settings so both row columns and schema settings work in one call.
  const metaInput: Record<string, unknown> = {};
  if (name === "update_settings") {
    for (const k of CARD_META_KEYS) {
      if (k in input) {
        metaInput[k] = input[k];
        delete input[k];
      }
    }
    if (Object.keys(metaInput).length > 0 && Object.keys(input).length === 0) {
      const metaRes = await applyCardRowMeta(userId, worldId, metaInput);
      if (!metaRes.ok) return { ok: false, error: metaRes.error };
      publishWorldEvent(worldId, { kind: "external-write", actor, tool: name, args: { fields: metaRes.updated }, ok: true, at: new Date().toISOString() });
      return { ok: true, result: { index: 0, action: "update", entityType: "settings", id: "settings", status: "success", updatedMeta: metaRes.updated } };
    }
  }

  // A new thing without an id gets one: our assistant invents ids out of
  // habit, an outside agent should not have to know it must.
  const minted = MINTS_ID.has(name) && (typeof input.id !== "string" || !input.id.trim());
  if (minted) input.id = crypto.randomUUID();

  // A write: the assistant's own path, one call.
  // a live character put on an entry brings her voice (studio-tools/live-character-voice.ts)
  // only a live character the writer owns brings her voice
  // a picture written into code as a data URI goes into the creator's library, its ref in its place (lib/inline-asset-upload.ts)
  const filed = await withInlineAssetsSaved([{ id: "op", function: { name, arguments: JSON.stringify(input) } }], { userId, worldId, cardName: world.name });
  const [parsed] = toolCallsToSchemaChanges(await withOwnedLiveVoices(userId, filed), world);
  if (!parsed || parsed.error || !parsed.change) return { ok: false, error: parsed?.error ?? "Could not read the arguments." };
  const applied = executeApplyChanges(world, [parsed.change]);
  if (!applied.success) return { ok: false, error: applied.summary };

  if (Object.keys(metaInput).length > 0) {
    const metaRes = await applyCardRowMeta(userId, worldId, metaInput);
    if (!metaRes.ok) return { ok: false, error: metaRes.error };
  }

  // The card as it was, in 改动记录, before this AI's first write of a task.
  const snapshotId = await snapshotBeforeOutsideWrite({ worldId, userId, actor, schema: loaded.raw });
  const saved = await writeStudioStep({
    worldId, actorId: userId, schema: applied.world as unknown as Record<string, unknown>,
    base: { schema: loaded.raw, updatedAt: loaded.updatedAt },
  }, { snapshotId, before: world, after: applied.world });
  const conflicts = saved.rebased?.conflicts ?? [];
  publishWorldEvent(worldId, {
    kind: "external-write", actor, tool: name,
    args: Object.fromEntries(Object.entries(input).filter(([k]) => ["id", "name", "ids", "path", "file"].includes(k))),
    ok: true, at: new Date().toISOString(),
  });
  return {
    ok: true,
    result: {
      ...(applied.results[0] ?? {}),
      ...(minted ? { id: input.id } : {}),
      ...(Object.keys(metaInput).length ? { updatedMeta: Object.keys(metaInput) } : {}),
      ...(saved.held ? { held: "The card is published: this edit waits with its other held changes until the creator submits them." } : {}),
      ...(conflicts.length ? { merged: `Someone else working on this card changed it meanwhile; ${conflicts.length} field(s) kept their version.` } : {}),
    },
  };
}
