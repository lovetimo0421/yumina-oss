// Changing how a finished live character moves, in words (动态立绘 · 一句话修改).
//
// A character's pack is made of parts (the layer split's: front hair, headwear, topwear, ears-l…); some already move on
// their own (hair locks, a tail, the arms). An edit names a part and a place on it and says how it should move:
//   swing  — a region of one part swings from a hinge point (an animal ear from its root, a bow, a lock of hair)
//   flap   — the same, and it also beats on its own around the hinge (a wing, a wagging tail)
//   spring — a soft region that bounces with the body and when touched (a chest, a belly)
//   split  — a polygon of a part becomes a part of its own, moved by its name (a tail or wings the split left in the
//            hair; a lock of hair cut free) — this one rebuilds the character on the rig deployment
//   add / remove — a polygon of the picture's pixels joins a part, or is cut out of one (rebuilds too)
// They are the rig build's own repair operations (rigbuild/repair.py, the YuminaRigEdit node), here in a frame an
// assistant can read off a picture: x and y as fractions of the part map's picture (0,0 top left, 1,1 bottom right).
//
// The motions alone (swing, flap, spring on parts the character has) need no rebuild: the pack's springs are added
// here, with the build's own weights (rig.py "soft regions"), and the new version lands in seconds. A split, add or
// remove rebuilds it from the kept project (Finish, then Edit with every edit so far, then the head-turn fit).

import sharp from "sharp";
import { z } from "zod";

// ── the pack ─────────────────────────────────────────────────────────────────────────────────────────────────────

type Json = Record<string, unknown>;
export interface RigPack { header: Json & { parts: Json[]; blocks: { off: number; len: number; type: string }[] }; body: Buffer }

export function readPack(buf: Buffer): RigPack {
  if (buf.length < 8 || buf.subarray(0, 4).toString("latin1") !== "RIG6") throw new Error("not a .rig6 pack");
  const hl = buf.readUInt32LE(4);
  const header = JSON.parse(buf.subarray(8, 8 + hl).toString("utf8")) as RigPack["header"];
  return { header, body: buf.subarray(8 + hl) };
}

/** The pack again; the blocks stay where they were, 8-byte aligned (the player reads them as typed arrays). */
export function writePack(pack: RigPack): Buffer {
  let h = Buffer.from(JSON.stringify(pack.header), "utf8");
  const pad = (8 - ((8 + h.length) % 8)) % 8;
  if (pad) h = Buffer.concat([h, Buffer.alloc(pad, 0x20)]);
  const len = Buffer.alloc(4); len.writeUInt32LE(h.length, 0);
  return Buffer.concat([Buffer.from("RIG6", "latin1"), len, h, pack.body]);
}

function block(pack: RigPack, ref: unknown): number[] | Float32Array | Uint16Array | Uint32Array {
  if (Array.isArray(ref)) return ref as number[];
  const b = pack.header.blocks[(ref as { $b: number }).$b]!;
  const bytes = pack.body.subarray(b.off, b.off + b.len);
  const copy = new Uint8Array(bytes.length); copy.set(bytes);
  return b.type === "f32" ? new Float32Array(copy.buffer) : b.type === "u32" ? new Uint32Array(copy.buffer) : b.type === "u16" ? new Uint16Array(copy.buffer) : copy as unknown as Uint16Array;
}

/** rig.py kind_of: what a part is, by its name. */
export function partKind(id: string): string {
  const b = id.split("-")[0]!;
  if (["eyewhite", "irides", "eyelash", "eyelashup", "eyelashlo"].includes(b)) return "eye";
  if (b === "eyebrow") return "brow";
  if (["face", "mouth", "nose", "ears", "front hair", "back hair", "neck", "headwear", "tail", "wings"].includes(b)) return b;
  if (b === "blush" || b === "lidskin") return "face";
  if (["v_closed", "v_smileclosed", "v_heart", "v_heartglow"].includes(b)) return "eye";
  if (b.startsWith("v_expr_")) return "face";
  if (b === "v_mouth") return "mouth";
  if (b === "backfill") return "back hair";
  return "body";
}

/** The parts an edit may name: the drawn ones (not an expression's or a mouth shape's variants, not the fill behind
 *  the hair). */
export function editablePart(id: string): boolean {
  return !id.startsWith("v_") && id !== "backfill";
}

const paramDefaults = (pack: RigPack) => Object.fromEntries(((pack.header.params ?? []) as { id: string; def: number }[]).map((p) => [p.id, p.def]));

/** render_rest.rest_opacity: a part's opacity at rest, from its opacity keys. */
function restOpacity(defs: Record<string, number>, part: Json): number {
  const keys = new Map<string, { v: number; o?: number }[]>();
  for (const k of (part.kf ?? []) as { p: string; v: number; o?: number }[]) {
    if (!keys.has(k.p)) keys.set(k.p, []);
    keys.get(k.p)!.push(k);
  }
  let op = 1;
  for (const [param, list] of keys) {
    if (!list.some((k) => "o" in k)) continue;
    const d = defs[param] ?? 0;
    const pts = list.map((k) => [k.v, k.o ?? 1] as [number, number]);
    if (!list.some((k) => k.v === d)) pts.push([d, 1]);
    pts.sort((a, b) => a[0] - b[0]);
    let o = pts[0]![1];
    if (d >= pts[pts.length - 1]![0]) o = pts[pts.length - 1]![1];
    else for (let i = 1; i < pts.length; i++) {
      if (d <= pts[i]![0]) { const [x0, y0] = pts[i - 1]!, [x1, y1] = pts[i]!; o = x1 === x0 ? y1 : y0 + (y1 - y0) * (d - x0) / (x1 - x0); break; }
    }
    op *= o;
  }
  return op;
}

// ── the frame an assistant reads coordinates in ──────────────────────────────────────────────────────────────────

/** The whole character at rest, in pack pixels: what the part map's picture shows, and what an edit's 0..1
 *  coordinates are fractions of. */
export interface RigFrame { x0: number; y0: number; w: number; h: number }

