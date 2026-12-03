// A rebuild edit without the head-turn fit (2026-11-23: the fit was 960 s of the 1440 a split of a lock of hair took).
//
// The character as it is (A: fitted to the head turns, cleaned, every earlier edit in it) and the same character
// rebuilt with the edits (B: rig.py's plain build of the kept Finish project, YuminaRigEdit) differ only where the edits
// are. So A stays, and only what changed comes over from B:
//   split P → N   N comes over from B (its mesh, its texture cut out of B's page, its chain); in A, P's pixels inside
//                 the polygon go clear (P keeps its mesh, its fitted keyforms and every clean-up the fit made)
//   remove P      P's pixels inside the polygon go clear in A
//   add P         P comes over from B whole (its mesh grew)
// A part that comes over turns with the head the way A's part it came from does: that part's fitted turn keyforms,
// resampled at the new part's vertices (in rest space; the fit itself gave a new layer only the plain 3D turn). The
// soft regions (swing, flap, spring) are laid again over the result in their order, with the build's own weights.
// Pixels only ever move or go clear; nothing is drawn.

import sharp from "sharp";
import { patchMotions, RIG_MOTION_OPS, type RigPack, type RigPxEdit } from "./edit.js";

type Json = Record<string, unknown>;
type Part = Json & { id: string; tex: number };
const TURN_PARAMS = new Set(["ParamAngleX", "ParamAngleY", "ParamAngleZ"]);

function blockOf(pack: RigPack, ref: unknown): Buffer | null {
  if (!ref || typeof ref !== "object" || !("$b" in (ref as Json))) return null;
  const b = pack.header.blocks[(ref as { $b: number }).$b]!;
  return pack.body.subarray(b.off, b.off + b.len);
}

function floats(pack: RigPack, ref: unknown): Float32Array {
  if (Array.isArray(ref)) return Float32Array.from(ref as number[]);
  const raw = blockOf(pack, ref)!;
  const copy = new Uint8Array(raw.length); copy.set(raw);
  return new Float32Array(copy.buffer);
}


/** A pack being put together: A's header and blocks, more blocks appended (8-byte aligned). */
class Builder {
  chunks: Buffer[] = [];
  size: number;
  constructor(readonly pack: RigPack) { this.chunks.push(pack.body); this.size = pack.body.length; }
  add(bytes: Buffer, type: string): number {
    const pad = (8 - (this.size % 8)) % 8;
    if (pad) { this.chunks.push(Buffer.alloc(pad)); this.size += pad; }
    this.pack.header.blocks.push({ off: this.size, len: bytes.length, type });
    this.chunks.push(bytes); this.size += bytes.length;
    return this.pack.header.blocks.length - 1;
  }
  /** a value from another pack with its blocks brought over */
  bring(from: RigPack, x: unknown): unknown {
    if (Array.isArray(x)) return x.map((v) => this.bring(from, v));
    if (x && typeof x === "object") {
      if ("$b" in (x as Json) && Object.keys(x as Json).length === 1) {
        const b = from.header.blocks[(x as { $b: number }).$b]!;
        return { $b: this.add(Buffer.from(from.body.subarray(b.off, b.off + b.len)), b.type) };
      }
      return Object.fromEntries(Object.entries(x as Json).map(([k, v]) => [k, this.bring(from, v)]));
    }
    return x;
  }
  done(): RigPack { return compact({ header: this.pack.header, body: Buffer.concat(this.chunks) }); }
}

