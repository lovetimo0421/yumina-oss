import { Hono } from "hono";
import type { Context } from "hono";
import { sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { isS3Configured, getObject, getObjectBufferLimited, headObject, putObject, deleteObject } from "../lib/s3.js";
import { Readable } from "node:stream";
import { publicAssetCacheControl, publicAssetEdgeCacheControl } from "../lib/public-asset-cache.js";
import { cacheTagsForKey } from "../lib/edge-purge.js";
import { isPublicCdnKey, resolvePublicCdnKey } from "../lib/cdn-key-policy.js";
import { createCoverPreviewService } from "../lib/cover-preview.js";
import { readObjectBodyLimited } from "../lib/read-object-limited.js";
import { publicRigCharacter } from "../lib/rig/characters.js";

// In-memory LRU cache: assetId → s3Key
// Assets are immutable, so the mapping never changes.
const S3_KEY_CACHE_MAX = 10_000;
const s3KeyCache = new Map<string, string>();

function getCachedS3Key(assetId: string): string | undefined {
  const value = s3KeyCache.get(assetId);
  if (value !== undefined) {
    // Move to end (most recently used) by re-inserting
    s3KeyCache.delete(assetId);
    s3KeyCache.set(assetId, value);
  }
  return value;
}

function setCachedS3Key(assetId: string, s3Key: string): void {
  // Evict oldest entry if at capacity
  if (s3KeyCache.size >= S3_KEY_CACHE_MAX) {
    const oldest = s3KeyCache.keys().next().value!;
    s3KeyCache.delete(oldest);
  }
  s3KeyCache.set(assetId, s3Key);
}

const cdnRoutes = new Hono();
const coverPreviews = createCoverPreviewService({
  head: headObject,
  write: putObject,
  remove: deleteObject,
  read: async (key, limit, headerOnly) => {
    if (!headerOnly) return getObjectBufferLimited(key, limit);
    const object = await getObject(key, { range: `bytes=0-${limit - 1}`, signal: AbortSignal.timeout(15_000) });
    return readObjectBodyLimited(object.body as AsyncIterable<Uint8Array> & { destroy?: () => void }, object.contentLength, limit);
  },
});

async function coverPreview(c: Context, key: string | null, video: boolean): Promise<Response> {
  if (!key || !isPublicCdnKey(key)) return c.json({ error: "Asset not found" }, 404);
  applyCdnCors(c);
  c.header("Cache-Control", "no-store");
  try {
    const preview = await coverPreviews.get(key);
    if (!video) return c.json({ kind: preview.kind });
    if (preview.kind !== "video" || !preview.key) return c.json({ error: "Preview not ready" }, 404);
    return streamS3Object(c, preview.key, "Cover preview stream error:");
  } catch {
    return c.json({ error: "Asset not found" }, 404);
  }
}

function decodedPublicKey(value: string): string | null {
  const key = Buffer.from(value, "base64url").toString("utf-8");
  return value.length <= 4096 && isPublicCdnKey(key) ? key : null;
}

// A live character as cards name it (@rig:<id>): the pack it shows now and the creator's settings. Small and public
// like the packs; never cached for long, since the creator changes either from the generation page.
cdnRoutes.get("/rig/:id", async (c) => {
  const found = await publicRigCharacter(c.req.param("id"));
  c.header("Cache-Control", "public, max-age=15");
  if (!found) return c.json({ error: "Not found" }, 404);
  return c.json(found);
});

cdnRoutes.get("/key/:encodedKey/cover-preview", c => coverPreview(c, decodedPublicKey(c.req.param("encodedKey")), false));
cdnRoutes.get("/key/:encodedKey/cover-preview.mp4", c => coverPreview(c, decodedPublicKey(c.req.param("encodedKey")), true));
cdnRoutes.get("/:assetId/cover-preview", async c => coverPreview(c, await assetKey(c.req.param("assetId")), false));
cdnRoutes.get("/:assetId/cover-preview.mp4", async c => coverPreview(c, await assetKey(c.req.param("assetId")), true));

// Allowed S3 key prefixes (defense-in-depth against arbitrary key access)

/**
 * CORS for the public asset route.
 *
 * The card sandbox is an `allow-scripts` iframe with an OPAQUE origin, so every
 * request it makes here is cross-origin. Plain `<img>` display never needed
 * this — the browser paints a cross-origin image happily. But a WebGL texture
 * upload does: `texImage2D` refuses a non-origin-clean image, and three.js's
 * loaders request with `crossOrigin="anonymous"`. Without this header a 3D card
 * simply cannot use anything from the asset library, which is why every 3D card
 * so far has had to generate its textures in code.
 *
 * Safe to open: this route is already public and unauthenticated — anyone can
 * `curl` these bytes today. `*` only adds *scripted* cross-origin reads of data
 * that was never protected. It must NOT be widened to reflect an Origin with
 * credentials, and this route must never start honoring cookies.
 */
function applyCdnCors(c: Context): void {
  c.header("Access-Control-Allow-Origin", "*");
  // Media seeking + progress UIs need these readable cross-origin; without the
  // allowlist the browser hides them from script even on a successful response.
  c.header("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges, ETag, Content-Encoding, X-Uncompressed-Length");
  // `Vary: Origin` is deliberately omitted: the value is a constant `*`, so
  // varying would only fragment the Cloudflare cache for no behavioral gain.
}

// Range is only CORS-safelisted for simple `bytes=a-b` forms, so media players
// issuing anything richer will preflight. Answer it here rather than 404-ing.
cdnRoutes.options("/*", (c) => {
  applyCdnCors(c);
  c.header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  c.header("Access-Control-Allow-Headers", "Range, Content-Type");
  c.header("Access-Control-Max-Age", "86400");
  return c.body(null, 204);
});

// GET /cdn/key/:encodedKey — public, permanent URL for raw S3 keys
// Used for thumbnails, gallery images, user avatars that don't have asset table entries.
// The key is base64url-encoded to be URL-safe.
cdnRoutes.get("/key/:encodedKey", async (c) => {
  if (!isS3Configured()) {
    return c.json({ error: "Asset storage not configured" }, 503);
  }

  const encodedKey = c.req.param("encodedKey");

  let s3Key: string;
  try {
    s3Key = Buffer.from(encodedKey, "base64url").toString("utf-8");
  } catch {
    return c.json({ error: "Invalid key encoding" }, 400);
  }

  if (!s3Key || !s3Key.includes("/")) {
    return c.json({ error: "Invalid key" }, 400);
  }

  if (!isPublicCdnKey(s3Key)) {
    return c.json({ error: "Invalid key prefix" }, 400);
  }

  return streamS3Object(c, s3Key, "CDN key proxy error:");
});

// GET /cdn/tts/:hash — synthesized voice readouts (content-addressed cache).
// The hash is sha256(model|voice|text): knowing it requires knowing the exact
// text already, so this is a capability URL — same access model as /:assetId.
// Range support comes free from streamS3Object (audio seeking).
cdnRoutes.get("/tts/:hash", async (c) => {
  if (!isS3Configured()) {
    return c.json({ error: "Asset storage not configured" }, 503);
  }
  const hash = c.req.param("hash");
  if (!/^[a-f0-9]{64}$/.test(hash)) {
    return c.json({ error: "Invalid hash" }, 400);
  }
  return streamS3Object(c, `tts/${hash}.mp3`, "CDN TTS proxy error:");
});

/** RFC 9110 weak comparison of an If-None-Match header against one entity tag. */
export function etagMatches(header: string, etag: string): boolean {
  const bare = (tag: string) => tag.trim().replace(/^W\//, "");
  const target = bare(etag);
  return header.split(",").some(candidate => candidate.trim() === "*" || bare(candidate) === target);
}

/**
 * Stream an S3 object through, honoring Range requests (audio/video seeks no
 * longer re-download from byte zero — S3 itself slices and answers 206 with
 * Content-Range; we forward both ways verbatim). Accept-Ranges advertises
 * support so players issue ranged requests at all.
 */
export async function streamS3Object(
  c: Context,
  s3Key: string,
  errorLogPrefix: string,
  readObject: typeof getObject = getObject,
  options: { preserveBytes?: boolean } = {},
): Promise<Response> {
  const range = c.req.header("range");
  // Cloudflare holds an asset for five minutes and then asks whether its copy is
  // still good. Answering 304 costs a header; answering 200 re-sent the whole
  // file through this process every time. Ranged requests keep their own path.
  const ifNoneMatch = range ? undefined : c.req.header("if-none-match");
  const notModified = (etag: string) => {
    applyCdnCors(c);
    const cacheControl = publicAssetCacheControl(s3Key);
    c.header("Cache-Control", options.preserveBytes ? `${cacheControl}, no-transform` : cacheControl);
    c.header("Cloudflare-CDN-Cache-Control", publicAssetEdgeCacheControl(s3Key));
    c.header("Cache-Tag", cacheTagsForKey(s3Key));
    c.header("ETag", etag);
    return new Response(null, { status: 304, headers: c.res.headers });
  };
  try {
    const { body, contentType, contentLength, contentRange, etag, contentEncoding, decodedLength } = await readObject(
      s3Key,
      range ? { range } : ifNoneMatch ? { ifNoneMatch } : undefined,
    );

    if (!body) {
      return c.json({ error: "Asset body empty" }, 502);
    }
    // Storage that does not evaluate the condition itself (local disk) still
    // answers with the tag, so the comparison happens here.
    if (ifNoneMatch && etag && etagMatches(ifNoneMatch, etag)) {
      (body as { destroy?: () => void }).destroy?.();
      return notModified(etag);
    }

    applyCdnCors(c);
    c.header("Content-Type", contentType);
    if (contentEncoding) c.header("Content-Encoding", contentEncoding);
    if (contentEncoding && decodedLength && s3Key.startsWith('worlds/pvz-previews/'))
      c.header("X-Uncompressed-Length", String(decodedLength));
    // User-owned objects can be removed during account deletion. Browsers must
    // revalidate instead of keeping an immutable one-year copy; the edge may
    // cache briefly for performance, bounding post-deletion availability.
    //
    // Cloudflare answers this policy with `warning: cf-images 299
    // "cache-control is too restrictive"` — it cannot hold the resized variants
    // it builds, so thumbnail grids re-derive on every visit. Relaxing the TTL
    // only for the resizing subrequest needs a signal a client cannot forge:
    // `Via: image-resizing` is attacker-settable on this public route, and the
    // long-lived response would then be cached under that URL for everyone.
    // Doing it safely means a Cloudflare-side rule (strip inbound Via, or set a
    // secret header), so it stays out of this change.
    // Material data (normal/roughness maps) must not be recompressed by an
    // intermediary. The explicit original route keeps the same deletion-aware TTL.
    const cacheControl = publicAssetCacheControl(s3Key);
    c.header("Cache-Control", options.preserveBytes ? `${cacheControl}, no-transform` : cacheControl);
    // The edge's own rule travels apart from the browser's (lib/public-asset-cache.ts).
    c.header("Cloudflare-CDN-Cache-Control", publicAssetEdgeCacheControl(s3Key));
    // Names this file and its folders to the edge, so a delete can purge it
    // whatever URL it was fetched by. Cloudflare strips it before the visitor.
    c.header("Cache-Tag", cacheTagsForKey(s3Key));
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Accept-Ranges", "bytes");
    if (etag) c.header("ETag", etag);
    if (contentLength != null) {
      c.header("Content-Length", String(contentLength));
    }
    let status = 200;
    if (range && contentRange) {
      c.header("Content-Range", contentRange);
      status = 206;
    }

    const stream = body instanceof Readable ? (Readable.toWeb(body) as ReadableStream) : (body as ReadableStream);
    return new Response(stream, { status, headers: c.res.headers });
  } catch (err: any) {
    if (ifNoneMatch && err?.$metadata?.httpStatusCode === 304) return notModified(ifNoneMatch);
    if (err?.name === "NoSuchKey" || err?.$metadata?.httpStatusCode === 404) {
      return c.json({ error: "Asset file not found in storage" }, 404);
    }
    // An unsatisfiable range (seek past EOF) comes back from S3 as 416.
    if (err?.$metadata?.httpStatusCode === 416) {
      return c.json({ error: "Requested range not satisfiable" }, 416);
    }
    console.error(errorLogPrefix, err);
    return c.json({ error: "Failed to fetch asset" }, 502);
  }
}

// GET /cdn/:assetId — public, permanent URL for any asset
// No auth required — UUID is unguessable. CDN-friendly cache headers.
async function serveAssetById(c: Context, assetId: string, preserveBytes = false): Promise<Response> {
  if (!isS3Configured()) {
    return c.json({ error: "Asset storage not configured" }, 503);
  }

  const s3Key = await assetKey(assetId);

  if (!s3Key || !isPublicCdnKey(s3Key)) {
    return c.json({ error: "Asset not found" }, 404);
  }

  return streamS3Object(c, s3Key, "CDN proxy error:", getObject, { preserveBytes });
}

async function assetKey(assetId: string): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/i.test(assetId)) return null;
  return resolvePublicCdnKey(getCachedS3Key(assetId) ?? null, async () => {
    // Single query across the asset tables; a deleted library file that saved
    // versions still reference keeps serving from retention.
    const result = await db.execute(sql`
      SELECT url FROM assets WHERE id = ${assetId}
      UNION ALL
      SELECT url FROM user_assets WHERE id = ${assetId}
      UNION ALL
      SELECT url FROM retained_user_asset_files WHERE asset_id = ${assetId}
      LIMIT 1
    `);

    const rows = result.rows as Array<{ url: string }>;
    return rows[0]?.url ?? null;
  }, (key) => setCachedS3Key(assetId, key));

}

cdnRoutes.get("/:assetId", (c) => serveAssetById(c, c.req.param("assetId")));
// A distinct path keeps original bytes separate from previously optimized cache
// entries, including installations whose cache key ignores query parameters.
cdnRoutes.get("/:assetId/original", (c) => serveAssetById(c, c.req.param("assetId"), true));

export { cdnRoutes };