export function rigFrame(pack: RigPack): RigFrame {
  const defs = paramDefaults(pack);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pack.header.parts) {
    if (!editablePart(String(p.id)) || restOpacity(defs, p) < 0.01) continue;
    const v = block(pack, p.v);
    for (let i = 0; i + 1 < v.length; i += 2) {
      x0 = Math.min(x0, v[i]!); x1 = Math.max(x1, v[i]!); y0 = Math.min(y0, v[i + 1]!); y1 = Math.max(y1, v[i + 1]!);
    }
  }
  const floor = typeof pack.header.floor === "number" ? pack.header.floor : Infinity;
  y1 = Math.min(y1, floor);
  const pad = 0.02 * Math.max(x1 - x0, y1 - y0);
  return { x0: x0 - pad, y0: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad };
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const r1 = (n: number) => Math.round(n * 10) / 10;

// ── edits ────────────────────────────────────────────────────────────────────────────────────────────────────────

const coord = z.number().finite().min(-0.1).max(1.1);
const point = z.object({ x: coord, y: coord }).strict();
const region = z.object({ x: coord, y: coord, rx: z.number().finite().min(0.004).max(0.6), ry: z.number().finite().min(0.004).max(0.6) }).strict();
const partName = z.string().trim().min(1).max(60);
const polygon = z.array(point).min(3).max(40);
/** What a new part from a split is called decides how the rig moves it (rig.py kind_of): a hair lock swings on chains
 *  when it hangs free of the head, a tail sways on a chain, wings and ears as they are made. */
export const RIG_SPLIT_KINDS = ["front hair", "back hair", "tail", "wings", "ears"] as const;
const newName = z.string().trim().regex(new RegExp(`^(${RIG_SPLIT_KINDS.join("|")})-[a-z0-9]{1,12}$`));

/** An edit as an assistant gives it (0..1 coordinates of the part map's picture). */
export const rigEditOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("swing"), part: partName, region, hinge: point,
    stiffness: z.number().finite().min(0.01).max(0.3).optional(), damping: z.number().finite().min(0.8).max(0.995).optional() }).strict(),
  z.object({ op: z.literal("flap"), part: partName, region, hinge: point,
    degrees: z.number().finite().min(1).max(25).optional(), hz: z.number().finite().min(0.1).max(3).optional() }).strict(),
  z.object({ op: z.literal("spring"), part: partName, region,
    stiffness: z.number().finite().min(0.01).max(0.3).optional(), damping: z.number().finite().min(0.8).max(0.995).optional() }).strict(),
  z.object({ op: z.literal("split"), part: partName, new: newName, polygon }).strict(),
  z.object({ op: z.literal("add"), part: partName, polygon }).strict(),
  z.object({ op: z.literal("remove"), part: partName, polygon }).strict(),
]);
export type RigEditOp = z.infer<typeof rigEditOpSchema>;
/** Edits in one go, and in all (each version carries every edit made to the character so far). */
export const RIG_EDIT_MAX_OPS = 8;
export const RIG_EDIT_MAX_TOTAL = 40;
export const rigEditOpsSchema = z.array(rigEditOpSchema).min(1).max(RIG_EDIT_MAX_OPS);

/** An edit as the rig build takes it (pack pixels; YuminaRigEdit's JSON). Kept on each version, in order. */
export type RigPxEdit =
  | { op: "spring"; part: string; ellipse: [number, number, number, number]; stiff: number; damp: number }
  | { op: "swing"; part: string; ellipse: [number, number, number, number]; hinge: [number, number]; stiff: number; damp: number }
  | { op: "flap"; part: string; ellipse: [number, number, number, number]; hinge: [number, number]; deg: number; hz: number }
  | { op: "split"; part: string; new: string; polygon: [number, number][] }
  | { op: "add" | "remove"; part: string; polygon: [number, number][] };

export const RIG_MOTION_OPS = new Set(["spring", "swing", "flap"]);
export const rigEditsNeedRebuild = (ops: { op: string }[]) => ops.some((o) => !RIG_MOTION_OPS.has(o.op));

/** The assistant's edits in pack pixels, checked against the character's parts (a split's new part may be named by
 *  the edits after it). */
export function toPxEdits(ops: RigEditOp[], frame: RigFrame, parts: Set<string>): { ok: true; edits: RigPxEdit[] } | { ok: false; error: string } {
  const X = (x: number) => r1(frame.x0 + x * frame.w), Y = (y: number) => r1(frame.y0 + y * frame.h);
  const known = new Set(parts);
  const edits: RigPxEdit[] = [];
  for (const o of ops) {
    if (!known.has(o.part)) return { ok: false, error: `No part "${o.part}": use a part name from the part map.` };
    const part = realPart(o.part);
    const ellipse = "region" in o ? [X(o.region.x), Y(o.region.y), r1(o.region.rx * frame.w), r1(o.region.ry * frame.h)] as [number, number, number, number] : null;
    const poly = "polygon" in o ? o.polygon.map((p) => [X(p.x), Y(p.y)] as [number, number]) : null;
    switch (o.op) {
      case "spring": edits.push({ op: "spring", part, ellipse: ellipse!, stiff: o.stiffness ?? 0.05, damp: o.damping ?? 0.965 }); break;
      case "swing": edits.push({ op: "swing", part, ellipse: ellipse!, hinge: [X(o.hinge.x), Y(o.hinge.y)], stiff: o.stiffness ?? 0.08, damp: o.damping ?? 0.93 }); break;
      case "flap": edits.push({ op: "flap", part, ellipse: ellipse!, hinge: [X(o.hinge.x), Y(o.hinge.y)], deg: o.degrees ?? 7, hz: o.hz ?? 0.55 }); break;
      case "split":
        if (known.has(o.new)) return { ok: false, error: `A part "${o.new}" exists already: give the new part another name.` };
        known.add(o.new);
        edits.push({ op: "split", part, new: o.new, polygon: poly! }); break;
      default: edits.push({ op: o.op, part, polygon: poly! });
    }
  }
  return { ok: true, edits };
}

