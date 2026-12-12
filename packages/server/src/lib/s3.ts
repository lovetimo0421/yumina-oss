/**
 * Asset storage facade.
 *
 * Historically a thin AWS SDK wrapper; now it fronts two backends behind the
 * same export names so the 13 consumers never had to change:
 *
 *   "s3"    — the three AWS_* vars are set (yumina.io, any S3-compatible bucket)
 *   "local" — no bucket, but this is the local edition or a dev run:
 *             `LocalDiskStorage` under STORAGE_DIR, uploads via /storage/upload
 *   "none"  — hosted production without a bucket: every route 503s as before
 *
 * The S3 client is constructed lazily, so importing this module without AWS
 * credentials never touches the SDK.
 */
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  CopyObjectCommand,
  type GetObjectCommandOutput,
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  ListMultipartUploadsCommand,
  ListPartsCommand,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { readObjectBodyLimited } from "./read-object-limited.js";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { Readable } from "node:stream";
import { env, IS_DEV, IS_LOCAL_EDITION, PUBLIC_ORIGIN, STORAGE_DIR } from "./env.js";
import { LocalDiskStorage } from "./storage/local-disk.js";
import { copyAndVerifyObject, type VerifiedCopyMetadata } from "./s3-copy-verification.js";
import { edgePurge } from "./edge-purge.js";

export type StorageKind = "s3" | "local" | "none";

/** Which backend answers storage calls right now. */
export function storageKind(): StorageKind {
  if (env.AWS_S3_BUCKET_NAME && env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY) return "s3";
  if (IS_LOCAL_EDITION || IS_DEV) return "local";
  return "none";
}

/**
 * True when SOME storage backend is configured — S3 or local disk. The name
 * predates the local backend and is kept because every asset route gates on
 * it; read it as "asset storage is available".
 */
export function isS3Configured(): boolean {
  return storageKind() !== "none";
}

// ---------------------------------------------------------------------------
// Local-disk backend (lazy singleton bound to env)
// ---------------------------------------------------------------------------

let _local: LocalDiskStorage | null = null;

/** The env-bound on-disk backend. Only meaningful when `storageKind() === "local"`. */
export function getLocalDiskStorage(): LocalDiskStorage {
  if (!_local) {
    _local = new LocalDiskStorage({
      root: STORAGE_DIR,
      publicOrigin: PUBLIC_ORIGIN,
      secret: env.BETTER_AUTH_SECRET,
    });
  }
  return _local;
}

/** Verify a `/storage/upload?token=` token minted by `generateUploadUrl` in local mode. */
export function verifyUploadToken(token: string): { key: string; contentType: string } | null {
  return getLocalDiskStorage().verifyUploadToken(token);
}

function useLocal(): boolean {
  return storageKind() === "local";
}

// ---------------------------------------------------------------------------
// S3 backend (lazy client)
// ---------------------------------------------------------------------------

let _client: S3Client | null = null;

function getClient(): S3Client {
  if (!_client) {
    _client = new S3Client({
      region: env.AWS_DEFAULT_REGION,
      endpoint: env.AWS_ENDPOINT_URL,
      credentials: {
        accessKeyId: env.AWS_ACCESS_KEY_ID,
        secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
      },
      forcePathStyle: true,
    });
  }
  return _client;
}

// ---------------------------------------------------------------------------
// Public API — every function dispatches on storageKind()
// ---------------------------------------------------------------------------

/**
 * URL for client-side direct upload (1 hour expiry). S3: presigned PUT.
 * Local: `${PUBLIC_ORIGIN}/storage/upload?token=…`, authorized by the token.
 */
export async function generateUploadUrl(
  key: string,
  contentType: string,
  options?: { contentLength: number; expiresIn: number },
): Promise<string> {
  if (useLocal()) {
    // Private session uploads need signed size limits and private read URLs.
    if (key.startsWith("private-session-media/")) throw new Error("MEDIA_NOT_CONFIGURED");
    return getLocalDiskStorage().generateUploadUrl(key, contentType);
  }
  const command = new PutObjectCommand({
    Bucket: env.AWS_S3_BUCKET_NAME,
    Key: key,
    ContentType: contentType,
    ...(options ? { ContentLength: options.contentLength } : {}),
  });
  return getSignedUrl(getClient(), command, { expiresIn: options?.expiresIn ?? 3600 });
}

// ---------------------------------------------------------------------------
// Multipart uploads (files past a single PUT's 5 GB: creators' base models)
// ---------------------------------------------------------------------------