/** packio.compact: the blocks nothing refers to dropped. */
function compact(pack: RigPack): RigPack {
  const R = pack.header;
  const used = new Set<number>((R.texBlocks as number[]) ?? []);
  const walk = (x: unknown) => {
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if (x && typeof x === "object") {
      if ("$b" in (x as Json) && Object.keys(x as Json).length === 1) { used.add((x as { $b: number }).$b); return; }
      Object.values(x as Json).forEach(walk);
    }
  };
  for (const [k, v] of Object.entries(R)) if (k !== "blocks" && k !== "texBlocks") walk(v);
  const remap = new Map<number, number>();
  const blocks: RigPack["header"]["blocks"] = [];
  const parts: Buffer[] = [];
  let size = 0;
  R.blocks.forEach((b, i) => {
    if (!used.has(i)) return;
    const pad = (8 - (size % 8)) % 8;
    if (pad) { parts.push(Buffer.alloc(pad)); size += pad; }
    remap.set(i, blocks.length);
    blocks.push({ ...b, off: size });
    parts.push(pack.body.subarray(b.off, b.off + b.len)); size += b.len;
  });
  const fix = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(fix);
    if (x && typeof x === "object") {
      if ("$b" in (x as Json) && Object.keys(x as Json).length === 1) return { $b: remap.get((x as { $b: number }).$b) };
      return Object.fromEntries(Object.entries(x as Json).map(([k, v]) => [k, fix(v)]));
    }
    return x;
  };
  const header = Object.fromEntries(Object.entries(R).map(([k, v]) => [k, k === "blocks" ? blocks : k === "texBlocks" ? (v as number[]).map((i) => remap.get(i)!) : fix(v)])) as RigPack["header"];
  return { header, body: Buffer.concat(parts) };
}

async function decodePage(pack: RigPack, tex: number): Promise<{ data: Buffer; w: number; h: number }> {
  const b = pack.header.blocks[(pack.header.texBlocks as number[])[tex]!]!;
  const out = await sharp(pack.body.subarray(b.off, b.off + b.len), { limitInputPixels: false }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: out.data, w: out.info.width, h: out.info.height };
}
const encodePage = (data: Buffer, w: number, h: number) =>
  sharp(data, { raw: { width: w, height: h, channels: 4 }, limitInputPixels: false }).webp({ quality: 95, alphaQuality: 100, effort: 4 }).toBuffer();

/** The affine from rig space to a page's pixels for one part (at rest every patch is a straight copy). */
function partAffine(pack: RigPack, P: Part, pw: number, ph: number) {
  const V = floats(pack, P.v), UV = floats(pack, P.uv);
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], bu = [0, 0, 0], bv = [0, 0, 0];
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
  for (let i = 0; 2 * i + 1 < V.length; i++) {
    const r = [V[2 * i]!, V[2 * i + 1]!, 1], u = UV[2 * i]! * pw, v = UV[2 * i + 1]! * ph;
    u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    for (let a = 0; a < 3; a++) { bu[a] = bu[a]! + r[a]! * u; bv[a] = bv[a]! + r[a]! * v; for (let c = 0; c < 3; c++) A[a]![c] = A[a]![c]! + r[a]! * r[c]!; }
  }
  const cu = solve3(A, bu), cv = solve3(A, bv);
  if (!cu || !cv) throw new Error(`no texture mapping for ${P.id}`);
  // page px -> rig: the inverse of [cu; cv]
  const det = cu[0]! * cv[1]! - cu[1]! * cv[0]!;
  const toRig = (px: number, py: number): [number, number] => {
    const x = px - cu[2]!, y = py - cv[2]!;
    return [(cv[1]! * x - cu[1]! * y) / det, (-cv[0]! * x + cu[0]! * y) / det];
  };
  return { toRig, box: [Math.max(0, Math.floor(u0) - 2), Math.max(0, Math.floor(v0) - 2), Math.min(pw, Math.ceil(u1) + 2), Math.min(ph, Math.ceil(v1) + 2)] as const };
}

function solve3(A: number[][], b: number[]): number[] | null {
  const m = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < 3; c++) {
    let p = c; for (let r = c + 1; r < 3; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[p]![c]!)) p = r;
    if (Math.abs(m[p]![c]!) < 1e-12) return null;
    [m[c], m[p]] = [m[p]!, m[c]!];
    for (let r = 0; r < 3; r++) if (r !== c) { const f = m[r]![c]! / m[c]![c]!; for (let k = c; k < 4; k++) m[r]![k] = m[r]![k]! - f * m[c]![k]!; }
  }
  return [m[0]![3]! / m[0]![0]!, m[1]![3]! / m[1]![1]!, m[2]![3]! / m[2]![2]!];
}

function inPolygon(poly: [number, number][], x: number, y: number): boolean {
  let c = false;
  for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
    const [ax, ay] = poly[a]!, [bx, by] = poly[b]!;
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) c = !c;
  }
  return c;
}