/** The edits back in the part map's frame (for showing what a version has). */
export function fromPxEdit(e: RigPxEdit, frame: RigFrame): Json {
  const x = (v: number) => r3((v - frame.x0) / frame.w), y = (v: number) => r3((v - frame.y0) / frame.h);
  const base: Json = { op: e.op, part: e.part };
  if ("ellipse" in e) base.region = { x: x(e.ellipse[0]), y: y(e.ellipse[1]), rx: r3(e.ellipse[2] / frame.w), ry: r3(e.ellipse[3] / frame.h) };
  if ("hinge" in e) base.hinge = { x: x(e.hinge[0]), y: y(e.hinge[1]) };
  if (e.op === "flap") { base.degrees = e.deg; base.hz = e.hz; }
  if (e.op === "split") base.new = e.new;
  if ("polygon" in e) base.polygon = e.polygon.map(([px, py]) => ({ x: x(px), y: y(py) }));
  return base;
}

/** For a part moved from a hinge: a factor 0 on what lies within `reach` of a part drawn over it, rising smoothly to 1
 *  beyond (the parts' meshes are dense enough that their vertices stand in for where they are drawn). */
function pinNear(pack: RigPack, parts: Json[], moving: string, reach: number): (x: number, y: number) => number {
  const at = parts.findIndex((P) => String(P.id) === moving);
  const cell = Math.max(1, reach), grid = new Map<string, number[]>();
  for (const P of parts.slice(at + 1)) {
    const id = String(P.id);
    if (id === moving || id.startsWith("v_")) continue;
    const V = block(pack, P.v);
    for (let i = 0; 2 * i + 1 < V.length; i++) {
      const k = `${Math.floor(V[2 * i]! / cell)},${Math.floor(V[2 * i + 1]! / cell)}`;
      (grid.get(k) ?? grid.set(k, []).get(k)!).push(V[2 * i]!, V[2 * i + 1]!);
    }
  }
  return (x, y) => {
    const gx = Math.floor(x / cell), gy = Math.floor(y / cell);
    let best = Infinity;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const pts = grid.get(`${gx + dx},${gy + dy}`); if (!pts) continue;
      for (let j = 0; j < pts.length; j += 2) best = Math.min(best, Math.hypot(pts[j]! - x, pts[j + 1]! - y));
    }
    const t = Math.min(1, best / reach);
    return t * t * (3 - 2 * t);
  };
}

/**
 * The motions into a built pack, as rig.py builds them from parts.json's springs: each spring moves the vertices of
 * its part (swing, flap: that part alone; spring: every part under it but the head's) inside its ellipse; from a
 * hinge the weight grows with the distance from it and fades at the rim, else it is most at the middle.
 */
export function patchMotions(pack: RigPack, edits: RigPxEdit[]): RigPack {
  const header = structuredClone(pack.header);
  const springs = (header.springs ??= []) as Json[];
  for (const e of edits) {
    if (e.op !== "spring" && e.op !== "swing" && e.op !== "flap") throw new Error(`${e.op} needs a rebuild`);
    const [cx, cy, rx, ry] = e.ellipse;
    const hinge = "hinge" in e ? e.hinge : null;
    const only = e.op !== "spring";
    const si = springs.length;
    // what moves from a hinge stays put where it meets a part drawn over it (an ear where the front hair covers its
    // root, a tail where the clothes do): there the weight fades to nothing over a short way, so turning it never lifts
    // its edge off what is in front and lets the background show through between them
    const pin = hinge ? pinNear(pack, header.parts as Json[], e.part, 0.35 * Math.min(rx, ry)) : null;
    springs.push({ c: [cx, cy], r: [rx, ry], stiff: e.op === "flap" ? 0.08 : e.stiff, damp: e.op === "flap" ? 0.93 : e.damp,
      ...(hinge ? { hinge } : {}), ...(e.op === "flap" ? { flap: { deg: e.deg, hz: e.hz } } : {}) });
    for (const P of header.parts) {
      const id = String(P.id);
      if (only ? id !== e.part : ["face", "eye", "brow", "mouth", "nose", "ears", "headwear"].includes(partKind(id)) || id.startsWith("v_")) continue;
      const V = block(pack, P.v);
      const sw = (P.sw ??= []) as number[];
      for (let i = 0; 2 * i + 1 < V.length; i++) {
        const vx = V[2 * i]!, vy = V[2 * i + 1]!;
        const d2 = ((vx - cx) / rx) ** 2 + ((vy - cy) / ry) ** 2;
        let w: number;
        if (hinge) {
          const reach = Math.max(rx, ry) * 1.2;
          const dist = Math.hypot(vx - hinge[0], vy - hinge[1]) / reach;
          w = Math.min(1, Math.max(0, dist)) ** 1.3 * Math.min(1, Math.max(0, (1.3 - d2) / 0.3)) * (pin ? pin(vx, vy) : 1);
        } else w = Math.max(0, 1 - d2) ** 2;
        if (w > 0.01) sw.push(i, si, r3(w));
      }
      if (!sw.length) delete P.sw;
    }
  }
  return { header, body: pack.body };
}

// ── the part map ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface RigMapPart {
  /** the number on the map's picture */
  label: number;
  name: string;
  kind: string;
  /** where it is: its outline's box in the map's frame (x0, y0, x1, y1) */
  box: [number, number, number, number];
  /** how much of the picture shows it (it may lie under other parts) */
  shown: number;
  /** what already moves it */
  moves: string[];
}
export interface RigPartMap {
  frame: RigFrame; parts: RigMapPart[]; motions: Json[]; png: Buffer; width: number; height: number;
  /** which part shows at each pixel of the left panel (an index into names; -1: none), for checking where an edit lands;
   *  and which piece of the remainder (an index into pieces; -1: none) */
  shows: { w: number; h: number; owner: Int16Array; names: string[]; piece?: Int16Array; pieces?: string[] };
}

/** A piece of the layer split's leftovers ("remainder": fox ears, horns, a bow, a sleeve the split missed) is named by
 *  where it is, "remainder:ear-left": an edit names it like a part and moves the remainder there. */
export const realPart = (name: string) => name.split(":")[0]!;

