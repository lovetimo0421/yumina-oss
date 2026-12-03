import { createHash } from "node:crypto";
import { INLINE_DATA_URI_RE } from "./asset-validation.js";

/**
 * Inline files in a card, moved into the creator's library.
 *
 * Creators and the AIs writing cards for them paste pictures into card code as
 * `data:image/png;base64,...`. Saves used to refuse them, and the way out was
 * to upload each one to the library by hand and swap in its ref, which players
 * reported taking hours (forum, 2026-11-30). Now a save uploads each new inline
 * file once and writes its ref in its place, so the card keeps working and
 * stays small.
 *
 * This file is the pure part: finding the files, deciding which are new,
 * decoding them and putting the refs back into the text. The upload itself is
 * passed in (lib/inline-asset-upload.ts runs the library's own upload routes),
 * so these rules can be tested without storage.
 */

export type InlineKind = "image" | "audio" | "video" | "font";

export interface InlineFile {
  mimeType: string;
  ext: string;
  kind: InlineKind;
  bytes: Buffer;
  /** Hex sha256 of the decoded bytes: identical pictures are uploaded once. */
  sha256: string;
}

export type InlineUploadResult = { ok: true; assetId: string } | { ok: false; error: string };
export type InlineUpload = (file: InlineFile) => Promise<InlineUploadResult>;

/** A fresh copy each time: the shared regex is global, so its lastIndex
 *  would carry over between calls. */
const dataUriRe = () => new RegExp(INLINE_DATA_URI_RE.source, "g");

/** The library's upload types, by the extension the upload routes expect. */
const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp",
  "video/mp4": "mp4", "video/webm": "webm",
  "audio/mpeg": "mp3", "audio/wav": "wav", "audio/ogg": "ogg", "audio/aac": "aac", "audio/mp4": "m4a",
  "font/woff": "woff", "font/woff2": "woff2", "font/ttf": "ttf", "font/otf": "otf",
};

/** Names people write in data URIs for the same types. */
const MIME_ALIASES: Record<string, string> = {
  "image/jpg": "image/jpeg", "image/pjpeg": "image/jpeg",
  "audio/mp3": "audio/mpeg", "audio/x-mp3": "audio/mpeg", "audio/x-wav": "audio/wav", "audio/wave": "audio/wav",
  "audio/vnd.wave": "audio/wav", "audio/x-m4a": "audio/mp4", "audio/m4a": "audio/mp4", "audio/x-aac": "audio/aac",
  "font/x-woff": "font/woff", "font/x-woff2": "font/woff2", "font/sfnt": "font/ttf", "font/truetype": "font/ttf",
  "font/opentype": "font/otf",
};

/** The real format of an image from its first bytes. Generated code often
 *  labels a JPEG as image/png; a browser shows it anyway, but the upload
 *  check refuses a picture whose label and content disagree. */
