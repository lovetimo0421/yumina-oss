/**
 * A card's `api.saveFile(name, data)`: the host writes a file the card made to
 * the player's device. The sandbox iframe has no allow-downloads, so the card
 * asks the host, and the host decides what may leave:
 *   - only from a real tap (transient user activation), one file per tap
 *   - a short list of harmless types (png, jpeg, webp, gif, json, txt); the
 *     extension is set from the content, images are checked by their bytes
 *   - 32 MB at most, the same ceiling as fetchAsset
 *   - a clean file name (no folders, control or direction characters)
 * When the tap doesn't reach the host (a browser that keeps it inside the card's
 * frame, or none to tell), Yumina asks the player in its own dialog instead, and
 * the file is handed over inside their click on Save.
 * Kept apart from React and the DOM so the rules can be tested.
 */
import { MAX_FETCH_ASSET_BYTES } from "@/lib/fetch-asset-bytes";
import i18n from "@/lib/i18n";

export const MAX_SAVE_FILE_BYTES = MAX_FETCH_ASSET_BYTES;
export const MAX_SAVE_FILE_NAME = 100;
/** After a save, the next one waits this long unless the browser forgets the tap sooner (it lasts ~5 s). */
export const SAVE_FILE_ACTIVATION_MS = 5_000;

/** The reasons `api.saveFile` rejects with; cards may show them. */
export const SAVE_FILE_ERRORS = {
  noTap: "needs a tap",
  type: "file type not allowed",
  size: "too large",
  unavailable: "not available here",
  asking: "already asking the player",
} as const;

/** The card picked where the player was clicking; a second click there must not land on Save. */
export const SAVE_FILE_CONFIRM_ARM_MS = 800;

type SaveMime = "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "application/json" | "text/plain";

const TYPES: Record<SaveMime, { ext: string; also?: string[] }> = {
  "image/png": { ext: "png" },
  "image/jpeg": { ext: "jpg", also: ["jpeg"] },
  "image/webp": { ext: "webp" },
  "image/gif": { ext: "gif" },
  "application/json": { ext: "json" },
  "text/plain": { ext: "txt" },
};

const MIME_ALIASES: Record<string, SaveMime> = { "image/jpg": "image/jpeg", "image/pjpeg": "image/jpeg", "text/json": "application/json" };

const EXT_TO_MIME: Record<string, SaveMime> = Object.fromEntries(
  (Object.entries(TYPES) as Array<[SaveMime, { ext: string; also?: string[] }]>)
    .flatMap(([mime, t]) => [t.ext, ...(t.also ?? [])].map((ext) => [ext, mime])),
);

function isImage(mime: SaveMime): boolean {
  return mime.startsWith("image/");
}

/** A content type the list allows, or null. Parameters (`;charset=…`) are ignored. */
export function allowedMime(type: string): SaveMime | null {
  const bare = type.split(";")[0]!.trim().toLowerCase();
  if (bare in TYPES) return bare as SaveMime;
  return MIME_ALIASES[bare] ?? null;
}