/**
 * The remainder's separate pieces (8-connected, at the map's scale), named by where they sit, with the cues rig.py
 * and head_follow.py use for them: a piece whose middle is above the chin is on the head (taller than wide and off
 * the middle: an ear or a horn; else an ornament); one reaching from above the eye line down onto the body within
 * 1.4 head half-widths of the face is a hanging lock or ribbon; a large piece far out to the side is a tail (low) or a
 * wing (high); the rest are pieces of the body (a sleeve). Left and right as seen on the picture.
 */
function remainderPieces(owner: Int16Array, W: number, H: number, rem: number, anchors: Json | undefined,
  toRig: (x: number, y: number) => [number, number]): { piece: Int16Array; names: string[]; boxes: [number, number, number, number][]; onHead: boolean[] } {
  const piece = new Int16Array(W * H).fill(-1);
  const names: string[] = [], boxes: [number, number, number, number][] = [], onHead: boolean[] = [];
  if (rem < 0) return { piece, names, boxes, onHead };
  const A = (anchors ?? {}) as { unit?: number; eye_y?: number; chin?: number; head_c?: [number, number]; Rx?: number };
  const U = A.unit ?? 1, eye = A.eye_y ?? 0, chin = A.chin ?? 0, hc = A.head_c ?? [0, 0];
  const halfW = (A.Rx ?? 0.6 * U) / 1.02;
  const used = new Map<string, number>();
  const queue = new Int32Array(W * H);
  for (let s0 = 0; s0 < W * H; s0++) {
    if (owner[s0] !== rem || piece[s0] !== -1) continue;
    let qh = 0, tail = 0, n = 0, sx = 0, sy = 0, x0 = W, y0 = H, x1 = 0, y1 = 0;
    const id = names.length;
    queue[tail++] = s0; piece[s0] = id;
    while (qh < tail) {
      const k = queue[qh++]!, x = k % W, y = (k - x) / W;
      n++; sx += x; sy += y; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if ((dx || dy) && xx >= 0 && yy >= 0 && xx < W && yy < H) {
          const q = yy * W + xx;
          if (owner[q] === rem && piece[q] === -1) { piece[q] = id; queue[tail++] = q; }
        }
      }
    }
    // in rig space: the middle, the box, how big
    const [cx, cy] = toRig(sx / n + 0.5, sy / n + 0.5);
    const [bx0, by0] = toRig(x0, y0), [bx1, by1] = toRig(x1 + 1, y1 + 1);
    const area = (bx1 - bx0) * (by1 - by0) * (n / ((x1 - x0 + 1) * (y1 - y0 + 1)));
    const dx = cx - hc[0], far = Math.max(Math.abs(bx0 - hc[0]), Math.abs(bx1 - hc[0]));
    const side = Math.abs(dx) < 0.3 * halfW ? "" : dx < 0 ? "left" : "right";
    let kind: string;
    const onTop = cy < chin + 0.2 * U;
    if (n < 40) kind = "bit";
    else if (onTop) kind = (by1 - by0) > 0.8 * (bx1 - bx0) && side && area > 0.06 * U * U ? "ear" : "ornament";
    else if (by0 < eye && Math.abs(dx) < 1.4 * halfW) kind = "lock";
    else if (area > 0.5 * U * U && far > 2.2 * halfW) kind = cy < chin + 1.2 * U ? "wing" : "tail";
    else kind = "piece";
    const base = `remainder:${kind}${side ? `-${side}` : ""}`;
    const k2 = (used.get(base) ?? 0) + 1; used.set(base, k2);
    names.push(k2 > 1 ? `${base}-${k2}` : base);
    boxes.push([bx0, by0, bx1, by1]);
    onHead.push(onTop || kind === "lock");
  }
  return { piece, names, boxes, onHead };
}

const DIGITS: Record<string, string[]> = {
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"], "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"], "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"], "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"], "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"], "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
};

