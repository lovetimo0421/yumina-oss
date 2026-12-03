import sharp, { type Metadata } from "sharp";
import { and, eq } from "drizzle-orm";
import type { GenerationErrorCode } from "@yumina/shared";
import { db } from "../../db/index.js";
import { userAssets } from "../../db/schema.js";
import { getObjectBuffer } from "../s3.js";

export const MAX_REFERENCE_BYTES = 20 * 1024 * 1024;
export const MAX_REFERENCE_PIXELS = 40_000_000;

export class GenerationReferenceError extends Error {
  constructor(readonly code: GenerationErrorCode, readonly status: 400 | 404 | 503 = 400) { super(code); }
}

/** Inspect actual stored bytes, never the uploader's filename, MIME or size. */
export async function readGenerationReference(userId: string, assetId: string) {
  const [asset] = await db.select().from(userAssets)
    .where(and(eq(userAssets.id, assetId), eq(userAssets.userId, userId)));
  if (!asset || asset.type !== "image") throw new GenerationReferenceError("REFERENCE_NOT_FOUND", 404);
  let buffer: Buffer;
  try {
    ({ buffer } = await getObjectBuffer(asset.url, { signal: AbortSignal.timeout(30_000), maxBytes: MAX_REFERENCE_BYTES }));
  } catch (error) {
    if (error instanceof Error && error.message === "S3 object too large") throw new GenerationReferenceError("REFERENCE_TOO_LARGE");
    throw new GenerationReferenceError("REFERENCE_UNAVAILABLE", 503);
  }
  if (buffer.byteLength > MAX_REFERENCE_BYTES) throw new GenerationReferenceError("REFERENCE_TOO_LARGE");
  let metadata: Metadata;
  try { metadata = await sharp(buffer, { limitInputPixels: false }).metadata(); }
  catch { throw new GenerationReferenceError("REFERENCE_FORMAT"); }
  if (!["png", "jpeg", "webp"].includes(metadata.format ?? "")) throw new GenerationReferenceError("REFERENCE_FORMAT");
  const pixels = (metadata.width ?? 0) * (metadata.height ?? 0) * (metadata.pages ?? 1);
  if (!Number.isSafeInteger(pixels) || pixels <= 0 || pixels > MAX_REFERENCE_PIXELS) {
    throw new GenerationReferenceError("REFERENCE_DIMENSIONS");
  }
  return { buffer, extension: metadata.format!, mime: `image/${metadata.format}` };
}

const PROVIDER_REFERENCE_EDGE = 2048;
const PROVIDER_REFERENCE_BYTES = 2 * 1024 * 1024;

/** What we send the model, not what we store. A reference guides style and
 *  layout; its full resolution only slows the provider. Measured 2026-09-22 on
 *  Seedream Pro, 16:9 2K, one prompt, both runs concurrent: a creator's 2704x1520
 *  PNG sent raw (9.0MB) died at 129s with Cloudflare 524; the same image at
 *  2048px JPEG (0.9MB) rendered in 91s. */
export async function prepareProviderReference(image: { buffer: Buffer; mime: string }): Promise<{ buffer: Buffer; mime: string }> {
  try {
    const metadata = await sharp(image.buffer, { limitInputPixels: MAX_REFERENCE_PIXELS }).metadata();
    const edge = Math.max(metadata.width ?? 0, metadata.height ?? 0);
    if (edge <= PROVIDER_REFERENCE_EDGE && image.buffer.byteLength <= PROVIDER_REFERENCE_BYTES) return image;
    const buffer = await sharp(image.buffer, { limitInputPixels: MAX_REFERENCE_PIXELS, failOn: "none" })
      .rotate()
      .resize({ width: PROVIDER_REFERENCE_EDGE, height: PROVIDER_REFERENCE_EDGE, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 90 })
      .toBuffer();
    return { buffer, mime: "image/jpeg" };
  } catch {
    // An image we cannot re-encode still passed validation; send it as before.
    return image;
  }
}
