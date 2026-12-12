// `import.meta.env` is injected by Vite at build time; guard the access so the
// module can also be imported in non-Vite contexts (Node test runner, SSR)
// without throwing at load.
const apiBase = import.meta.env?.VITE_API_URL || "";

/** Get the permanent public CDN URL for an asset by ID (always full URL) */
export function getAssetCdnUrl(assetId: string): string {
  const base = apiBase || (typeof window !== "undefined" ? window.location.origin : "");
  return `${base}/cdn/${assetId}`;
}

/**
 * Root-relative path to an asset's exact uploaded bytes. Cloudflare Polish
 * works on the plain `/cdn/{id}` path: once the edge has a polished copy, a
 * browser that accepts WebP gets a lossy WebP in place of a PNG, which smears
 * pixel art and sprite sheets (2026-11-21: a 96px, 6-colour path tile came
 * back as a 1,719-colour VP8 file). `/cdn/{id}/original` is sent with
 * `Cache-Control: no-transform`, so the edge passes it through untouched.
 * Card code (custom UI, canvases, sprite atlases) draws what its creator
 * uploaded, so its `@asset:` refs resolve here. Non-UUID ids keep the plain path.
 */
export function assetOriginalPath(assetId: string): string {
  return UUID_RE.test(assetId) ? `/cdn/${assetId}/original` : `/cdn/${assetId}`;
}

/** Absolute form of `assetOriginalPath`. */
export function getAssetOriginalUrl(assetId: string): string {
  const base = apiBase || (typeof window !== "undefined" ? window.location.origin : "");
  return `${base}${assetOriginalPath(assetId)}`;
}

function cdnBase(): string {
  return apiBase || (typeof window !== "undefined" ? window.location.origin : "");
}

const NO_CF_IMAGES_HOST_RE = /(^localhost$|^127\.|\.up\.railway\.app$)/i;