/** P's pixels inside the polygon go clear, in its page (2x2 samples a pixel, so the cut's edge is soft). */
async function clearInPart(pages: Map<number, { data: Buffer; w: number; h: number; dirty: boolean }>, A: RigPack, P: Part, poly: [number, number][]) {
  if (!pages.has(P.tex)) pages.set(P.tex, { ...(await decodePage(A, P.tex)), dirty: false });
  const pg = pages.get(P.tex)!;
  const { toRig, box } = partAffine(A, P, pg.w, pg.h);
  let cleared = 0;
  for (let y = box[1]; y < box[3]; y++) for (let x = box[0]; x < box[2]; x++) {
    let inside = 0;
    for (const [dx, dy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]] as const) {
      const [rx, ry] = toRig(x + dx, y + dy);
      if (inPolygon(poly, rx, ry)) inside++;
    }
    if (!inside) continue;
    const o = (y * pg.w + x) * 4 + 3;
    const a = Math.round(pg.data[o]! * (1 - inside / 4));
    if (a !== pg.data[o]) { pg.data[o] = a; cleared++; }
  }
  pg.dirty = true;
  return cleared;
}

/** The new part's own texture: its patch cut out of B's page (so A doesn't carry B's whole atlas), its uv onto it. */
async function bringTexture(b: Builder, B: RigPack, P: Part, out: Part) {
  const page = await decodePage(B, P.tex);
  const UV = floats(B, P.uv);
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
  for (let i = 0; 2 * i + 1 < UV.length; i++) { u0 = Math.min(u0, UV[2 * i]! * page.w); u1 = Math.max(u1, UV[2 * i]! * page.w); v0 = Math.min(v0, UV[2 * i + 1]! * page.h); v1 = Math.max(v1, UV[2 * i + 1]! * page.h); }
  const x0 = Math.max(0, Math.floor(u0) - 2), y0 = Math.max(0, Math.floor(v0) - 2), x1 = Math.min(page.w, Math.ceil(u1) + 2), y1 = Math.min(page.h, Math.ceil(v1) + 2);
  const w = x1 - x0, h = y1 - y0;
  const crop = await sharp(page.data, { raw: { width: page.w, height: page.h, channels: 4 }, limitInputPixels: false })
    .extract({ left: x0, top: y0, width: w, height: h }).webp({ quality: 95, alphaQuality: 100, effort: 4 }).toBuffer();
  const R = b.pack.header;
  const textures = (R.textures ??= []) as string[];
  const texBlocks = R.texBlocks as number[];
  texBlocks.push(b.add(crop, "webp"));
  textures.push(`tex${textures.length}.png`);
  const uv = new Float32Array(UV.length);
  for (let i = 0; 2 * i + 1 < UV.length; i++) { uv[2 * i] = (UV[2 * i]! * page.w - x0) / w; uv[2 * i + 1] = (UV[2 * i + 1]! * page.h - y0) / h; }
  out.tex = texBlocks.length - 1;
  out.uv = { $b: b.add(Buffer.from(uv.buffer), "f32") };
}

/** The head-turn keyforms of `src` (A's part) resampled at `dst`'s vertices: each new vertex takes the inverse-distance
 *  blend of the deltas of its four nearest vertices of the old part, in rest space. */
function resampleTurn(A: RigPack, src: Part, Vdst: Float32Array): Json[] {
  const Vs = floats(A, src.v), ns = Vs.length / 2, nd = Vdst.length / 2;
  const near: { i: number[]; w: number[] }[] = [];
  for (let j = 0; j < nd; j++) {
    const x = Vdst[2 * j]!, y = Vdst[2 * j + 1]!;
    const best: [number, number][] = [];
    for (let i = 0; i < ns; i++) {
      const d = (Vs[2 * i]! - x) ** 2 + (Vs[2 * i + 1]! - y) ** 2;
      if (best.length < 4) { best.push([d, i]); best.sort((a, b) => a[0] - b[0]); }
      else if (d < best[3]![0]) { best[3] = [d, i]; best.sort((a, b) => a[0] - b[0]); }
    }
    const w = best.map(([d]) => 1 / (Math.sqrt(d) + 1e-3));
    const sum = w.reduce((a, b) => a + b, 0);
    near.push({ i: best.map(([, i]) => i), w: w.map((v) => v / sum) });
  }
  const out: Json[] = [];
  for (const k of (src.kf ?? []) as Json[]) {
    if (!TURN_PARAMS.has(String(k.p)) || !k.d) continue;
    const D = floats(A, k.d);
    const d: number[] = new Array(nd * 2);
    for (let j = 0; j < nd; j++) {
      let dx = 0, dy = 0;
      near[j]!.i.forEach((i, q) => { dx += near[j]!.w[q]! * D[2 * i]!; dy += near[j]!.w[q]! * D[2 * i + 1]!; });
      d[2 * j] = Math.round(dx * 1000) / 1000; d[2 * j + 1] = Math.round(dy * 1000) / 1000;
    }
    out.push({ ...k, d });
  }
  return out;
}