/** What an image file really is, from its first bytes; null when it's none of the four. */
export function sniffImage(head: Uint8Array): SaveMime | null {
  const at = (i: number, bytes: number[]) => bytes.every((b, k) => head[i + k] === b);
  if (at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (at(0, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (at(0, [0x47, 0x49, 0x46, 0x38]) && (head[4] === 0x37 || head[4] === 0x39) && head[5] === 0x61) return "image/gif";
  if (at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50])) return "image/webp";
  return null;
}

// C0/C1 controls, and the invisible format characters that can flip how a
// name reads ("gnp.exe" shown as "exe.png").
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

function tidyEnds(s: string): string {
  return s.replace(/^[\s.]+/, "").replace(/[\s.]+$/, "");
}

/** Split a requested name into a safe base (≤100 characters) and the extension it asked for (lowercase, may be ""). */
export function sanitizeFileName(raw: unknown): { base: string; ext: string } {
  let s = typeof raw === "string" ? raw.normalize("NFC") : "";
  s = s.replace(HIDDEN, "").replace(/[/\\<>:"|?*]/g, "_").replace(/\s+/g, " ");
  s = tidyEnds(s);
  let ext = "";
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(s);
  if (m) {
    ext = m[1]!.toLowerCase();
    s = tidyEnds(s.slice(0, m.index));
  }
  let base = tidyEnds(Array.from(s).slice(0, MAX_SAVE_FILE_NAME).join(""));
  if (RESERVED.test(base)) base = `_${base}`;
  return { base: base || "download", ext };
}

/** The final name: the safe base plus an extension that matches the content (the card's own spelling when it does, e.g. "jpeg"). */
export function fileNameFor(raw: unknown, mime: SaveMime): string {
  const { base, ext } = sanitizeFileName(raw);
  return `${base}.${EXT_TO_MIME[ext] === mime ? ext : TYPES[mime].ext}`;
}

/** One file per tap: the browser's activation must be live, nothing else saving, and the last save's tap spent. */
export function createSaveFileGate(deps: {
  activation: () => { isActive: boolean } | null | undefined;
  now: () => number;
  windowMs?: number;
}) {
  const windowMs = deps.windowMs ?? SAVE_FILE_ACTIVATION_MS;
  let busy = false;
  let lastAt = Number.NEGATIVE_INFINITY;
  let previous = lastAt;
  let asking = false;
  return {
    /** Whether the browser says a tap is live right now (none to tell counts as no). */
    active(): boolean {
      return deps.activation()?.isActive === true;
    },
    /** Call synchronously when the request arrives. Null means go ahead (and call end() when done). */
    begin(): string | null {
      const act = deps.activation();
      // A browser that can't tell a tap from a script counts as no tap.
      if (!act || act.isActive !== true) return SAVE_FILE_ERRORS.noTap;
      if (busy || deps.now() - lastAt < windowMs) return SAVE_FILE_ERRORS.noTap;
      busy = true;
      previous = lastAt;
      lastAt = deps.now();
      return null;
    },
    end(): void {
      busy = false;
    },
    /** One "save this file?" dialog at a time. */
    startAsking(): boolean {
      if (asking) return false;
      asking = true;
      return true;
    },
    doneAsking(): void {
      asking = false;
    },
    /** Nothing was saved (the card sent a file it may not save): its tap isn't spent. */
    release(): void {
      busy = false;
      lastAt = previous;
    },
  };
}

export type PreparedFile = { name: string; type: SaveMime; blob: Blob };
export type PrepareResult = { ok: true; file: PreparedFile } | { ok: false; reason: string };

const refuse = (reason: string): PrepareResult => ({ ok: false, reason });

function decodeDataUrl(url: string): { type: string; bytes: Uint8Array } | null {
  const comma = url.indexOf(",");
  if (comma < 0) return null;
  const meta = url.slice(5, comma);
  const body = url.slice(comma + 1);
  const parts = meta.split(";");
  const base64 = parts.slice(1).some((p) => p.trim().toLowerCase() === "base64");
  const type = parts[0]!.trim();
  try {
    if (base64) {
      const bin = atob(body.replace(/\s+/g, ""));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return { type, bytes };
    }
    const out: number[] = [];
    const enc = new TextEncoder();
    for (const piece of body.split(/(%[0-9a-fA-F]{2})/)) {
      if (/^%[0-9a-fA-F]{2}$/.test(piece)) out.push(parseInt(piece.slice(1), 16));
      else for (const b of enc.encode(piece)) out.push(b);
    }
    return { type, bytes: Uint8Array.from(out) };
  } catch {
    return null;
  }
}

/**
 * Check what the card handed over and turn it into the file to save.
 * `data` is a Blob, a `data:` URL, or plain text. (A card's `blob:` URL is
 * swapped for its Blob inside the sandbox; the host can't open it.)
 */
export async function prepareCardFile(
  name: unknown,
  data: unknown,
  resolveBlobUrl?: (url: string) => Promise<Blob | null>,
): Promise<PrepareResult> {
  if (typeof data === "string" && /^blob:/i.test(data)) {
    // Only where the card shares this page (the Studio's live preview) can its blob: URL be read here.
    const blob = resolveBlobUrl ? await resolveBlobUrl(data).catch(() => null) : null;
    if (!blob) return refuse(SAVE_FILE_ERRORS.type);
    data = blob;
  }
  const asked = sanitizeFileName(name).ext;
  const fromExt = EXT_TO_MIME[asked] ?? null;
  let blob: Blob;
  let declared: string;
  if (typeof data === "string" && /^data:/i.test(data)) {
    // base64 is 4 characters per 3 bytes; refuse the obviously huge before decoding
    if (data.length > Math.ceil(MAX_SAVE_FILE_BYTES / 3) * 4 + 1024) return refuse(SAVE_FILE_ERRORS.size);
    const decoded = decodeDataUrl(data);
    if (!decoded) return refuse(SAVE_FILE_ERRORS.type);
    if (decoded.bytes.byteLength > MAX_SAVE_FILE_BYTES) return refuse(SAVE_FILE_ERRORS.size);
    declared = decoded.type || fromExt || "";
    blob = new Blob([decoded.bytes as BlobPart]);
  } else if (typeof data === "string") {
    if (data.length > MAX_SAVE_FILE_BYTES) return refuse(SAVE_FILE_ERRORS.size);
    const bytes = new TextEncoder().encode(data);
    if (bytes.byteLength > MAX_SAVE_FILE_BYTES) return refuse(SAVE_FILE_ERRORS.size);
    declared = fromExt === "application/json" ? "application/json" : "text/plain";
    blob = new Blob([bytes as BlobPart]);
  } else if (typeof Blob !== "undefined" && data instanceof Blob) {
    if (data.size > MAX_SAVE_FILE_BYTES) return refuse(SAVE_FILE_ERRORS.size);
    declared = data.type || fromExt || "";
    blob = data;
  } else {
    return refuse(SAVE_FILE_ERRORS.type);
  }

  const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  const sniffed = sniffImage(head);
  // "" and octet-stream say nothing; fall back to the name, then the bytes
  if (/^application\/octet-stream\b/i.test(declared)) declared = fromExt ?? "";
  let type: SaveMime | null = declared ? allowedMime(declared) : sniffed;
  if (!type) return refuse(SAVE_FILE_ERRORS.type);
  if (isImage(type)) {
    // an image is what its bytes say, and must be one of the four
    if (!sniffed) return refuse(SAVE_FILE_ERRORS.type);
    type = sniffed;
  }
  const file = new Blob([blob], { type: type === "text/plain" || type === "application/json" ? `${type};charset=utf-8` : type });
  return { ok: true, file: { name: fileNameFor(name, type), type, blob: file } };
}

export interface SaveFileEnv {
  /** true on a phone or tablet, where the share sheet's "Save to Files" keeps the bytes as they are */
  preferShare: boolean;
  canShare?: (data: { files: File[] }) => boolean;
  share?: (data: { files: File[] }) => Promise<void>;
  download: (file: File) => void;
  makeFile: (blob: Blob, name: string, type: string) => File;
}

/** Hand the file to the device: the share sheet on mobile, a download elsewhere. Share-sheet cancel is {saved:false}. */
export async function deliverCardFile(prepared: PreparedFile, env: SaveFileEnv): Promise<{ saved: boolean }> {
  const file = env.makeFile(prepared.blob, prepared.name, prepared.blob.type || prepared.type);
  if (env.preferShare && env.share && env.canShare?.({ files: [file] })) {
    try {
      await env.share({ files: [file] });
      return { saved: true };
    } catch (e) {
      if ((e as { name?: string })?.name === "AbortError") return { saved: false };
      // the tap ran out or the sheet isn't allowed here: a plain download still works
    }
  }
  env.download(file);
  return { saved: true };
}

/** The browser's own pieces, for the app (tests pass their own). */
export function browserSaveFileEnv(): SaveFileEnv {
  const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean };
  return {
    preferShare: typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches,
    canShare: typeof nav.canShare === "function" ? (d) => nav.canShare!(d) : undefined,
    share: typeof nav.share === "function" ? (d) => nav.share(d) : undefined,
    makeFile: (blob, name, type) => new File([blob], name, { type }),
    download: (file) => {
      const url = URL.createObjectURL(file);
      const a = document.createElement("a");
      a.href = url;
      a.download = file.name;
      a.rel = "noopener";
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Some browsers read the URL after click() returns.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
  };
}

type Gate = ReturnType<typeof createSaveFileGate>;

let sharedGate: Gate | null = null;
/** One gate for the whole tab: a tap is the page's, whichever card frame asks. */
export function cardSaveFileGate(): Gate {
  sharedGate ??= createSaveFileGate({
    activation: () => (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation,
    now: () => Date.now(),
  });
  return sharedGate;
}

/** Yumina's own dialog. Resolves true when the player pressed Save; `onSave` runs inside that click. */
export type AskToSave = (fileName: string, onSave: () => void) => Promise<boolean>;

export const browserAskToSave: AskToSave = async (fileName, onSave) => {
  const { confirmAction } = await import("@/components/ui/global-confirm-dialog");
  return confirmAction(
    String(i18n.t("chat:cardSaveFile.ask.body", { name: fileName, defaultValue: "This story wants to save {{name}} to your device." })),
    {
      title: String(i18n.t("chat:cardSaveFile.ask.title", { defaultValue: "Save a file?" })),
      confirmLabel: String(i18n.t("chat:cardSaveFile.ask.confirm", { defaultValue: "Save" })),
      armDelayMs: SAVE_FILE_CONFIRM_ARM_MS,
      onConfirm: onSave,
    },
  );
};

async function prepareOrRefuse(name: unknown, data: unknown, resolveBlobUrl?: (url: string) => Promise<Blob | null>): Promise<PrepareResult> {
  try {
    return await prepareCardFile(name, data, resolveBlobUrl);
  } catch {
    return refuse(SAVE_FILE_ERRORS.type);
  }
}

/**
 * The whole request.
 *   - a live tap: saved straight away, one file per tap (`gate.begin()` runs before the first await,
 *     so the tap read is the one that sent this call)
 *   - no tap the host can see: Yumina asks the player, one dialog at a time; the file is checked
 *     before the dialog opens, so nothing waits between their click on Save and the save itself
 * Either way every check happens before navigator.share or the download.
 */
export function saveCardFile(
  name: unknown,
  data: unknown,
  opts: {
    gate: Gate;
    env: () => SaveFileEnv;
    available: boolean;
    ask: AskToSave;
    resolveBlobUrl?: (url: string) => Promise<Blob | null>;
  },
): Promise<{ saved: boolean }> {
  if (!opts.available) return Promise.reject(new Error(SAVE_FILE_ERRORS.unavailable));
  const { gate } = opts;
  if (!gate.active()) {
    if (!gate.startAsking()) return Promise.reject(new Error(SAVE_FILE_ERRORS.asking));
    return (async () => {
      try {
        const prepared = await prepareOrRefuse(name, data, opts.resolveBlobUrl);
        if (!prepared.ok) throw new Error(prepared.reason);
        const env = opts.env();
        const run: { delivery?: Promise<{ saved: boolean }> } = {};
        const yes = await opts.ask(prepared.file.name, () => {
          run.delivery = deliverCardFile(prepared.file, env);
        });
        if (!yes || !run.delivery) return { saved: false };
        return await run.delivery;
      } finally {
        gate.doneAsking();
      }
    })();
  }
  const refused = gate.begin();
  if (refused) return Promise.reject(new Error(refused));
  return (async () => {
    const prepared = await prepareOrRefuse(name, data, opts.resolveBlobUrl);
    if (!prepared.ok) {
      gate.release();
      throw new Error(prepared.reason);
    }
    try {
      return await deliverCardFile(prepared.file, opts.env());
    } finally {
      gate.end();
    }
  })();
}
