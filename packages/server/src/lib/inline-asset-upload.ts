import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { assetFolders, assetReferences, worldFolderBindings } from "../db/schema.js";
import { putObject } from "./s3.js";
import { canEdit, getWorldAccess } from "./world-collaborators.js";
import { callRoute, creator, type Who } from "./mcp/in-process.js";
import { parseToolArgs } from "./studio-tools/parse-tool-args.js";
import { inlineAssetFailureMessage, saveInlineAssets, type InlineFile, type InlineUpload, type InlineUploadResult } from "./inline-assets.js";

/**
 * Inline files from a save, filed in the saver's library through the
 * library's own upload routes, run in-process as them (the way an outside
 * AI's upload_media is). So these pass exactly what a file picked in the
 * Library does: allowed types only, picture size and re-encoding, the plan's
 * storage, the hourly upload budget.
 */

/** Where they go when the card has no folder of the saver's bound to it. */
export const INLINE_ASSET_FOLDER = "Images from card code";

/** The card's first bound folder that is the saver's own (where its
 *  generated pictures go too), else one root folder for these. */
async function inlineAssetFolder(userId: string, worldId: string | null): Promise<string | null> {
  if (worldId) {
    const [binding] = await db.select({ folderId: worldFolderBindings.folderId }).from(worldFolderBindings)
      .innerJoin(assetFolders, eq(assetFolders.id, worldFolderBindings.folderId))
      .where(and(eq(worldFolderBindings.worldId, worldId), eq(assetFolders.userId, userId)))
      .orderBy(asc(worldFolderBindings.createdAt)).limit(1);
    if (binding) return binding.folderId;
  }
  const find = async () => (await db.select({ id: assetFolders.id }).from(assetFolders)
    .where(and(eq(assetFolders.userId, userId), isNull(assetFolders.parentFolderId),
      sql`lower(trim(${assetFolders.name})) = ${INLINE_ASSET_FOLDER.toLowerCase()}`))
    .orderBy(asc(assetFolders.createdAt)).limit(1))[0]?.id ?? null;
  const found = await find();
  if (found) return found;
  const [created] = await db.insert(assetFolders).values({ userId, name: INLINE_ASSET_FOLDER, parentFolderId: null }).returning();
  return created?.id ?? (await find());
}

/** A request id made from the file's bytes: the upload routes key an asset
 *  by it, so the same picture saved again (in this card or another) is the
 *  asset already in the library, not a second copy. */
function contentRequestId(sha256: string): string {
  const h = sha256.slice(0, 32).split("");
  h[12] = "4";
  h[16] = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  const s = h.join("");
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20, 32)}`;
}

function fileLabel(cardName: string | null | undefined): string {
  const clean = (cardName ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  return clean || "card";
}

/** What a refused upload means for the creator, in their terms. */
export function uploadRefusal(status: number, error: unknown, filename: string, code?: unknown): string {
  const text = typeof error === "string" ? error : "";
  if (status === 413 && /storage limit/i.test(text)) return `${filename} doesn't fit in your library (your plan's storage limit). Delete files you don't use or upgrade, then save again`;
  if (/storage limit/i.test(text)) return `${filename} doesn't fit in your library. ${text}`;
  // Too many of this person's uploads are in flight at once (the Library's
  // own, or another save's): a wait of seconds, not the hourly budget.
  if (code === "UPLOAD_BUSY") return `${filename}: other uploads of yours are still in progress. Wait a few seconds and save again`;
  if (status === 429) return `${filename}: you've uploaded as many files as allowed for now. Wait a few minutes and save again`;
  if (status === 503 && !text) return `${filename}: file storage isn't available right now. Try again in a moment`;
  return `${filename}: ${text || `the upload was refused (${status})`}`;
}

type AssetRoutePath = "/upload-url" | "/" | "/release-upload";
type AssetRoutePost = (as: Who, path: AssetRoutePath, body: unknown) => ReturnType<typeof callRoute>;

/** POST one of the library's upload routes in-process as `as`. */
export const postUserAssetRoute: AssetRoutePost = async (as, path, body) => {
  const { userAssetRoutes: routes } = await import("../routes/user-assets.js");
  return callRoute(routes, { method: "POST", pattern: path, url: path, who: as, json: body });
};

/** An uploader filing into `userId`'s library, each file also linked to the card.
 *  `deps` swaps the storage write and the route calls (tests). */
