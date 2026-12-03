// The picture a live character is made from, when the creator attached it to their message in the Studio chat
// instead of picking one from their library.
//
// A chat attachment is only an object under studio-chat/<user>/ that the model sees as an image; it has no asset id
// to hand a tool, and on 2026-11-01 a model without one picked an unrelated picture from the library instead. So the
// tool takes "attached", and the picture is copied into the creator's library here: once per attachment (the asset id
// comes from the attachment's own id, so asking again finds the same asset and the same character).

import { createHash } from "node:crypto";
import sharp from "sharp";
import { and, eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { userAssets } from "../../db/schema.js";
import { getObjectBuffer, putObject } from "../s3.js";
import type { ChatMessage } from "../llm/types.js";

const TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

/** The storage keys of the pictures this user attached in the conversation, oldest first. */
export function attachedPictureKeys(messages: ChatMessage[], userId: string): string[] {
  const pattern = new RegExp(`studio-chat/${userId}/[0-9a-f-]{36}\\.(?:png|jpe?g|webp|gif)`, "i");
  const keys: string[] = [];
  for (const m of messages) {
    if (m.role !== "user" || !Array.isArray(m.content)) continue;
    for (const part of m.content) {
      if (part.type !== "image_url") continue;
      let url = part.image_url.url;
      try { url = decodeURIComponent(url); } catch { /* keep it as it is */ }
      // The app sends its own address for the file: /cdn/key/<the storage key, base64url>
      const encoded = url.match(/\/cdn\/key\/([A-Za-z0-9_-]+)/)?.[1];
      if (encoded) {
        try { url = `${url} ${Buffer.from(encoded, "base64url").toString("utf8")}`; } catch { /* not ours */ }
      }
      const key = url.match(pattern)?.[0];
      if (key && !keys.includes(key)) keys.push(key);
    }
  }
  return keys;
}

/** The library asset for an attached picture, made on first use. */
export async function libraryAssetForAttachment(userId: string, key: string): Promise<string> {
  const hex = createHash("sha256").update(`${userId}:${key}`).digest("hex");
  // A UUID made from the attachment, so the same attachment is always the same asset.
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  const [kept] = await db.select({ id: userAssets.id }).from(userAssets).where(and(eq(userAssets.id, id), eq(userAssets.userId, userId)));
  if (kept) return id;
  const ext = (key.split(".").pop() ?? "png").toLowerCase();
  const { buffer: bytes } = await getObjectBuffer(key);
  const target = `users/${userId}/image/attached/${id}.${ext}`;
  await putObject(target, bytes, TYPES[ext] ?? "image/png", { signal: AbortSignal.timeout(60_000) });
  await db.insert(userAssets).values({
    id, userId, type: "image", filename: `picture.${ext}`, url: target, sizeBytes: bytes.length, mimeType: TYPES[ext] ?? "image/png",
  }).onConflictDoNothing();
  return id;
}

/** The picture as the rig deployment gets it: a picture with transparency laid on white first. ComfyUI's LoadImage
 *  drops the alpha and keeps whatever colour the transparent pixels hold, so a cut-out standee arrived with its soft
 *  hair edges solid black and the hidden colours under the transparent background showing as blocks; every layer and
 *  the turns were built from that (2026-11-11). A picture whose backdrop is a grey-and-white checkerboard drawn into
 *  it (what a "transparent PNG" saved from an image site often is) gets that checkerboard turned white too. Any other
 *  picture goes as it is. */
export async function pictureOnWhite(bytes: Buffer, extension: string): Promise<{ bytes: Buffer; name: string }> {
  const meta = await sharp(bytes).metadata().catch(() => null);
  const flat = meta?.hasAlpha ? await sharp(bytes).flatten({ background: { r: 255, g: 255, b: 255 } }).png().toBuffer() : bytes;
  // the checkerboard is looked for on the server's own thread: a picture past CHECKER_MAX_PIXELS goes as it is (the
  // look costs a few passes over every pixel; a picture from an image site that size has no drawn checkerboard)
  const small = !!meta?.width && !!meta?.height && meta.width * meta.height <= CHECKER_MAX_PIXELS;
  const raw = small ? await sharp(flat).removeAlpha().raw().toBuffer({ resolveWithObject: true }).catch(() => null) : null;
  if (raw && raw.info.channels === 3 && whitenCheckerboard(raw.data, raw.info.width, raw.info.height) > 0) {
    const png = await sharp(raw.data, { raw: { width: raw.info.width, height: raw.info.height, channels: 3 } }).png().toBuffer();
    return { bytes: png, name: "picture.png" };
  }
  if (!meta?.hasAlpha) return { bytes, name: `picture.${extension === "jpeg" ? "jpg" : extension}` };
  return { bytes: flat, name: "picture.png" };
}

/** The largest picture looked at for a drawn checkerboard (4096 x 3072). */
export const CHECKER_MAX_PIXELS = 4096 * 3072;

/** A checkerboard backdrop drawn into the picture (2026-11-26: a creator's "transparent" JPEG kept grey squares by her
 *  hair and through her sheer sleeves, and the split took them for part of her). Found from the picture's border: two
 *  light greys in squares of one size. Every pixel joined to the border through pixels of the tone its square should
 *  have is made white, in place; the character, which never follows the squares, stops it. Returns how many pixels
 *  turned white (0: no checkerboard, nothing changed). */
export function whitenCheckerboard(rgb: Buffer, w: number, h: number): number {
  if (w < 64 || h < 64 || w * h > CHECKER_MAX_PIXELS) return 0;
  const at = (x: number, y: number) => (y * w + x) * 3;
  const grey = (i: number) => {
    const r = rgb[i]!, g = rgb[i + 1]!, b = rgb[i + 2]!;
    return Math.max(r, g, b) - Math.min(r, g, b) <= 14 ? (r + g + b) / 3 : -1;
  };
  // the two tones: the light greys along the top rows split at their middle
  const band = Math.max(4, Math.min(24, Math.floor(h / 40)));
  const vals: number[] = [];
  for (let y = 0; y < band; y++) for (let x = 0; x < w; x++) { const v = grey(at(x, y)); if (v >= 150) vals.push(v); }
  if (vals.length < band * w * 0.7) return 0;
  vals.sort((a, b) => a - b);
  const lo = vals[Math.floor(vals.length * 0.25)]!, hi = vals[Math.floor(vals.length * 0.75)]!;
  if (hi - lo < 12 || hi - lo > 90) return 0;
  const mid = (lo + hi) / 2;
  // the square: whole runs of one tone (a light or a dark grey on both sides) along a line near the edge; the
  // character may cut through the middle of it (her hair reaching the top), so only whole squares count
  const runs = (get: (k: number) => number, n: number) => {
    const cls: number[] = [];
    for (let k = 0; k < n; k++) { const v = get(k); cls.push(v < 0 ? -1 : v > mid ? 1 : 0); }
    const out: { start: number; len: number }[] = [];
    let start = 0;
    for (let k = 1; k <= n; k++) {
      if (k === n || cls[k] !== cls[start]) {
        if (cls[start]! >= 0 && start > 0 && k < n && cls[start - 1]! >= 0 && cls[k]! >= 0) out.push({ start, len: k - start });
        start = k;
      }
    }
    return out;
  };
  const cellOf = (rs: { len: number }[]) => {
    const count = new Map<number, number>();
    for (const r of rs) for (const d of [-1, 0, 1]) count.set(r.len + d, (count.get(r.len + d) ?? 0) + 1);
    let best = 0, bestN = 0;
    for (const [len, c] of count) if (c > bestN) { best = len; bestN = c; }
    return { cell: best, n: rs.filter((r) => Math.abs(r.len - best) <= Math.max(1, best * 0.15)).length };
  };
  const y0 = Math.floor(band / 2);
  const rowRuns = runs((x) => grey(at(x, y0)), w);
  const { cell, n: steadyN } = cellOf(rowRuns);
  if (cell < 4 || cell > 96 || steadyN < 6 || steadyN < rowRuns.length * 0.5) return 0;
  // where the squares begin, read locally: each whole square along the picture's edges says where the grid lines run
  // near it, and the stretches the character hides take the nearest reading. One grid for the whole picture missed
  // twice on 2026-11-26: the squares were a fraction of a pixel off twelve (scaled after the checkerboard was drawn),
  // and the checkerboard was pieced from two, its right half a few pixels out of step with its left
  const whole = (rs: { start: number; len: number }[]) => rs.filter((r) => Math.abs(r.len - cell) <= Math.max(1, cell * 0.15));
  // line[k]: a grid line runs just before pixel k (crossing it flips the tone). Where the squares were read, the lines
  // are where they were seen; across a stretch nothing was read, they go on a square apart from the last one seen
  const lines = (n: number, sides: { start: number; len: number }[][]) => {
    // the first side's readings where it has them, the next side's only where it has none (two sides of a pieced
    // checkerboard can be out of step: both at once would draw a line twice and turn a square's tone around)
    const line = new Uint8Array(n + 1), read = new Uint8Array(n + 1);
    for (const rs of sides) {
      const mine = new Uint8Array(n + 1), mineLine = new Uint8Array(n + 1);
      for (const r of whole(rs)) {
        for (let k = r.start; k <= Math.min(n, r.start + r.len); k++) mine[k] = 1;
        mineLine[r.start] = 1; if (r.start + r.len <= n) mineLine[r.start + r.len] = 1;
      }
      for (let k = 0; k <= n; k++) if (mine[k] && !read[k]) { read[k] = 1; line[k] = mineLine[k]!; }
    }
    let lastLine = -1;
    for (let k = 0; k <= n; k++) {
      if (read[k]) { if (line[k]) lastLine = k; continue; }
      if (lastLine >= 0 && (k - lastLine) % cell === 0) { line[k] = 1; lastLine = k; }
    }
    // before the first square seen, back from it
    const firstSeen = line.indexOf(1);
    if (firstSeen < 0) return null;
    for (let k = firstSeen - cell; k >= 0; k -= cell) line[k] = 1;
    // how far each pixel is from the nearest line
    const dist = new Float32Array(n).fill(1e9);
    let d = 1e9;
    for (let k = 0; k < n; k++) { d = line[k] ? 0 : d + 1; dist[k] = d; }
    d = 1e9;
    for (let k = n - 1; k >= 0; k--) { d = line[k + 1] ? 0 : d + 1; dist[k] = Math.min(dist[k]!, d); }
    return { line, dist };
  };
  const gxl = lines(w, [rowRuns, runs((x) => grey(at(x, h - 1 - y0)), w)]);
  const gyl = lines(h, [runs((y) => grey(at(Math.min(w - 1, y0), y)), h), runs((y) => grey(at(Math.max(0, w - 1 - y0), y)), h)]);
  if (!gxl || !gyl) return 0;
  const tol = Math.max(10, (hi - lo) * 0.35);
  // along a square's edge the picture's compression blurs the two tones together
  const onEdge = (x: number, y: number) => gxl.dist[x]! <= 1.5 || gyl.dist[y]! <= 1.5;
  // the squares, by the lines: column and row of each pixel
  const index = (line: Uint8Array, n: number) => { const ix = new Int32Array(n); let c = 0; for (let k = 0; k < n; k++) { if (k > 0 && line[k]) c++; ix[k] = c; } return { ix, count: c + 1 }; };
  const X = index(gxl.line, w), Y = index(gyl.line, h);
  const CX = X.count, CY = Y.count, C = CX * CY;
  // each square's inside (its blurred edges left out): how much of it is the light tone, the dark one, or neither
  const nLo = new Int32Array(C), nHi = new Int32Array(C), nAll = new Int32Array(C);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (onEdge(x, y)) continue;
    const c = Y.ix[y]! * CX + X.ix[x]!, v = grey(at(x, y));
    nAll[c]!++;
    if (v >= 0 && Math.abs(v - hi) <= tol) nHi[c]!++; else if (v >= 0 && Math.abs(v - lo) <= tol) nLo[c]!++;
  }
  // a square of the checkerboard: all one of the two tones inside (1 light, 0 dark; -1 not a clean square)
  const sq = new Int8Array(C).fill(-1);
  for (let c = 0; c < C; c++) if (nAll[c]! >= 4) {
    if (nHi[c]! >= nAll[c]! * 0.9) sq[c] = 1; else if (nLo[c]! >= nAll[c]! * 0.9) sq[c] = 0;
  }
  // most of the squares along the border have to be clean, else it is something else (a plain backdrop, a scene);
  // the outer two rings, leaving out slivers of a square too thin to have an inside
  const rimOf = (i: number, j: number) => i <= 1 || j <= 1 || i >= CX - 2 || j >= CY - 2;
  let clean = 0, rim = 0;
  for (let c = 0; c < C; c++) {
    const i = c % CX, j = (c - i) / CX;
    if (!rimOf(i, j) || nAll[c]! < 4) continue;
    rim++; if (sq[c]! >= 0) clean++;
  }
  if (rim < 8 || clean / rim < 0.5) return 0;
  // the backdrop: from the clean squares along the border, square by square to clean neighbours of the other tone
  // only. Two neighbours of one tone are where a checkerboard pieced from two (2026-11-26: its halves out of step
  // behind the character) changes step, and each half is reached from its own border instead.
  const back = new Uint8Array(C);
  const queue: number[] = [];
  for (let c = 0; c < C; c++) {
    const i = c % CX, j = (c - i) / CX;
    if (rimOf(i, j) && sq[c]! >= 0) { back[c] = 1; queue.push(c); }
  }
  while (queue.length) {
    const c = queue.pop()!, i = c % CX, j = (c - i) / CX;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const ni = i + di, nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= CX || nj >= CY) continue;
      const d = nj * CX + ni;
      if (!back[d] && sq[d]! >= 0 && sq[d] !== sq[c]) { back[d] = 1; queue.push(d); }
    }
  }
  // the tone a square should have where the character covers part of it: the other tone from a backdrop neighbour
  const want = new Int8Array(C).fill(-1);
  for (let c = 0; c < C; c++) {
    if (back[c]) { want[c] = sq[c]!; continue; }
    const i = c % CX, j = (c - i) / CX;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const ni = i + di, nj = j + dj;
      if (ni >= 0 && nj >= 0 && ni < CX && nj < CY && back[nj * CX + ni]) { want[c] = 1 - sq[nj * CX + ni]!; break; }
    }
  }
  // white: the backdrop squares whole, and in a square the character covers part of, what has that square's tone
  // and is joined to the backdrop (her own white or grey that only happens to match stays where it isn't)
  const fits = (x: number, y: number) => {
    const c = Y.ix[y]! * CX + X.ix[x]!, t = want[c]!, v = grey(at(x, y));
    if (t < 0 || v < 0) return false;
    if (back[c]) return v >= lo - tol && v <= hi + tol;
    return Math.abs(v - (t ? hi : lo)) <= tol || (onEdge(x, y) && v >= lo - tol && v <= hi + tol);
  };
  // each pixel goes on the stack at most once (seen), so a stack the size of the picture never overflows
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let top = 0;
  const push = (x: number, y: number) => { const k = y * w + x; if (!seen[k] && fits(x, y)) { seen[k] = 1; stack[top++] = k; } };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (back[Y.ix[y]! * CX + X.ix[x]!]) push(x, y);
  let n = 0;
  while (top > 0) {
    const k = stack[--top]!, x = k % w, y = (k - x) / w;
    const i = k * 3; rgb[i] = rgb[i + 1] = rgb[i + 2] = 255; n++;
    if (x > 0) push(x - 1, y); if (x < w - 1) push(x + 1, y); if (y > 0) push(x, y - 1); if (y < h - 1) push(x, y + 1);
  }
  return n;
}
