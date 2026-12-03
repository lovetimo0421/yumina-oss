import {
  migrateWorldDefinition,
} from "@yumina/engine";
import type { WorldDefinition, YuminaBundle } from "@yumina/engine";
import {
  isTavernCharacterCard,
  isTavernWorldbook,
  convertTavernCard,
  convertTavernWorldbook,
  guessTavernLanguage,
  DEFAULT_TAVERN_LABELS,
  type TavernImportLabels,
} from "./convert-tavern-card";
import { isCaiCharacter, convertCaiCharacter } from "./convert-cai-character";
import i18n from "@/lib/i18n";
import { IMPORT_ORIGIN_KEY } from "./import-origin";
import {
  isPng,
  readPngTextChunks,
  base64ToUtf8,
  YUMINA_KEYWORD,
  ST_V2_KEYWORD,
  ST_V3_KEYWORD,
} from "./png-metadata";

type ImportFormat = "yumina" | "ui-package" | "bundle" | "cai-character" | "tavern-card" | "tavern-worldbook" | "unknown";

interface ParseImportOptions {
  sourceHint?: "auto" | "yumina";
  /** Titles for a converted SillyTavern file, in the file's language. */
  tavernLabels?: Partial<TavernImportLabels>;
}

/**
 * The titles a converted SillyTavern file gets (「故事背景」, 「开场白 2」, the
 * personality heading…), in the language the file is written in. Falls back
 * to English when the words cannot be loaded — the import must never fail on
 * a translation.
 */
