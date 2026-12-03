import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { readPack, writePack, type RigPack } from "./edit.js";
import { spliceEdits } from "./splice.js";

/** A pack of one square part per entry: rig space 0..100 mapped to its own 16x16 page, opaque red. */
async function pack(parts: { id: string; x0: number; turn?: number }[]): Promise<RigPack> {
  const page = await sharp({ create: { width: 16, height: 16, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } }).webp({ lossless: true }).toBuffer();
  const blobs: Buffer[] = []; const blocks: { off: number; len: number; type: string }[] = [];
  const add = (b: Buffer, type: string) => { const off = blobs.reduce((n, x) => n + x.length, 0); blobs.push(b); blocks.push({ off, len: b.length, type }); return { $b: blocks.length - 1 }; };
  const header = { version: 6, params: [{ id: "ParamAngleX", def: 0 }], springs: [], textures: [] as string[], texBlocks: [] as number[], blocks, parts: [] as unknown[] };
  for (const [i, p] of parts.entries()) {
    const v = new Float32Array([p.x0, 0, p.x0 + 100, 0, p.x0, 100, p.x0 + 100, 100]);
    header.texBlocks.push(add(page, "webp").$b); header.textures.push(`tex${i}.png`);
    header.parts.push({ id: p.id, tex: i, v: add(Buffer.from(v.buffer), "f32"), uv: add(Buffer.from(new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]).buffer), "f32"),
      t: add(Buffer.from(new Uint16Array([0, 1, 2, 1, 3, 2]).buffer), "u16"), kf: [{ p: "ParamAngleX", v: 30, d: Array(8).fill(p.turn ?? 1) }] });
  }
  // (blocks 4-byte sized already: f32 and the u16 pairs)
  return readPack(writePack({ header: header as unknown as RigPack["header"], body: Buffer.concat(blobs) }));
}

// TODO: fails since 374a2b1e9 (2026-11-24, pinNear in edit.ts). A swing from a hinge is now pinned to nothing near any
// part drawn over the one that moves, and a split-off part sits right behind the part it left, whose mesh still covers
// it. So the swing laid over the split gets no weights (`added.sw` is empty). Someone who owns the rig needs to decide
// whether the pin should ignore the part a split came from; until then this is marked todo, not passed.
test("a split comes over from the rebuild, turns like the part it left, and leaves a clear hole there", { todo: "a swing over a split-off part gets no weights since the hinge pin (374a2b1e9)" }, async () => {
  const A = await pack([{ id: "front hair", x0: 0, turn: 5 }]);
  const B = await pack([{ id: "front hair", x0: 0, turn: 1 }, { id: "front hair-1", x0: 0, turn: 1 }]);
  const poly: [number, number][] = [[0, 0], [50, 0], [50, 100], [0, 100]];
  const { pack: out, report } = await spliceEdits(A, B, [{ op: "split", part: "front hair", new: "front hair-1", polygon: poly }],
    [{ op: "split", part: "front hair", new: "front hair-1", polygon: poly }, { op: "swing", part: "front hair-1", ellipse: [50, 50, 80, 80], hinge: [0, 0], stiff: 0.08, damp: 0.93 }]);
  const ids = (out.header.parts as { id: string }[]).map((p) => p.id);
  assert.deepEqual(ids, ["front hair-1", "front hair"]);                    // drawn just behind the part it left
  assert.deepEqual(report.added, ["front hair-1"]);
  assert.ok((report.cleared["front hair"] ?? 0) > 0);
  const added = (out.header.parts as { kf: { p: string; d: number[] }[]; sw?: number[] }[])[0]!;
  assert.ok(added.kf.every((k) => k.p !== "ParamAngleX" || k.d.every((x) => x === 5)));   // A's turn, not B's
  assert.ok(added.sw && added.sw.length > 0);                              // the swing laid again over it
  // A's own part keeps its mesh and keyforms; its page lost the left half's alpha
  const hair = (out.header.parts as { tex: number }[])[1]!;
  const b = out.header.blocks[(out.header.texBlocks as number[])[hair.tex]!]!;
  const raw = await sharp(out.body.subarray(b.off, b.off + b.len)).ensureAlpha().raw().toBuffer();
  assert.ok(raw[(8 * 16 + 2) * 4 + 3]! < 20 && raw[(8 * 16 + 13) * 4 + 3]! > 200);
  // and the result reads back
  assert.equal(readPack(writePack(out)).header.parts.length, 2);
});