/** Whether `base` sits behind Cloudflare, i.e. `/cdn-cgi/image` resizes. */
function servesCloudflareImages(base: string): boolean {
  try {
    return !NO_CF_IMAGES_HOST_RE.test(new URL(base).hostname);
  } catch {
    return true;
  }
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ASSET_REF_RE =
  /^@asset:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** UTF-8 → base64url, matching Node's `Buffer.from(s, "utf-8").toString("base64url")`
 *  so the encoded key round-trips through the server's `/cdn/key/:encodedKey` route. */
function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Resolve a stored image reference (user/creator avatars, thumbnails, gallery
 * images) into a usable CDN URL. Synchronous mirror of the server's
 * `resolveImageCdn` so any endpoint that returns a raw S3 key still renders.
 *
 * Idempotent: already-resolved `http(s)`/`/cdn`/`data:`/`blob:` values pass
 * through unchanged, so resolving twice (server + here) is safe.
 * - null/empty            → undefined (lets <img>/Avatar fall back)
 * - http(s):// | /cdn/... → as-is
 * - data: | blob:         → as-is (local previews)
 * - @asset:{uuid}         → `/cdn/{uuid}`
 * - bare {uuid}           → `/cdn/{uuid}`
 * - raw S3 key            → `/cdn/key/{base64url}`
 */
export function resolveImageUrl(
  ref: string | null | undefined,
): string | undefined {
  if (!ref) return undefined;
  if (
    ref.startsWith("http") ||
    ref.startsWith("/cdn") ||
    ref.startsWith("data:") ||
    ref.startsWith("blob:")
  ) {
    return ref;
  }
  const assetMatch = ASSET_REF_RE.exec(ref);
  if (assetMatch) return `${cdnBase()}/cdn/${assetMatch[1]}`;
  if (UUID_RE.test(ref)) return `${cdnBase()}/cdn/${ref}`;
  return `${cdnBase()}/cdn/key/${toBase64Url(ref)}`;
}

/**
 * Absolute variant of `resolveImageUrl` for cross-origin consumers — values
 * pushed into the sandbox iframe resolve root-relative `/cdn/...` against the
 * SANDBOX origin (wrong host → broken image), so prefix the app origin here.
 */
export function absoluteImageUrl(ref: string | null | undefined): string | null {
  const url = resolveImageUrl(ref);
  if (!url) return null;
  return url.startsWith("/") ? `${cdnBase()}${url}` : url;
}

/**
 * Edge-resized variant of a CDN image for card/grid rendering, via Cloudflare
 * Image Transformations (`/cdn-cgi/image/<options>/<same-zone-path>`).
 *
 * Cards render at ~400px but originals run 150–300KB+ (measured live
 * 2026-06-10); a sized `format=auto` variant is ~30–60KB. `onerror=redirect`
 * makes the edge serve the ORIGINAL whenever a transform fails (unsupported
 * format, oversize source), and <CroppedImage> keeps a client-side onError
 * fallback for the feature-disabled case, where /cdn-cgi/image/* 404s.
 *
 * `quality=85` is Cloudflare's own default. The edge never upscales
 * (`fit=scale-down` default), so an undersized `width` means the BROWSER
 * upscales — visibly blurry on DPR-1 monitors. Pick `width` ≥ the largest
 * CSS pixel width the slot can render at.
 *
 * Only same-zone /cdn/ images are wrapped — data:/blob:/foreign hosts pass
 * through untouched.
 */
export function cardImageUrl(
  ref: string | null | undefined,
  width = 480,
  opts: { still?: boolean; blur?: number } = {},
): string | undefined {
  const url = resolveImageUrl(ref);
  if (!url) return undefined;
  const base = cdnBase();
  // /cdn-cgi/image is Cloudflare's resizer; hosts that are not behind
  // Cloudflare (Railway preview domains, localhost) answer it with the SPA
  // page, so every cover there rendered broken. Use the plain URL instead.
  if (!servesCloudflareImages(base)) return url;
  let path: string | null = null;
  if (url.startsWith("/cdn/")) path = url;
  else if (base && url.startsWith(`${base}/cdn/`)) path = url.slice(base.length);
  if (!path) return url;
  // anim=false: the first frame only. Cloudflare passes an animated GIF through
  // as a GIF at any width (a 480px cover measured 12MB, and a 51MB one came
  // back untouched), while the still is ~18KB.
  const still = opts.still ? ",anim=false" : "";
  // blur: the resizer blurs the picture itself (radius in output pixels, at most 250).
  const blur = opts.blur ? `,blur=${Math.min(250, Math.max(1, Math.round(opts.blur)))}` : "";
  return `${base}/cdn-cgi/image/width=${width},quality=85,format=auto${still}${blur},onerror=redirect${path}`;
}

/**
 * A small copy of a cover that the resizer has already blurred, to be stretched behind something as a wash of
 * its colours. Nothing where the resizer is not serving (localhost, preview hosts): the caller draws no wash
 * there instead of blurring in the browser. A CSS blur over a screen-sized picture is what froze old iPhones
 * on the play page's opening screen (features/chat/play-opening.tsx).
 */
export function blurredCoverWash(ref: string | null | undefined): string | undefined {
  const url = cardImageUrl(ref, 64, { still: true, blur: 12 });
  return url && url.includes("/cdn-cgi/image/") ? url : undefined;
}

/** A cover key marked animated at upload (`<uuid>.anim.webp`), or any GIF. */
const ANIMATED_KEY_RE = /(\.gif|\.anim\.[a-z0-9]+)$/i;

/** The public image is a bounded poster; its video is served by cover-preview. */
export function isMotionCoverRef(ref: string | null | undefined): boolean {
  if (!ref) return false;
  const match = /\/cdn\/key\/([A-Za-z0-9_-]+)/.exec(ref);
  try {
    const key = match ? atob(match[1]!.replace(/-/g, "+").replace(/_/g, "/")) : ref.split("?")[0]!;
    return key.endsWith(".motion.anim.image");
  } catch { return false; }
}

/**
 * Whether an image ref points at an animated cover. API payloads carry covers
 * as `/cdn/key/<base64url key>`, so the key (and its extension) is decoded
 * from the path. Static WebP covers are not marked and return false, so they
 * are never fetched twice.
 */
export function isAnimatedImageRef(ref: string | null | undefined): boolean {
  if (!ref) return false;
  const m = /\/cdn\/key\/([A-Za-z0-9_-]+)/.exec(ref);
  if (!m) return ANIMATED_KEY_RE.test(ref.split("?")[0]!);
  try {
    const b64 = m[1]!.replace(/-/g, "+").replace(/_/g, "/");
    return ANIMATED_KEY_RE.test(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)));
  } catch {
    return false;
  }
}