function hue(i: number): [number, number, number] {
  const h = (i * 137.508) % 360, s = 0.75, l = 0.5;
  const k = (n: number) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

/**
 * The part map: every part an edit can name, where it is, what already moves it, and a picture of the character at
 * rest (the pack's own pixels, no drawing): on the left as she is, with a grid every tenth; on the right each part's
 * visible area tinted and outlined with its number.
 */
export async function rigPartMap(pack: RigPack, maxSide = 720, view?: [number, number, number, number]): Promise<RigPartMap> {
  // the whole character's frame (what coordinates are fractions of), and the part of it drawn (a closer look)
  const full = rigFrame(pack);
  const frame: RigFrame = view
    ? { x0: full.x0 + view[0] * full.w, y0: full.y0 + view[1] * full.h, w: (view[2] - view[0]) * full.w, h: (view[3] - view[1]) * full.h }
    : full;
  const scale = maxSide / Math.max(frame.w, frame.h);
  const W = Math.max(8, Math.round(frame.w * scale)), H = Math.max(8, Math.round(frame.h * scale));
  const defs = paramDefaults(pack);
  const out = new Float32Array(W * H * 4);              // premultiplied
  const owner = new Int16Array(W * H).fill(-1);
  const cov = new Uint8Array(W * H);
  const pages = new Map<number, { data: Buffer; w: number; h: number }>();
  const texBlocks = (pack.header.texBlocks ?? []) as number[];
  const floor = typeof pack.header.floor === "number" ? pack.header.floor : Infinity;
  const parts = pack.header.parts;
  for (let pi = 0; pi < parts.length; pi++) {
    const P = parts[pi]!;
    const op = restOpacity(defs, P);
    if (op < 1e-3) continue;
    const tex = Number(P.tex);
    if (!pages.has(tex)) {
      const b = pack.header.blocks[texBlocks[tex]!]!;
      const img = sharp(pack.body.subarray(b.off, b.off + b.len), { limitInputPixels: false });
      const meta = await img.metadata();
      const small = await img.resize(Math.max(256, Math.ceil((meta.width ?? 1024) / 3))).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      pages.set(tex, { data: small.data, w: small.info.width, h: small.info.height });
    }
    const page = pages.get(tex)!;
    const V = block(pack, P.v), UV = block(pack, P.uv), T = block(pack, P.t);
    const n = Math.floor(V.length / 2);
    if (n < 3 || T.length < 3) continue;
    // the affine from rig space to the page (at rest every atlas patch is a straight copy): least squares on the
    // vertices the triangles use
    const used = new Set<number>(); for (let i = 0; i < T.length; i++) used.add(T[i]!);
    const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], bu = [0, 0, 0], bv = [0, 0, 0];
    for (const i of used) {
      const r = [V[2 * i]!, V[2 * i + 1]!, 1], u = UV[2 * i]! * page.w, v = UV[2 * i + 1]! * page.h;
      for (let a = 0; a < 3; a++) { bu[a] = bu[a]! + r[a]! * u; bv[a] = bv[a]! + r[a]! * v; for (let b = 0; b < 3; b++) A[a]![b] = A[a]![b]! + r[a]! * r[b]!; }
    }
    const cu = solve3(A, bu), cv = solve3(A, bv);
    if (!cu || !cv) continue;
    // its triangles at the map's scale
    let bx0 = W, by0 = H, bx1 = -1, by1 = -1;
    const Q = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) { Q[2 * i] = (V[2 * i]! - frame.x0) * scale; Q[2 * i + 1] = (V[2 * i + 1]! - frame.y0) * scale; }
    for (let t = 0; t + 2 < T.length; t += 3) {
      const a = T[t]!, b = T[t + 1]!, c = T[t + 2]!;
      const ax = Q[2 * a]!, ay = Q[2 * a + 1]!, bx = Q[2 * b]!, by = Q[2 * b + 1]!, cx = Q[2 * c]!, cy = Q[2 * c + 1]!;
      const minx = Math.max(0, Math.floor(Math.min(ax, bx, cx))), maxx = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
      const miny = Math.max(0, Math.floor(Math.min(ay, by, cy))), maxy = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(area) < 1e-9) continue;
      for (let y = miny; y <= maxy; y++) for (let x = minx; x <= maxx; x++) {
        const px = x + 0.5, py = y + 0.5;
        const w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
        const w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;
        cov[y * W + x] = 1;
        if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y;
      }
    }
    if (bx1 < 0) continue;
    const isPart = editablePart(String(P.id));
    for (let y = by0; y <= by1; y++) for (let x = bx0; x <= bx1; x++) {
      const k = y * W + x;
      if (!cov[k]) continue;
      cov[k] = 0;
      const rx = frame.x0 + (x + 0.5) / scale, ry = frame.y0 + (y + 0.5) / scale;
      if (ry > floor) continue;
      const u = cu[0]! * rx + cu[1]! * ry + cu[2]! - 0.5, v = cv[0]! * rx + cv[1]! * ry + cv[2]! - 0.5;
      const s = sample(page, u, v);
      const a = s[3] * op;
      if (a <= 0) continue;
      const o = k * 4;
      out[o] = s[0] * a + out[o]! * (1 - a); out[o + 1] = s[1] * a + out[o + 1]! * (1 - a); out[o + 2] = s[2] * a + out[o + 2]! * (1 - a);
      out[o + 3] = a + out[o + 3]! * (1 - a);
      if (a > 0.5) owner[k] = isPart ? pi : -1;
    }
  }

  // the parts: their visible area, a box, what moves them
  const springs = (pack.header.springs ?? []) as Json[];
  const springParts = new Map<number, Set<string>>();
  const seen = new Map<number, { n: number; sx: number; sy: number }>();
  for (let k = 0; k < W * H; k++) {
    const o = owner[k]!; if (o < 0) continue;
    const s = seen.get(o) ?? { n: 0, sx: 0, sy: 0 };
    s.n++; s.sx += k % W; s.sy += Math.floor(k / W); seen.set(o, s);
  }
  const list: RigMapPart[] = [];
  const labelOf = new Map<number, number>();
  // the remainder's pieces, each its own entry (and colour and number) in place of the remainder
  // (a closer look keeps the remainder whole: a piece cut by its box would get another name than on the whole map)
  const remIdx = view ? -1 : parts.findIndex((q) => q.id === "remainder");
  const pcs = remainderPieces(owner, W, H, remIdx, pack.header.anchors as Json | undefined,
    (x, y) => [frame.x0 + x / scale, frame.y0 + y / scale]);
  const pieceLabel = new Map<number, number>();
  for (let pi = 0; pi < parts.length; pi++) {
    const P = parts[pi]!;
    const id = String(P.id);
    if (!editablePart(id)) continue;
    const sw = (P.sw ?? []) as number[];
    for (let j = 1; j < sw.length; j += 3) {
      if (!springParts.has(sw[j]!)) springParts.set(sw[j]!, new Set());
      springParts.get(sw[j]!)!.add(id);
    }
    const s = seen.get(pi);
    if (!s || s.n < 12) continue;
    const V = block(pack, P.v);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i + 1 < V.length; i += 2) { x0 = Math.min(x0, V[i]!); x1 = Math.max(x1, V[i]!); y0 = Math.min(y0, V[i + 1]!); y1 = Math.max(y1, V[i + 1]!); }
    const kind = partKind(id);
    const moves: string[] = [];
    const phys = P.phys as { strands?: unknown[] } | undefined;
    if (phys?.strands?.length) moves.push(kind === "tail" ? `sways on a chain (${phys.strands.length})` : `hair locks sway (${phys.strands.length})`);
    const own = new Set<number>(); for (let j = 1; j < sw.length; j += 3) own.add(sw[j]!);
    for (const si of own) {
      const sp = springs[si] as { hinge?: unknown; flap?: unknown } | undefined;
      moves.push(sp?.flap ? "beats (flap)" : sp?.hinge ? "swings (swing)" : "bounces (spring)");
    }
    if (P.arm) moves.push(P.wrist ? "hand moves with the arm" : "arm gestures");
    if (P.breath) moves.push("breathes");
    const hw = P.hw ? block(pack, P.hw) : null;
    if (hw && hw.length) { let m = 0; for (let i = 0; i < hw.length; i++) m += hw[i]!; if (m / hw.length > 0.5) moves.push("turns with the head"); }
    if (pi === remIdx && pcs.names.some((nm) => !nm.includes(":bit"))) {
      pcs.names.forEach((nm, c) => {
        if (nm.includes(":bit")) return;
        const [bx0, by0, bx1, by1] = pcs.boxes[c]!;
        let n = 0; for (let k = 0; k < W * H; k++) if (pcs.piece[k] === c) n++;
        const label = list.length + 1;
        pieceLabel.set(c, label);
        const pm = moves.filter((m) => m !== "turns with the head");
        list.push({ label, name: nm, kind: nm.slice(nm.indexOf(":") + 1).split("-")[0]!, box: [r3((bx0 - full.x0) / full.w), r3((by0 - full.y0) / full.h), r3((bx1 - full.x0) / full.w), r3((by1 - full.y0) / full.h)],
          shown: r3(n / (W * H)), moves: pcs.onHead[c] ? [...pm, "turns with the head"] : pm });
      });
      continue;
    }
    const label = list.length + 1;
    labelOf.set(pi, label);
    list.push({ label, name: id, kind, box: [r3((x0 - full.x0) / full.w), r3((y0 - full.y0) / full.h), r3((x1 - full.x0) / full.w), r3((Math.min(y1, floor) - full.y0) / full.h)],
      shown: r3(s.n / (W * H)), moves });
  }
  // what each pixel is drawn as on the right panel: a part, or a piece of the remainder (its own colour and number)
  const disp = new Int32Array(W * H);
  const dispLabel = new Map<number, number>();
  for (let k = 0; k < W * H; k++) {
    const c = pcs.piece[k]!;
    disp[k] = c >= 0 && pieceLabel.has(c) ? 100000 + c : owner[k]!;
  }
  for (const [pi, l] of labelOf) dispLabel.set(pi, l);
  for (const [c, l] of pieceLabel) dispLabel.set(100000 + c, l);
  const motions = springs.map((sp, i) => {
    const s = sp as { c: [number, number]; r: [number, number]; hinge?: [number, number]; flap?: Json };
    return { parts: [...(springParts.get(i) ?? [])], kind: s.flap ? "flap" : s.hinge ? "swing" : "spring",
      region: { x: r3((s.c[0] - full.x0) / full.w), y: r3((s.c[1] - full.y0) / full.h), rx: r3(s.r[0] / full.w), ry: r3(s.r[1] / full.h) },
      ...(s.hinge ? { hinge: { x: r3((s.hinge[0] - full.x0) / full.w), y: r3((s.hinge[1] - full.y0) / full.h) } } : {}) };
  });

  // the picture: two panels
  const GAP = 12, TW = W * 2 + GAP;
  const img = Buffer.alloc(TW * H * 4);
  const bg = [236, 236, 240];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const k = y * W + x, o = k * 4, a = out[o + 3]!;
    const rgb = [0, 1, 2].map((c) => Math.round(Math.min(1, out[o + c]!) * 255 + bg[c]! * (1 - a)));
    put(img, TW, x, y, rgb);
    const ow = disp[k]!;
    let r2 = rgb;
    if (ow >= 0 && dispLabel.has(ow)) {
      const col = hue(dispLabel.get(ow)!);
      const edge = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => { const xx = x + dx!, yy = y + dy!; return xx < 0 || yy < 0 || xx >= W || yy >= H || disp[yy * W + xx] !== ow; });
      r2 = edge ? col : rgb.map((c, i) => Math.round(c * 0.5 + col[i]! * 0.5));
    } else r2 = rgb.map((c) => Math.round(c * 0.85 + 255 * 0.15));
    put(img, TW, W + GAP + x, y, r2);
  }
  for (let y = 0; y < H; y++) for (let x = W; x < W + GAP; x++) put(img, TW, x, y, [255, 255, 255]);
  // the grid in the whole character's coordinates (every tenth; closer in, every 0.05, 0.02 or 0.01), numbered
  // along the top and the left
  const [vx0, vy0, vx1, vy1] = view ?? [0, 0, 1, 1];
  const span = Math.max(vx1 - vx0, vy1 - vy0);
  const step = [0.01, 0.02, 0.05, 0.1].find((st) => span / st <= 12) ?? 0.1;
  const fmt = (v: number) => step < 0.1 ? `.${String(Math.round(v * 100)).padStart(2, "0")}` : `.${Math.round(v * 10)}`;
  for (let v = Math.ceil(vx0 / step - 1e-6) * step; v < vx1 - 1e-6; v += step) {
    const gx = Math.round(((v - vx0) / (vx1 - vx0)) * W);
    if (gx <= 0 || v >= 1 - 1e-6) continue;
    for (let y = 0; y < H; y++) blend(img, TW, gx, y, [40, 90, 200], 0.35);
    text(img, TW, H, fmt(v), gx + 2, 2, [40, 90, 200], null, 2);
  }
  for (let v = Math.ceil(vy0 / step - 1e-6) * step; v < vy1 - 1e-6; v += step) {
    const gy = Math.round(((v - vy0) / (vy1 - vy0)) * H);
    if (gy <= 0 || v >= 1 - 1e-6) continue;
    for (let x = 0; x < W; x++) blend(img, TW, x, gy, [40, 90, 200], 0.35);
    text(img, TW, H, fmt(v), 2, gy + 2, [40, 90, 200], null, 2);
  }
  // each part's number in the thick of where it shows: the visible pixel furthest from any other part (a chamfer
  // distance over the owner map), not the middle of its box, which for a part seen in slivers (the back hair around
  // a body) lands on another part
  const depth = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const k = y * W + x, o = disp[k]!;
    if (x === 0 || y === 0 || x === W - 1 || y === H - 1) { depth[k] = 1; continue; }
    depth[k] = Math.min(disp[k - 1] === o ? depth[k - 1]! + 1 : 1, disp[k - W] === o ? depth[k - W]! + 1 : 1,
      disp[k - W - 1] === o ? depth[k - W - 1]! + 1.4 : 1, disp[k - W + 1] === o ? depth[k - W + 1]! + 1.4 : 1);
  }
  for (let y = H - 2; y > 0; y--) for (let x = W - 2; x > 0; x--) {
    const k = y * W + x, o = disp[k]!;
    depth[k] = Math.min(depth[k]!, disp[k + 1] === o ? depth[k + 1]! + 1 : 1, disp[k + W] === o ? depth[k + W]! + 1 : 1,
      disp[k + W + 1] === o ? depth[k + W + 1]! + 1.4 : 1, disp[k + W - 1] === o ? depth[k + W - 1]! + 1.4 : 1);
  }
  for (const [di, label] of dispLabel) {
    let best = -1, bd = -1;
    for (let k = 0; k < W * H; k++) if (disp[k] === di && depth[k]! > bd) { bd = depth[k]!; best = k; }
    if (best < 0) continue;
    const str = String(label), sc = 2, tw = str.length * 6 * sc + 4, th = 7 * sc + 4;
    const lx = Math.min(W - tw, Math.max(0, Math.round(best % W - tw / 2))), ly = Math.min(H - th, Math.max(0, Math.round(Math.floor(best / W) - th / 2)));
    const col = hue(label).map((c) => Math.round(c * 0.6)) as [number, number, number];
    text(img, TW, H, str, W + GAP + lx + 2, ly + 2, [255, 255, 255], col, sc);
  }
  const png = await sharp(img, { raw: { width: TW, height: H, channels: 4 } }).png({ compressionLevel: 8 }).toBuffer();
  return { frame: full, parts: list, motions, png, width: TW, height: H, shows: { w: W, h: H, owner, names: parts.map((p) => String(p.id)), piece: pcs.piece, pieces: pcs.names } };
}