export async function tavernLabelsFor(json: unknown): Promise<Partial<TavernImportLabels>> {
  const format = detectFormat(json);
  if (format !== "tavern-card" && format !== "tavern-worldbook" && format !== "cai-character") return {};
  try {
    // A Character.AI record carries ids and file names; read the language off the character's own words.
    const language = guessTavernLanguage(format === "cai-character" ? convertCaiCharacter(json).card : json, i18n.language);
    await i18n.reloadResources([language], ["editor"]);
    const t = i18n.getFixedT(language, "editor");
    const out: Partial<TavernImportLabels> = {};
    for (const key of Object.keys(DEFAULT_TAVERN_LABELS) as Array<keyof TavernImportLabels>) {
      const value = t(`tavernImport.${key}`, { defaultValue: DEFAULT_TAVERN_LABELS[key], n: "{{n}}" }) as string;
      if (value) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

function isYuminaBundleLike(obj: Record<string, unknown>): boolean {
  return (
    typeof obj.bundleVersion === "string" &&
    typeof obj.name === "string" &&
    typeof obj.createdAt === "string" &&
    Array.isArray(obj.entries) &&
    Array.isArray(obj.variables) &&
    Array.isArray(obj.rules) &&
    Array.isArray(obj.tags)
  );
}

function isYuminaWorldLike(obj: Record<string, unknown>): boolean {
  const hasCoreArrays =
    Array.isArray(obj.entries) &&
    Array.isArray(obj.variables) &&
    Array.isArray(obj.rules) &&
    Array.isArray(obj.components);

  if (hasCoreArrays) return true;

  if (typeof obj.version === "string" && Array.isArray(obj.entries)) return true;

  const hasAnyWorldField =
    Array.isArray(obj.entries) ||
    Array.isArray(obj.variables) ||
    Array.isArray(obj.rules) ||
    Array.isArray(obj.components) ||
    Array.isArray(obj.audioTracks) ||
    Array.isArray(obj.sceneImages) ||
    Array.isArray(obj.customUI) ||
    Array.isArray(obj.customComponents) ||
    obj.settings !== undefined ||
    obj.uiBlueprint !== undefined ||
    obj.messageRenderer !== undefined;

  return hasAnyWorldField;
}

function parseJsonStringIfPossible(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return value;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return value;
  }
}

function extractImportPayload(json: unknown): unknown {
  let current: unknown = json;
  const seen = new Set<object>();

  while (current && typeof current === "object") {
    const obj = current as Record<string, unknown>;
    if (seen.has(obj)) break;
    seen.add(obj);

    if (
      isYuminaWorldLike(obj) ||
      isYuminaBundleLike(obj) ||
      obj.format === "yumina.ui-package"
    ) {
      break;
    }

    const schemaPayload = parseJsonStringIfPossible(obj.schema);
    if (schemaPayload && typeof schemaPayload === "object") {
      current = schemaPayload;
      continue;
    }

    const worldPayload = parseJsonStringIfPossible(obj.world);
    if (worldPayload && typeof worldPayload === "object") {
      current = worldPayload;
      continue;
    }

    const dataPayload = parseJsonStringIfPossible(obj.data);
    if (dataPayload && typeof dataPayload === "object") {
      const dataObj = dataPayload as Record<string, unknown>;
      const nestedSchema = parseJsonStringIfPossible(dataObj.schema);
      if (nestedSchema && typeof nestedSchema === "object") {
        current = nestedSchema;
        continue;
      }
      const nestedWorld = parseJsonStringIfPossible(dataObj.world);
      if (nestedWorld && typeof nestedWorld === "object") {
        current = nestedWorld;
        continue;
      }

      if (
        isYuminaWorldLike(dataObj) ||
        isYuminaBundleLike(dataObj)
      ) {
        current = dataObj;
        continue;
      }
    }

    break;
  }

  return current;
}

export function detectFormat(json: unknown): ImportFormat {
  if (!json || typeof json !== "object") return "unknown";
  const obj = json as Record<string, unknown>;

  if (obj.format === "yumina.ui-package") {
    return "ui-package";
  }

  if (isYuminaBundleLike(obj)) {
    return "bundle";
  }

  if (isYuminaWorldLike(obj)) {
    return "yumina";
  }

  // Character.AI characters from the community exporters. Before the
  // SillyTavern checks: CAI Tools' hybrid file also carries V1 card keys, and
  // read as a plain card its definition and tagline would land in the wrong places.
  if (isCaiCharacter(json)) {
    return "cai-character";
  }

  // SillyTavern formats — check after Yumina formats. Standalone worldbooks
  // are structurally more specific and must win over the loose V1 card
  // fallback (name + description), because real world_info exports can carry
  // both of those top-level strings alongside an object-mapped entries field.
  if (isTavernWorldbook(json)) {
    return "tavern-worldbook";
  }

  if (isTavernCharacterCard(json)) {
    return "tavern-card";
  }

  return "unknown";
}

export function isYuminaBundleJson(json: unknown): json is YuminaBundle {
  if (!json || typeof json !== "object") return false;
  return isYuminaBundleLike(json as Record<string, unknown>);
}

/** The fields a pack file must carry, with the shape isYuminaBundleJson checks, named when one is missing or wrong. */
export function missingBundleFields(json: Record<string, unknown>): string[] {
  const text = ["bundleVersion", "name", "createdAt"].filter((key) => typeof json[key] !== "string");
  const lists = ["tags", "entries", "variables", "rules"].filter((key) => !Array.isArray(json[key]));
  return [...text, ...lists];
}

export function isWorldLikeImportJson(json: unknown): boolean {
  const unwrapped = extractImportPayload(json);
  const format = detectFormat(unwrapped);
  return format === "yumina";
}

/** A chat export (CAI Tools' Oobabooga chat, a SillyTavern-style chat array), not a character. */
function isChatLog(json: unknown): boolean {
  if (!json || typeof json !== "object") return false;
  const obj = json as Record<string, unknown>;
  return Array.isArray(obj.data) && Array.isArray(obj.data_visible)
    || (Array.isArray(obj.data) && obj.data.length > 0 && obj.data.every((turn) => Array.isArray(turn) && turn.length === 2));
}

const AVATAR_TIMEOUT_MS = 10_000;

/**
 * A Character.AI avatar fetched for the cover. Character.AI's image host
 * allows any origin. Formats the cover upload does not name (AVIF) are drawn
 * onto a canvas and saved as PNG. Any failure is no cover, never a failed import.
 */
async function fetchCaiAvatar(url: string): Promise<Blob | null> {
  if (typeof window === "undefined" || typeof fetch !== "function") return null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), AVATAR_TIMEOUT_MS);
    const res = await fetch(url, { signal: ctrl.signal, credentials: "omit" }).finally(() => clearTimeout(timer));
    if (!res.ok) return null;
    const blob = await res.blob();
    if (!blob.type.startsWith("image/") || blob.size === 0) return null;
    if (/^image\/(png|jpeg|webp|gif)$/.test(blob.type)) return blob;
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  } catch {
    return null;
  }
}