/** The parts a file of this size is cut into: each `partBytes`, the last what is left. */
export function multipartSizes(totalBytes: number, partBytes: number): number[] {
  const parts = Math.ceil(totalBytes / partBytes);
  return Array.from({ length: parts }, (_, i) => (i < parts - 1 ? partBytes : totalBytes - partBytes * (parts - 1)));
}

/** Starts a multipart upload and signs a PUT for each part (1-based), each for exactly its size, so the
 *  file stored is the size declared (a part URL with no length would take up to 5 GB). S3 only. */
export async function startMultipartUpload(key: string, totalBytes: number, partBytes: number, expiresIn = 6 * 3600): Promise<{ uploadId: string; urls: string[] }> {
  if (useLocal()) throw new Error("MULTIPART_NOT_CONFIGURED");
  const created = await getClient().send(new CreateMultipartUploadCommand({ Bucket: env.AWS_S3_BUCKET_NAME, Key: key, ContentType: "application/octet-stream" }));
  const uploadId = created.UploadId!;
  const urls = await Promise.all(multipartSizes(totalBytes, partBytes).map((size, i) =>
    getSignedUrl(getClient(), new UploadPartCommand({ Bucket: env.AWS_S3_BUCKET_NAME, Key: key, UploadId: uploadId, PartNumber: i + 1, ContentLength: size }), { expiresIn })));
  return { uploadId, urls };
}

/** Completes a multipart upload from the parts storage holds (the browser needn't read ETags). */
export async function completeMultipartUpload(key: string, uploadId: string, expectedParts: number, expectedBytes?: number): Promise<void> {
  const parts: { PartNumber: number; ETag: string }[] = [];
  let bytes = 0;
  let marker: string | undefined;
  do {
    const page = await getClient().send(new ListPartsCommand({ Bucket: env.AWS_S3_BUCKET_NAME, Key: key, UploadId: uploadId, PartNumberMarker: marker }));
    for (const p of page.Parts ?? []) if (p.PartNumber && p.ETag) { parts.push({ PartNumber: p.PartNumber, ETag: p.ETag }); bytes += p.Size ?? 0; }
    marker = page.IsTruncated ? page.NextPartNumberMarker : undefined;
  } while (marker);
  if (parts.length !== expectedParts) throw new Error(`MULTIPART_INCOMPLETE ${parts.length}/${expectedParts}`);
  if (expectedBytes !== undefined && bytes !== expectedBytes) throw new Error(`MULTIPART_SIZE ${bytes}/${expectedBytes}`);
  parts.sort((a, b) => a.PartNumber - b.PartNumber);
  await getClient().send(new CompleteMultipartUploadCommand({ Bucket: env.AWS_S3_BUCKET_NAME, Key: key, UploadId: uploadId, MultipartUpload: { Parts: parts } }));
  edgePurge.key(key);
}

/** Drops multipart uploads started longer ago than `olderThanMs` and never finished: a closed tab mid-upload
 *  leaves its parts stored (and billed), and our storage takes no lifecycle rule for them. Our part URLs live
 *  6 hours, so an upload days old can't finish. Answers how many went. S3 only. */
export async function abortStaleMultipartUploads(olderThanMs: number, now = Date.now()): Promise<number> {
  if (useLocal()) return 0;
  let dropped = 0;
  let keyMarker: string | undefined;
  let uploadIdMarker: string | undefined;
  do {
    const page = await getClient().send(new ListMultipartUploadsCommand({
      Bucket: env.AWS_S3_BUCKET_NAME, KeyMarker: keyMarker, UploadIdMarker: uploadIdMarker, MaxUploads: 1000,
    }));
    for (const upload of page.Uploads ?? []) {
      if (!upload.Key || !upload.UploadId || !upload.Initiated) continue;
      if (now - upload.Initiated.getTime() < olderThanMs) continue;
      await abortMultipartUpload(upload.Key, upload.UploadId);
      dropped += 1;
    }
    keyMarker = page.IsTruncated ? page.NextKeyMarker : undefined;
    uploadIdMarker = page.IsTruncated ? page.NextUploadIdMarker : undefined;
  } while (keyMarker);
  return dropped;
}

export async function abortMultipartUpload(key: string, uploadId: string): Promise<void> {
  await getClient().send(new AbortMultipartUploadCommand({ Bucket: env.AWS_S3_BUCKET_NAME, Key: key, UploadId: uploadId })).catch(() => {});
}