const mapCache = new Map<string, RigPartMap>();
/** rigPartMap of a pack that never changes (a version's), kept for the next look by `key` (its asset id). */
export async function cachedPartMap(key: string, pack: () => Promise<RigPack>): Promise<RigPartMap> {
  let map = mapCache.get(key);
  if (map) { mapCache.delete(key); mapCache.set(key, map); return map; }
  map = await rigPartMap(await pack());
  mapCache.set(key, map);
  while (mapCache.size > 16) mapCache.delete(mapCache.keys().next().value!);
  return map;
}

function put(img: Buffer, TW: number, x: number, y: number, rgb: number[]) {
  const o = (y * TW + x) * 4; img[o] = rgb[0]!; img[o + 1] = rgb[1]!; img[o + 2] = rgb[2]!; img[o + 3] = 255;
}
function blend(img: Buffer, TW: number, x: number, y: number, rgb: number[], a: number) {
  const o = (y * TW + x) * 4;
  for (let c = 0; c < 3; c++) img[o + c] = Math.round(img[o + c]! * (1 - a) + rgb[c]! * a);
}
/** A few digits in a 5x7 font, `sc` times, on a box of `box` (or none). */
function text(img: Buffer, TW: number, H: number, s: string, x: number, y: number, rgb: number[], box: number[] | null, sc: number) {
  const w = s.length * 6 * sc, h = 7 * sc;
  if (box) for (let yy = y - 2; yy < y + h + 2; yy++) for (let xx = x - 2; xx < x + w + 1; xx++) if (xx >= 0 && yy >= 0 && xx < TW && yy < H) put(img, TW, xx, yy, box);
  [...s].forEach((ch, i) => {
    const g = DIGITS[ch]; if (!g) return;
    for (let r = 0; r < 7; r++) for (let c = 0; c < 5; c++) {
      if (g[r]![c] !== "1") continue;
      for (let dy = 0; dy < sc; dy++) for (let dx = 0; dx < sc; dx++) {
        const xx = x + (i * 6 + c) * sc + dx, yy = y + r * sc + dy;
        if (xx >= 0 && yy >= 0 && xx < TW && yy < H) put(img, TW, xx, yy, rgb);
      }
    }
  });
}