/** The cover a JSON import brings along: only Character.AI records name one. */
async function coverForJson(json: unknown): Promise<Blob | null> {
  if (detectFormat(json) !== "cai-character") return null;
  const { avatarUrl } = convertCaiCharacter(json);
  return avatarUrl ? fetchCaiAvatar(avatarUrl) : null;
}

export function parseImportedJson(
  json: unknown,
  options: ParseImportOptions = {}
): WorldDefinition {
  // Check for SillyTavern formats on the raw json BEFORE unwrapping,
  // since extractImportPayload won't know how to unwrap ST structures.
  const rawFormat = detectFormat(json);
  if (rawFormat === "cai-character") {
    const { card, tagline } = convertCaiCharacter(json);
    const world = convertTavernCard(card, options.tavernLabels);
    if (tagline) world.description = tagline;
    return world;
  }
  if (isChatLog(json)) {
    throw new Error(
      "This file is a chat log. Yumina imports the character, not chats: export the character card instead."
    );
  }
  if (rawFormat === "tavern-card") {
    return convertTavernCard(json as Parameters<typeof convertTavernCard>[0], options.tavernLabels);
  }
  if (rawFormat === "tavern-worldbook") {
    return convertTavernWorldbook(json as Parameters<typeof convertTavernWorldbook>[0], options.tavernLabels);
  }

  const unwrapped = extractImportPayload(json);
  const format = detectFormat(unwrapped);

  switch (format) {
    case "yumina": {
      const world = migrateWorldDefinition(unwrapped as WorldDefinition);
      // The export's origin stamp says where the FILE came from; it is not
      // part of the card and must not be saved into whatever card this becomes.
      delete (world as unknown as Record<string, unknown>)[IMPORT_ORIGIN_KEY];
      return world;
    }

    case "ui-package":
      throw new Error(
        "This JSON is a Yumina UI package. Import it from Components > Import AI JSON."
      );

    case "bundle":
      throw new Error(
        "This JSON is a Yumina bundle. Import it via Bundle Import, not full world import."
      );

    default:
      throw new Error(
        "Unrecognized file format. Expected a Yumina world or character card JSON."
      );
  }
}

/**
 * Try to extract a Yumina world or SillyTavern card JSON from a PNG.
 * Looks at all tEXt/iTXt chunks; prefers our own `yumina` keyword,
 * then ST V3 (`ccv3`), then ST V1/V2 (`chara`). Each is base64 JSON.
 */
function extractJsonFromPng(bytes: Uint8Array): unknown {
  const chunks = readPngTextChunks(bytes);
  // SillyTavern occasionally writes mixed case; match case-insensitively.
  const findChunk = (kw: string) =>
    chunks.find((c) => c.keyword.toLowerCase() === kw.toLowerCase());

  const candidate =
    findChunk(YUMINA_KEYWORD) ?? findChunk(ST_V3_KEYWORD) ?? findChunk(ST_V2_KEYWORD);

  if (!candidate) {
    throw new Error(
      "PNG has no embedded character card data (no yumina/ccv3/chara metadata).",
    );
  }

  const trimmed = candidate.text.trim();
  // Base64 first (the spec for chara/ccv3/yumina), then raw JSON as a fallback
  // for tools that wrote plain JSON into the chunk.
  let jsonStr: string | null = null;
  try {
    jsonStr = base64ToUtf8(trimmed);
  } catch {
    jsonStr = null;
  }
  if (jsonStr) {
    try {
      return JSON.parse(jsonStr);
    } catch {
      // fall through to raw-JSON attempt
    }
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    throw new Error(
      `PNG metadata for "${candidate.keyword}" is not valid base64 or JSON.`,
    );
  }
}