export function libraryInlineUpload(
  ctx: { userId: string; worldId: string | null; cardName?: string | null },
  deps: { put?: typeof putObject; post?: AssetRoutePost } = {},
): InlineUpload {
  let who: Promise<Who | null> | null = null;
  let folder: Promise<string | null> | null = null;
  const post = deps.post ?? postUserAssetRoute;
  const put = deps.put ?? putObject;

  return async (file: InlineFile): Promise<InlineUploadResult> => {
    who ??= creator(ctx.userId);
    const as = await who;
    if (!as) return { ok: false, error: "your account could not be found" };
    folder ??= inlineAssetFolder(ctx.userId, ctx.worldId).catch(() => null);
    const folderId = await folder;
    const filename = `${fileLabel(ctx.cardName)}-${file.sha256.slice(0, 8)}.${file.ext}`;

    let requestId = contentRequestId(file.sha256);
    let prepared = await post(as, "/upload-url", { filename, contentType: file.mimeType, type: file.kind, requestId, sizeBytes: file.bytes.length });
    if (prepared.status === 409) {
      // An unfinished upload of these bytes under another name holds the
      // content's id for a few minutes; this one goes under its own.
      requestId = crypto.randomUUID();
      prepared = await post(as, "/upload-url", { filename, contentType: file.mimeType, type: file.kind, requestId, sizeBytes: file.bytes.length });
    }
    const data = prepared.json?.data as { key?: string; asset?: { id: string } } | undefined;
    if (prepared.status >= 400 || !data) return { ok: false, error: uploadRefusal(prepared.status, prepared.json?.error, filename, prepared.json?.code) };

    let assetId = data.asset?.id;
    if (!assetId) {
      if (!data.key) return { ok: false, error: uploadRefusal(500, null, filename) };
      const key = data.key;
      // A reserved upload holds one of the person's few concurrent upload
      // slots until it registers or expires (10 minutes). One that fails here
      // gives its slot back, or two failed saves would block every upload of
      // theirs, the Library's included, until then.
      const release = () => post(as, "/release-upload", { requestId, key })
        .catch((error) => { console.warn("[inline-assets] release failed", error instanceof Error ? error.message : error); });
      try {
        await put(key, file.bytes, file.mimeType, { signal: AbortSignal.timeout(30_000) });
      } catch (error) {
        console.warn("[inline-assets] storing failed", error instanceof Error ? error.message : error);
        await release();
        return { ok: false, error: `${filename}: storing it failed. Try saving again in a moment` };
      }
      let registered: Awaited<ReturnType<AssetRoutePost>>;
      try {
        registered = await post(as, "/", {
          key, filename, type: file.kind, mimeType: file.mimeType, sizeBytes: file.bytes.length, requestId, folderId,
        });
      } catch (error) {
        console.warn("[inline-assets] filing failed", error instanceof Error ? error.message : error);
        await release();
        return { ok: false, error: `${filename}: filing it in your library failed. Try saving again in a moment` };
      }
      const row = registered.json?.data as { id?: string } | undefined;
      if (registered.status >= 400 || !row?.id) {
        await release();
        return { ok: false, error: uploadRefusal(registered.status, registered.json?.error, filename, registered.json?.code) };
      }
      assetId = row.id;
    }

    // The card's asset list (Library → this card) shows what it uses.
    if (ctx.worldId) {
      try {
        // Linked only to a card the uploader may edit; every caller checks this
        // first, and this keeps a missed check from listing an asset on a stranger's card.
        const access = await getWorldAccess(ctx.userId, ctx.worldId);
        if (!canEdit(access)) return { ok: true, assetId };
        const [linked] = await db.select({ id: assetReferences.id }).from(assetReferences)
          .where(and(eq(assetReferences.worldId, ctx.worldId), eq(assetReferences.assetId, assetId))).limit(1);
        if (!linked) await db.insert(assetReferences).values({ worldId: ctx.worldId, assetId });
      } catch { /* the link is a convenience; the ref in the card is what renders */ }
    }
    return { ok: true, assetId };
  };
}

/** Tools whose argument names say "what is there now", matched as written. */
const skipOldText = (key: string) => key.startsWith("old");

/**
 * A Studio assistant's or outside AI's write calls with their inline files
 * filed in the library and refs in their place, before the calls are applied.
 * A call whose file can't be stored carries the reason (`inlineAssetError`),
 * which the executor reports as that call's error.
 */
export async function withInlineAssetsSaved<T extends { function: { name: string; arguments: string } }>(
  calls: readonly T[],
  ctx: { userId: string; worldId: string; cardName?: string | null },
): Promise<Array<T & { inlineAssetError?: string }>> {
  if (!calls.some((c) => typeof c.function.arguments === "string" && c.function.arguments.includes(";base64,"))) return [...calls];
  const upload = libraryInlineUpload(ctx);
  // One upload per file across the step's calls.
  const done = new Map<string, Promise<InlineUploadResult>>();
  const once: InlineUpload = (file) => {
    let p = done.get(file.sha256);
    if (!p) { p = upload(file); done.set(file.sha256, p); }
    return p;
  };
  const out: Array<T & { inlineAssetError?: string }> = [];
  for (const call of calls) {
    if (!call.function.arguments.includes(";base64,")) { out.push(call); continue; }
    let args: unknown;
    try { args = parseToolArgs(call.function.arguments); } catch { out.push(call); continue; }
    const saved = await saveInlineAssets(args, once, { skipKey: skipOldText });
    if (!saved.ok) { out.push({ ...call, inlineAssetError: inlineAssetFailureMessage(saved.error) }); continue; }
    out.push(saved.saved > 0 ? { ...call, function: { ...call.function, arguments: JSON.stringify(saved.value) } } : call);
  }
  return out;
}