function sample(p: { data: Buffer; w: number; h: number }, u: number, v: number): [number, number, number, number] {
  if (u < -1 || v < -1 || u > p.w || v > p.h) return [0, 0, 0, 0];
  const x0 = Math.floor(u), y0 = Math.floor(v), fx = u - x0, fy = v - y0;
  const acc: [number, number, number, number] = [0, 0, 0, 0];
  for (const [dx, dy, w] of [[0, 0, (1 - fx) * (1 - fy)], [1, 0, fx * (1 - fy)], [0, 1, (1 - fx) * fy], [1, 1, fx * fy]] as const) {
    const x = x0 + dx, y = y0 + dy;
    if (x < 0 || y < 0 || x >= p.w || y >= p.h || w <= 0) continue;
    const o = (y * p.w + x) * 4, a = p.data[o + 3]! / 255;
    // premultiplied, so the transparent texels around a patch don't darken its edge
    acc[0] += w * a * p.data[o]! / 255; acc[1] += w * a * p.data[o + 1]! / 255; acc[2] += w * a * p.data[o + 2]! / 255; acc[3] += w * a;
  }
  const a = acc[3]!;
  return a > 1e-4 ? [acc[0]! / a, acc[1]! / a, acc[2]! / a, a] : [0, 0, 0, 0];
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

/**
 * Whether each edit lands on its part where the picture shows it: of the pixels inside its region or polygon that
 * show any part, enough must be the named part's (a split of the back hair drawn over the chest takes only the hair
 * hidden under the clothes, and nothing seen moves). The error says what the picture shows there instead, so an
 * assistant can pick again. Parts a split makes in the same list are not checked.
 */
export function checkEditPlaces(map: RigPartMap, ops: RigEditOp[]): string | null {
  const { w, h, owner, names, piece, pieces } = map.shows;
  // a pixel's name as an edit gives it: a piece of the remainder by its piece name, else its part
  const nameAt = (k: number) => { const c = piece?.[k] ?? -1; return c >= 0 && pieces?.[c] && !pieces[c]!.includes(":bit") ? pieces[c]! : names[owner[k]!]!; };
  const same = (k: number, part: string) => part.includes(":") ? nameAt(k) === part : names[owner[k]!] === part;
  const made = new Set<string>();
  for (const [i, o] of ops.entries()) {
    if (o.op === "split") made.add(o.new);
    if (made.has(o.part) || o.op === "add") continue;
    const inside: (x: number, y: number) => boolean = "region" in o
      ? (x, y) => ((x - o.region.x) / o.region.rx) ** 2 + ((y - o.region.y) / o.region.ry) ** 2 <= 1
      : (x, y) => { // even-odd rule
        let c = false; const P = o.polygon;
        for (let a = 0, b = P.length - 1; a < P.length; b = a++) {
          if ((P[a]!.y > y) !== (P[b]!.y > y) && x < (P[b]!.x - P[a]!.x) * (y - P[a]!.y) / (P[b]!.y - P[a]!.y) + P[a]!.x) c = !c;
        }
        return c;
      };
    const count = new Map<string, number>();
    let any = 0, own = 0;
    for (let py = 0; py < h; py += 2) for (let px = 0; px < w; px += 2) {
      const k = py * w + px;
      if (owner[k]! < 0 || !inside((px + 0.5) / w, (py + 0.5) / h)) continue;
      any++; const nm = nameAt(k); count.set(nm, (count.get(nm) ?? 0) + 1);
      if (same(k, o.part)) own++;
    }
    // where the named part shows near there (twice the shape's size around it), for a second try
    const xs = "region" in o ? [o.region.x - o.region.rx, o.region.x + o.region.rx] : [Math.min(...o.polygon.map((q) => q.x)), Math.max(...o.polygon.map((q) => q.x))];
    const ys = "region" in o ? [o.region.y - o.region.ry, o.region.y + o.region.ry] : [Math.min(...o.polygon.map((q) => q.y)), Math.max(...o.polygon.map((q) => q.y))];
    const cx = (xs[0]! + xs[1]!) / 2, cy = (ys[0]! + ys[1]!) / 2, hw = xs[1]! - xs[0]!, hh = ys[1]! - ys[0]!;
    let nx0 = 1, ny0 = 1, nx1 = 0, ny1 = 0;
    for (let py = 0; py < h; py += 2) for (let px = 0; px < w; px += 2) {
      const fx = (px + 0.5) / w, fy = (py + 0.5) / h;
      if (Math.abs(fx - cx) > hw || Math.abs(fy - cy) > hh || !same(py * w + px, o.part)) continue;
      nx0 = Math.min(nx0, fx); nx1 = Math.max(nx1, fx); ny0 = Math.min(ny0, fy); ny1 = Math.max(ny1, fy);
    }
    const near = nx1 > nx0 ? ` Near there ${o.part} shows within x ${nx0.toFixed(2)}-${nx1.toFixed(2)}, y ${ny0.toFixed(2)}-${ny1.toFixed(2)}; live_character_parts with a focus box shows that area close up.` : "";
    const need = o.op === "split" || o.op === "remove" ? 0.3 : 0.2;
    if (any === 0 || own / any < need) {
      const top = [...count].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${k} ${Math.round((100 * v) / any)}%`).join(", ");
      return `Edit ${i + 1} (${o.op} on ${o.part}): ${any === 0 ? "nothing of her shows there" : `only ${Math.round((100 * own) / any)}% of what shows there is ${o.part}`}${top ? `; the picture shows ${top} there` : ""}. Pick the part that shows where it should move, or move the ${"region" in o ? "region" : "polygon"} onto it.${near}`;
    }
  }
  return null;
}

/** How an assistant is told to use the edits (the Studio tool, MCP and the workbench's planner share it). */
export const RIG_EDIT_GUIDE = [
  "Coordinates are fractions of the part map's picture of her at rest (the left panel; the grid lines are every 0.1): x 0 left to 1 right, y 0 top to 1 bottom. rx and ry are half the width and half the height of a region, as fractions of the picture's width and height.",
  "swing {part, region, hinge, stiffness?, damping?}: the part's pixels inside the region swing from the hinge, more the further from it (an animal ear: hinge at its base on the head, region around the ear; a bow, a ribbon end, a hanging lock: hinge where it is attached). stiffness 0.01-0.3 (default 0.08; lower swings bigger and slower), damping 0.8-0.995 (default 0.93; higher keeps swinging longer).",
  "flap {part, region, hinge, degrees?, hz?}: like swing, and it also beats on its own around the hinge (a wing: 6-10 degrees at 0.5-0.8 Hz; a wagging tail: 8-15 degrees at 0.8-1.5 Hz; an ear twitch: 4-6 degrees at 0.3 Hz).",
  "spring {part, region, stiffness?, damping?}: a soft region bouncing with the body and when touched (a chest); every part under it but the head's joins in.",
  "split {part, new, polygon}: what the part has inside the polygon becomes a part of its own; its name says how it moves: \"tail-1\" sways on a chain from where it leaves the body, \"wings-1\", \"ears-1\", \"front hair-1\"/\"back hair-1\" a lock that sways on chains where it hangs free of the head. Use it when a tail, wings or a lock are drawn inside another part (often back hair or the clothes) and should move on their own; later edits in the same list may name the new part (e.g. a flap on \"tail-1\"). A split rebuilds the character (minutes, charged for the time); swing, flap and spring alone land in seconds.",
  "For a precise outline (a split's polygon, a small region), look closer: live_character_parts with focus {x0, y0, x1, y1} draws that box of her larger, with a finer grid in the same coordinates.",
  "The layer split's leftovers (\"remainder\": fox ears, horns, a bow, a sleeve it missed) are listed piece by piece, named by where they are (\"remainder:ear-left\", \"remainder:tail-right\", \"remainder:ornament\"): name the piece, like a part.",
  "Pick the part from the map's numbers and boxes (a part outlined on the right panel); the region must lie where that part shows (an edit placed mostly on other parts is refused, with what shows there instead). Left and right are as seen on the picture unless the creator says otherwise. Keep regions tight around what should move: a region spilling onto the face or body makes them wobble. Up to 8 edits at a time.",
].join("\n");