export interface ParsedImport {
  world: WorldDefinition;
  /**
   * For PNG character cards, the image bytes themselves — to upload as the
   * world's cover. The PNG visual IS the cover both in the SillyTavern
   * convention and in Yumina's own PNG export (which bakes the cover into
   * the image). `null` for JSON imports, which carry no embedded image.
   */
  coverImage: Blob | null;
}

/** The project a downloaded file came from, if it says. Hand-edited files keep
 *  the stamp as long as the key survives; anything malformed reads as none. */
export function readImportOrigin(json: unknown): string | null {
  for (const candidate of [json, extractImportPayload(json)]) {
    if (!candidate || typeof candidate !== "object") continue;
    const origin = (candidate as Record<string, unknown>)[IMPORT_ORIGIN_KEY];
    const id = origin && typeof origin === "object" ? (origin as Record<string, unknown>).worldId : null;
    if (typeof id === "string" && /^[\w-]{1,100}$/.test(id)) return id;
  }
  return null;
}

export async function parseImportedFile(
  file: File,
  options: ParseImportOptions = {}
): Promise<ParsedImport> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);

  if (isPng(bytes)) {
    const json = extractJsonFromPng(bytes);
    const world = parseImportedJson(json, { tavernLabels: await tavernLabelsFor(json), ...options });
    return { world, coverImage: new Blob([buffer], { type: "image/png" }) };
  }

  let text = new TextDecoder("utf-8").decode(bytes);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(
      "Unrecognized file. Expected a Yumina world JSON, character card JSON, or PNG character card.",
    );
  }

  const world = parseImportedJson(json, { tavernLabels: await tavernLabelsFor(json), ...options });
  return { world, coverImage: await coverForJson(json) };
}

/**
 * A parsed import that may be EITHER a full world or a Yumina bundle.
 *
 * `parseImportedFile` throws on bundles ("import via Bundle Import") because the
 * editor's whole-world load can't apply a bundle. The create screen, by
 * contrast, starts from a blank world, so it CAN seed a fresh card from a
 * bundle — it just needs to know which kind it got without eating an exception.
 */
export type FlexibleImport =
  | { kind: "world"; world: WorldDefinition; coverImage: Blob | null; originWorldId: string | null }
  | { kind: "bundle"; bundle: YuminaBundle };

/**
 * Like `parseImportedFile`, but returns a discriminated `world | bundle` result
 * instead of rejecting bundles. UI-packages, unknown, and tavern formats still
 * route through `parseImportedJson` (which throws actionable messages / converts
 * tavern cards). Lets the create screen accept a bundle file directly.
 */
export async function parseImportedFileFlexible(
  file: File,
  options: ParseImportOptions = {}
): Promise<FlexibleImport> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);

  let json: unknown;
  let coverImage: Blob | null = null;

  if (isPng(bytes)) {
    json = extractJsonFromPng(bytes);
    coverImage = new Blob([buffer], { type: "image/png" });
  } else {
    let text = new TextDecoder("utf-8").decode(bytes);
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(
        "Unrecognized file. Expected a Yumina world JSON, bundle JSON, character card JSON, or PNG character card.",
      );
    }
  }

  // Detect a bundle before world parsing (which would reject it). extractImportPayload
  // unwraps common wrappers (schema/world/data); a bundle stops the unwrap on itself.
  const payload = extractImportPayload(json);
  if (isYuminaBundleJson(payload)) {
    return { kind: "bundle", bundle: payload };
  }

  // Read before parsing: the parse strips the stamp off the card it returns.
  const originWorldId = readImportOrigin(json);
  const world = parseImportedJson(json, { tavernLabels: await tavernLabelsFor(json), ...options });
  return { kind: "world", world, coverImage: coverImage ?? await coverForJson(json), originWorldId };
}