/** Static list previews use the approved 800px variant. Keep known animations
 * on their original URL; downloads, viewers and creator crop rendering do not
 * use this helper. `width` is physical pixels, including the retina allowance. */
export function thumbnailImageUrl(ref: string | null | undefined, width = 800): string | undefined {
  return isAnimatedImageRef(ref) ? resolveImageUrl(ref) : cardImageUrl(ref, width);
}

/**
 * Undo a /cdn-cgi/image/ transform prefix — the client-side fallback target
 * when the transformation endpoint itself is unavailable (feature toggled
 * off → 404, which `onerror=redirect` cannot catch).
 */
export function originalImageUrl(url: string): string {
  const m = /^(.*?)\/cdn-cgi\/image\/[^/]+(\/cdn\/.*)$/.exec(url);
  return m ? `${m[1]}${m[2]}` : url;
}

/** Managed card motion is discovered from bytes, including unmarked legacy WebP assets. */
export function coverPreviewUrl(ref: string): string | undefined {
  const url = resolveImageUrl(ref);
  const base = cdnBase();
  if (!url || (!servesCloudflareImages(base) && !isMotionCoverRef(ref))) return undefined;
  const path = url.startsWith("/cdn/") ? url : base && url.startsWith(`${base}/cdn/`) ? url.slice(base.length) : "";
  if (!/^\/cdn\/(?:key\/[A-Za-z0-9_-]+|[0-9a-f-]{36})$/i.test(path)) return undefined;
  return `${base}${path}/cover-preview`;
}

/**
 * `<img onError>` handler for any src produced by `cardImageUrl`: swap back to
 * the untransformed original. The transform endpoint does not exist off
 * Cloudflare (local dev, or the feature toggled off), where it 404s — and
 * `onerror=redirect` cannot cover that case because it never runs.
 *
 * Self-terminating: after the swap `originalImageUrl` is a no-op on the new
 * src, so a genuinely broken image fails once instead of looping.
 */
export function fallbackToOriginalOnError(event: {
  currentTarget: HTMLImageElement;
}): void {
  const img = event.currentTarget;
  const original = originalImageUrl(img.src);
  if (original !== img.src) img.src = original;
}

/**
 * Resolve an asset reference to a usable URL.
 * - `http://...` or `https://...` → returned as-is
 * - `@asset:{uuid}` → resolved to permanent CDN URL `/cdn/{uuid}`
 *   (`/cdn/{uuid}/original` with `original: true`, see `assetOriginalPath`)
 * - Anything else → returned as-is
 */
export async function resolveAssetUrl(ref: string, opts: { original?: boolean } = {}): Promise<string> {
  if (!ref) return ref;

  // Already a full URL
  if (ref.startsWith("http://") || ref.startsWith("https://")) return ref;

  // Asset reference: @asset:{id} → permanent CDN URL (no API round-trip needed)
  if (ref.startsWith("@asset:")) {
    const assetId = ref.slice(7);
    return opts.original ? getAssetOriginalUrl(assetId) : getAssetCdnUrl(assetId);
  }

  return ref;
}

/**
 * Resolve all `@asset:{id}` references in a string to presigned URLs.
 * Used for display transform replacements.
 */
export async function resolveAssetRefs(text: string, opts: { original?: boolean } = {}): Promise<string> {
  const pattern = /@asset:([a-f0-9-]+)/g;
  const matches = [...text.matchAll(pattern)];
  if (matches.length === 0) return text;

  let result = text;
  for (const match of matches) {
    const ref = match[0]; // @asset:{id}
    const resolved = await resolveAssetUrl(ref, opts);
    result = result.replace(ref, resolved);
  }
  return result;
}