/** Only call after authorizing a private media reference. Never persist this URL. */
export async function generatePrivateReadUrl(key: string): Promise<string> {
  if (storageKind() !== "s3") throw new Error("MEDIA_NOT_CONFIGURED");
  return getSignedUrl(getClient(), new GetObjectCommand({
    Bucket: env.AWS_S3_BUCKET_NAME, Key: key,
    ResponseCacheControl: "private, no-store", ResponseContentType: "image/webp",
  }), { expiresIn: 300 });
}

/** Enforce a byte ceiling while streaming; a lying object header cannot exhaust RAM. */
export async function getObjectBufferLimited(key: string, maxBytes: number): Promise<Buffer> {
  const object = await getObject(key, { signal: AbortSignal.timeout(30_000) });
  return readObjectBodyLimited(object.body as AsyncIterable<Uint8Array> & { destroy?: () => void }, object.contentLength, maxBytes);
}

/** Inspect an object without exposing it through the public CDN proxy. */
export async function headObject(key: string, options?: { signal?: AbortSignal }): Promise<{
  contentType: string;
  contentLength: number;
  etag: string | null;
}> {
  if (useLocal()) return getLocalDiskStorage().headObject(key);
  const response = await getClient().send(new HeadObjectCommand({
    Bucket: env.AWS_S3_BUCKET_NAME,
    Key: key,
  }), { abortSignal: options?.signal });
  return {
    contentType: response.ContentType ?? "application/octet-stream",
    contentLength: response.ContentLength ?? 0,
    etag: response.ETag?.replace(/^\"|\"$/g, "") ?? null,
  };
}

/**
 * Fetch an object — returns the readable stream, content-type, and content-length.
 * `body` is an SDK stream for S3 or a Node `Readable` for local disk; both
 * consumers (`cdn.ts`, event-proof reads) already branch on `instanceof Readable`.
 */
export async function getObject(key: string, opts?: { range?: string; ifNoneMatch?: string; signal?: AbortSignal }): Promise<{
  body: GetObjectCommandOutput["Body"] | Readable;
  contentType: string;
  contentLength: number | undefined;
  contentRange: string | null;
  etag: string | null;
  contentEncoding?: string;
  decodedLength?: number;
}> {
  if (useLocal()) return getLocalDiskStorage().getObject(key, opts);
  const command = new GetObjectCommand({
    Bucket: env.AWS_S3_BUCKET_NAME,
    Key: key,
    // Forwarded verbatim from the client's Range header (e.g. "bytes=0-")
    // so audio/video seeks fetch only the requested slice. S3 answers ranged
    // GETs with 206 + ContentRange; un-ranged behavior is unchanged.
    ...(opts?.range ? { Range: opts.range } : {}),
    // A cache re-checking a copy it already holds: storage answers 304 with no
    // body (the SDK throws it, status 304) instead of sending the bytes again.
    ...(opts?.ifNoneMatch ? { IfNoneMatch: opts.ifNoneMatch } : {}),
  });
  const response = await getClient().send(command, { abortSignal: opts?.signal });
  return {
    body: response.Body,
    contentType: response.ContentType ?? "application/octet-stream",
    contentLength: response.ContentLength,
    contentRange: response.ContentRange ?? null,
    etag: response.ETag ?? null,
    contentEncoding: response.ContentEncoding,
    decodedLength: Number.isSafeInteger(Number(response.Metadata?.['decoded-size']))&&Number(response.Metadata?.['decoded-size'])>0
      ?Number(response.Metadata?.['decoded-size']):undefined,
  };
}

/**
 * Fetch an object fully into a Buffer — for server-side processing (image
 * resize). Uses the AWS SDK v3 stream mixin so it works regardless of the
 * underlying stream flavor.
 */
export async function getObjectBuffer(
  key: string,
  options?: { signal?: AbortSignal; maxBytes?: number },
): Promise<{ buffer: Buffer; contentType: string }> {
  if (useLocal()) return getLocalDiskStorage().getObjectBuffer(key, options);
  const command = new GetObjectCommand({
    Bucket: env.AWS_S3_BUCKET_NAME,
    Key: key,
  });
  const response = await getClient().send(command, { abortSignal: options?.signal });
  if (!response.Body) throw new Error("Empty S3 object body");
  const reader = response.Body.transformToWebStream().getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (options?.maxBytes && size > options.maxBytes) throw new Error("S3 object too large");
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  const bytes = Buffer.concat(chunks, size);
  return {
    buffer: Buffer.from(bytes),
    contentType: response.ContentType ?? "application/octet-stream",
  };
}

/** Overwrite/create an object — server-side writes (e.g. resized images). */
export async function putObject(
  key: string,
  body: Buffer,
  contentType: string,
  opts?: { signal?: AbortSignal },
): Promise<void> {
  if (useLocal()) return getLocalDiskStorage().putObject(key, body, contentType, opts);
  const command = new PutObjectCommand({
    Bucket: env.AWS_S3_BUCKET_NAME,
    Key: key,
    Body: body,
    ContentType: contentType,
  });
  await getClient().send(command, { abortSignal: opts?.signal });
  // New bytes under a key the edge may already hold (lib/edge-purge.ts).
  edgePurge.key(key);
}

/** Copy an object server-side to a key that was never exposed by a presigned PUT. */
export async function copyObject(
  sourceKey: string,
  destinationKey: string,
  etag?: string,
  expectedMetadata?: { contentLength: number; contentType: string },
): Promise<void> {
  if (useLocal()) {
    // The local backend has no atomic conditional-copy operation.
    if (etag) throw new Error("Conditional copy requires S3 storage");
    return getLocalDiskStorage().copyObject(sourceKey, destinationKey);
  }
  const encodedSource = `${env.AWS_S3_BUCKET_NAME}/${sourceKey.split("/").map(encodeURIComponent).join("/")}`;
  const copy = (metadata?: VerifiedCopyMetadata) => getClient().send(new CopyObjectCommand({
    Bucket: env.AWS_S3_BUCKET_NAME,
    CopySource: encodedSource,
    Key: destinationKey,
    ...metadata,
    ...(etag ? { CopySourceIfMatch: `"${etag}"` } : {}),
  }), { abortSignal: AbortSignal.timeout(30_000) });
  if (etag) {
    await copyAndVerifyObject(copy, () => headObject(destinationKey), { ...expectedMetadata, etag });
  } else {
    await copy();
  }
  edgePurge.key(destinationKey);
}

/** Delete an object (missing objects are not an error on either backend). */
export async function deleteObject(key: string): Promise<void> {
  // Preview artifacts share the master's owner prefix and are removed with it.
  if (!key.includes(".cover-previews/")) await deletePrefix(`${key}.cover-previews/`);
  if (useLocal()) return getLocalDiskStorage().deleteObject(key);
  const command = new DeleteObjectCommand({
    Bucket: env.AWS_S3_BUCKET_NAME,
    Key: key,
  });
  // Which asset records point here is read before the delete, while they may still exist.
  const purge = edgePurge.before([key]);
  await getClient().send(command);
  // The edge drops its copy, and the resized copies under its addresses, now.
  purge();
}

/** Delete every object below a key prefix, in S3's native 1,000-key batches. */
export async function deletePrefix(prefix: string): Promise<number> {
  if (useLocal()) return getLocalDiskStorage().deletePrefix(prefix);
  let deleted = 0;

  // S3-compatible stores are strongly consistent for deletes. Re-listing the
  // first page avoids continuation-token edge cases while keys disappear.
  for (;;) {
    const page = await getClient().send(new ListObjectsV2Command({
      Bucket: env.AWS_S3_BUCKET_NAME,
      Prefix: prefix,
      MaxKeys: 1000,
    }));
    const objects = (page.Contents ?? [])
      .map((object) => object.Key)
      .filter((key): key is string => !!key);

    if (objects.length === 0) {
      // One tag covers every file that was under the prefix, in any URL form.
      edgePurge.prefix(prefix);
      return deleted;
    }

    const purge = edgePurge.before(objects);
    const result = await getClient().send(new DeleteObjectsCommand({
      Bucket: env.AWS_S3_BUCKET_NAME,
      Delete: {
        Objects: objects.map((Key) => ({ Key })),
        Quiet: true,
      },
    }));

    if (result.Errors?.length) {
      throw new Error(`Failed to delete ${result.Errors.length} objects below ${prefix}`);
    }
    purge();
    deleted += objects.length;
  }
}

/**
 * Time-limited read URL. S3: presigned GET. Local: the permanent `/cdn/key/…`
 * proxy URL (served only for prefixes in cdn.ts ALLOWED_KEY_PREFIXES).
 */
export async function generateDownloadUrl(
  key: string,
  expiresInSeconds = 7200,
): Promise<string> {
  if (useLocal()) return getLocalDiskStorage().generateDownloadUrl(key);
  const command = new GetObjectCommand({
    Bucket: env.AWS_S3_BUCKET_NAME,
    Key: key,
  });
  return getSignedUrl(getClient(), command, { expiresIn: expiresInSeconds });
}