export interface SpliceReport { added: string[]; replaced: string[]; cleared: Record<string, number> }

/**
 * A (the version edited) with this job's new edits brought over from B (the plain rebuild with every edit), and the
 * soft regions of all motion edits (`allEdits`, in order) laid again. Throws when it can't: the caller then fits B.
 */
export async function spliceEdits(A: RigPack, B: RigPack, newEdits: RigPxEdit[], allEdits: RigPxEdit[]): Promise<{ pack: RigPack; report: SpliceReport }> {
  const header = structuredClone(A.header);
  const b = new Builder({ header, body: A.body });
  const partsA = header.parts as Part[];
  const byA = new Map(partsA.map((p) => [p.id, p]));
  const byB = new Map((B.header.parts as Part[]).map((p) => [p.id, p]));
  const pages = new Map<number, { data: Buffer; w: number; h: number; dirty: boolean }>();
  const report: SpliceReport = { added: [], replaced: [], cleared: {} };
  // a part to bring over from B, turning like `like` (A's part it comes from), drawn where `at` is
  const bring = async (id: string, like: Part, at: string, replace: boolean) => {
    const P = byB.get(id);
    if (!P) throw new Error(`the rebuild has no part ${id}`);
    const out = b.bring(B, Object.fromEntries(Object.entries(P).filter(([k]) => k !== "uv" && k !== "tex"))) as Part;
    await bringTexture(b, B, P, out);
    const turn = resampleTurn(A, like, floats(B, P.v));
    out.kf = [...((out.kf ?? []) as Json[]).filter((k) => !TURN_PARAMS.has(String(k.p))), ...turn];
    delete out.sw;
    const i = partsA.findIndex((p) => p.id === at);
    if (i < 0) throw new Error(`no part ${at} to put ${id} by`);
    if (replace) partsA[i] = out; else partsA.splice(i, 0, out);
    byA.set(id, out);
  };
  for (const e of newEdits) {
    if (RIG_MOTION_OPS.has(e.op)) continue;
    if (e.op === "split") {
      const P = byA.get(e.part);
      if (!P) throw new Error(`no part ${e.part}`);
      if (!report.added.includes(e.part)) report.cleared[e.part] = (report.cleared[e.part] ?? 0) + await clearInPart(pages, A, P, e.polygon);
      await bring(e.new, P, e.part, false);
      report.added.push(e.new);
    } else if (e.op === "remove") {
      const P = byA.get(e.part);
      if (!P) throw new Error(`no part ${e.part}`);
      report.cleared[e.part] = (report.cleared[e.part] ?? 0) + await clearInPart(pages, A, P, e.polygon);
    } else if (e.op === "add") {
      const P = byA.get(e.part);
      if (!P) throw new Error(`no part ${e.part}`);
      await bring(e.part, P, e.part, true);
      report.replaced.push(e.part);
    }
  }
  // the pages cleared in, encoded again
  for (const [tex, pg] of pages) {
    if (!pg.dirty) continue;
    (header.texBlocks as number[])[tex] = b.add(await encodePage(pg.data, pg.w, pg.h), "webp");
  }
  // the soft regions again, over the parts as they are now
  header.springs = [];
  for (const p of partsA) delete p.sw;
  const spliced = b.done();
  const motions = allEdits.filter((e) => RIG_MOTION_OPS.has(e.op));
  return { pack: motions.length ? patchMotions(spliced, motions) : spliced, report };
}