function sniffImage(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(bytes.toString("latin1", 0, 6))) return "image/gif";
  if (bytes.length >= 12 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

/** The decoded file behind a data URI, or why it can't go into the library. */
export function decodeInlineDataUri(uri: string): InlineFile | { error: string } {
  const m = /^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/.exec(uri);
  if (!m) return { error: "an embedded file could not be read" };
  const declared = m[1]!.trim().toLowerCase();
  const bytes = Buffer.from(m[2]!, "base64");
  let mimeType = MIME_ALIASES[declared] ?? declared;
  if (mimeType.startsWith("image/")) mimeType = sniffImage(bytes) ?? mimeType;
  const ext = EXT_BY_MIME[mimeType];
  if (!ext) {
    if (mimeType === "image/svg+xml") {
      return { error: "an embedded SVG (data:image/svg+xml) can't go into the library, because SVG files can carry scripts. Paste the <svg> markup into the code instead, or convert it to PNG or WebP" };
    }
    return { error: `an embedded ${declared} file isn't a type the library takes. Convert it to PNG, JPEG, WebP or GIF (pictures), MP3, OGG or WAV (sound), MP4 or WebM (video), or WOFF2, TTF or OTF (fonts)` };
  }
  return {
    mimeType, ext, kind: mimeType.split("/")[0] as InlineKind, bytes,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

type Path = ReadonlyArray<string>;

export interface WalkOptions {
  /** Keys whose strings are left alone (a tool's `old_code`, which must
   *  match the file as it is). */
  skipKey?: (key: string) => boolean;
}

/** Code is JS/TSX: the card's interface files, a custom part's code. */
function isCodePath(path: Path): boolean {
  const key = path[path.length - 1];
  if (key === "tsxCode" || key === "code" || key === "new_code") return true;
  return path.length >= 3 && path[path.length - 2] === "files" && path[path.length - 3] === "rootComponent";
}

/** The compiled frontend is made from the files and rebuilt from them; it is
 *  never read for or written with refs. */
function isCompiledPath(path: Path): boolean {
  return path.length >= 2 && path[path.length - 1] === "compiled" && path[path.length - 2] === "rootComponent";
}

/** A row of an id-keyed list is addressed by its id, so a row moved or a row
 *  added above it keeps its address. */
function step(v: unknown, i: number): string {
  return v && typeof v === "object" && !Array.isArray(v) && typeof (v as { id?: unknown }).id === "string"
    ? `#${(v as { id: string }).id}` : String(i);
}

/** Key of one data URI at one place in the card. */
const placeKey = (path: Path, uri: string) => `${path.join("\u0001")}\u0000${uri}`;

/** Every inline data URI in `value`'s strings, counted per place it sits
 *  (field path + the URI). */
export function countInlineDataUris(value: unknown, options: WalkOptions = {}, counts = new Map<string, number>(), path: Path = []): Map<string, number> {
  if (typeof value === "string") {
    if (value.length < 200 || !value.includes("base64,")) return counts;
    for (const m of value.matchAll(dataUriRe())) {
      const key = placeKey(path, m[0]);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }
  if (!value || typeof value !== "object" || isCompiledPath(path)) return counts;
  if (Array.isArray(value)) {
    value.forEach((v, i) => countInlineDataUris(v, options, counts, [...path, step(v, i)]));
    return counts;
  }
  for (const [k, v] of Object.entries(value)) {
    if (options.skipKey?.(k)) continue;
    countInlineDataUris(v, options, counts, [...path, k]);
  }
  return counts;
}

/** The data URIs stored copies of a card already have, per place. With more
 *  than one copy (the live card and its held update) a place keeps the most
 *  either has. */
export function existingInlineDataUris(...stored: unknown[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const copy of stored) {
    for (const [key, n] of countInlineDataUris(copy)) out.set(key, Math.max(out.get(key) ?? 0, n));
  }
  return out;
}

/** Fields whose whole value is a picture or sound the app itself shows and
 *  resolves `@asset:` refs for (a track's url, an interface picture's src). */
const REF_FIELDS = new Set(["url", "src", "image", "imageUrl", "portrait", "avatar", "cover", "background", "thumbnail", "icon"]);

/**
 * What goes where a data URI was.
 *
 * The library ref `@asset:{id}` goes only where it is known to be resolved:
 * in code, an <img src> and a CSS url(...) (the runtime resolves those,
 * component-host.tsx); outside code, a markdown picture and a field that is
 * one picture or sound (REF_FIELDS). Anywhere else, such as a JS constant
 * handed to `new Image()`, an <audio src>, or a variable or style value that
 * card code reads, a ref would reach the browser as is and fail. Those get the
 * address the runtime itself turns a ref into, `/cdn/{id}/original` (the
 * exact uploaded bytes), which works in every spot a data URI did.
 */
export function inlineReplacement(assetId: string, place: { code: boolean; key?: string; whole: boolean }, before: string): string {
  const tail = before.slice(-400);
  if (place.code) {
    if (/url\(\s*["']?$/i.test(tail) || /<img\b[^<>]*\bsrc\s*=\s*\{?\s*["'`]?$/i.test(tail)) return `@asset:${assetId}`;
    return `/cdn/${assetId}/original`;
  }
  if (place.whole && place.key && REF_FIELDS.has(place.key)) return `@asset:${assetId}`;
  if (/!\[[^\]\n]*\]\(\s*$/.test(tail)) return `@asset:${assetId}`;
  return `/cdn/${assetId}/original`;
}

/**
 * `value` with the added copies of each data URI in `ids` swapped for its ref.
 * At each place the first copies, as many as the stored card already has
 * there (`existing`), stay byte for byte. Unchanged parts are the same
 * objects, so callers can tell what changed.
 */
export function replaceInlineDataUris(
  value: unknown,
  ids: ReadonlyMap<string, string>,
  options: WalkOptions & { existing?: ReadonlyMap<string, number> } = {},
  path: Path = [],
): unknown {
  if (typeof value === "string") {
    if (value.length < 200 || !value.includes("base64,")) return value;
    const key = path[path.length - 1];
    const place = { code: isCodePath(path), key, whole: false };
    const kept = new Map<string, number>();
    let changed = false;
    const out = value.replace(dataUriRe(), (uri: string, offset: number, whole: string) => {
      const id = ids.get(uri);
      if (!id) return uri;
      const keep = options.existing?.get(placeKey(path, uri)) ?? 0;
      const seen = kept.get(uri) ?? 0;
      if (seen < keep) { kept.set(uri, seen + 1); return uri; }
      changed = true;
      return inlineReplacement(id, { ...place, whole: offset === 0 && uri.length === whole.length }, whole.slice(0, offset));
    });
    return changed ? out : value;
  }
  if (!value || typeof value !== "object" || isCompiledPath(path)) return value;
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((v, i) => {
      const next = replaceInlineDataUris(v, ids, options, [...path, step(v, i)]);
      if (next !== v) changed = true;
      return next;
    });
    return changed ? out : value;
  }
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    const next = options.skipKey?.(k) ? v : replaceInlineDataUris(v, ids, options, [...path, k]);
    if (next !== v) changed = true;
    out[k] = next;
  }
  return changed ? out : value;
}

/** New files one save may carry. Each is re-encoded through the shared image
 *  limiter, and a save of hundreds would run past the 100-second proxy
 *  timeout and hold the limiter from everyone else meanwhile. */
export const MAX_INLINE_FILES_PER_SAVE = 30;

export type SaveInlineAssetsResult<T> =
  | { ok: true; value: T; saved: number }
  | { ok: false; error: string };

/**
 * Upload the inline files `value` adds and put their refs in their place.
 *
 * `existing` (existingInlineDataUris) holds the data URIs the stored card
 * already has, per place. Those copies stay byte for byte: old cards keep
 * loading exactly as they did, and a published card isn't held for review
 * over text its creator didn't touch. Only copies a place gains are
 * converted, even when they repeat a picture the card already had elsewhere.
 *
 * All or nothing: when one file can't be stored the save is refused with that
 * file's reason, and nothing is rewritten.
 */
export async function saveInlineAssets<T>(
  value: T,
  upload: InlineUpload,
  options: WalkOptions & { existing?: ReadonlyMap<string, number> } = {},
): Promise<SaveInlineAssetsResult<T>> {
  const counts = countInlineDataUris(value, options);
  const fresh = new Set<string>();
  for (const [key, n] of counts) {
    if (n > (options.existing?.get(key) ?? 0)) fresh.add(key.slice(key.indexOf("\u0000") + 1));
  }
  if (fresh.size === 0) return { ok: true, value, saved: 0 };

  const files = new Map<string, InlineFile>();
  const distinct = new Set<string>();
  for (const uri of fresh) {
    const file = decodeInlineDataUri(uri);
    if ("error" in file) return { ok: false, error: file.error };
    files.set(uri, file);
    distinct.add(file.sha256);
  }
  if (distinct.size > MAX_INLINE_FILES_PER_SAVE) {
    return { ok: false, error: `this save adds ${distinct.size} embedded files and up to ${MAX_INLINE_FILES_PER_SAVE} are moved per save. Upload the rest through the Library (Assets, then Upload) and use their refs in their place, or paste them in smaller batches` };
  }

  const ids = new Map<string, string>();
  const bySha = new Map<string, string>();
  for (const [uri, file] of files) {
    let assetId = bySha.get(file.sha256);
    if (!assetId) {
      const result = await upload(file);
      if (!result.ok) return { ok: false, error: result.error };
      assetId = result.assetId;
      bySha.set(file.sha256, assetId);
    }
    ids.set(uri, assetId);
  }

  let next = replaceInlineDataUris(value, ids, options) as T;
  // The precompiled frontend was built from the old files (it carries the
  // same bytes); play rebuilds it from the new ones.
  const before = (value as { rootComponent?: { files?: unknown; compiled?: unknown } } | null)?.rootComponent;
  const after = (next as { rootComponent?: { files?: unknown; compiled?: unknown } } | null)?.rootComponent;
  if (before && after && after.files !== before.files && after.compiled !== undefined) {
    const { compiled: _stale, ...rest } = after;
    next = { ...(next as Record<string, unknown>), rootComponent: rest } as T;
  }
  return { ok: true, value: next, saved: bySha.size };
}

/** A user-facing refusal for a save whose inline file could not be stored. */
export function inlineAssetFailureMessage(reason: string): string {
  return `Couldn't move an embedded file into your library: ${reason}.`;
}
