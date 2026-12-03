import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { attachedPictureKeys, pictureOnWhite, whitenCheckerboard } from "./picture.js";
import type { ChatMessage } from "../llm/types.js";

const me = "u1abc";
const url = (user: string, id: string, ext = "png") =>
  `https://bucket.example/studio-chat%2F${user}%2F${id}.${ext}?X-Amz-Signature=abc`;
const a = "11111111-2222-3333-4444-555555555555";
const b = "66666666-7777-8888-9999-000000000000";

test("the pictures a creator attached, oldest first, only their own", () => {
  const messages: ChatMessage[] = [
    { role: "user", content: [{ type: "text", text: "this one" }, { type: "image_url", image_url: { url: url(me, a, "jpg") } }] },
    { role: "user", content: "no picture" },
    { role: "user", content: [{ type: "image_url", image_url: { url: url("someone-else", b) } }] },
    { role: "user", content: [{ type: "image_url", image_url: { url: url(me, b, "webp") } }, { type: "image_url", image_url: { url: url(me, a, "jpg") } }] },
  ];
  assert.deepEqual(attachedPictureKeys(messages, me), [`studio-chat/${me}/${a}.jpg`, `studio-chat/${me}/${b}.webp`]);
  assert.deepEqual(attachedPictureKeys([{ role: "user", content: "hi" }], me), []);
});

test("the app's own /cdn/key/ address of an attachment (what the Studio actually sends)", () => {
  const key = `studio-chat/${me}/${a}.jpg`;
  const cdn = `https://yumina.example/cdn/key/${Buffer.from(key).toString("base64url")}`;
  assert.deepEqual(attachedPictureKeys([{ role: "user", content: [{ type: "text", text: "x" }, { type: "image_url", image_url: { url: cdn } }] }], me), [key]);
  const theirs = `https://x/cdn/key/${Buffer.from(`studio-chat/other/${a}.jpg`).toString("base64url")}`;
  assert.deepEqual(attachedPictureKeys([{ role: "user", content: [{ type: "image_url", image_url: { url: theirs } }] }], me), []);
});

test("a picture with transparency reaches the rig on white, not with the colour its transparent pixels hide", async () => {
  // 2x1: an opaque grey pixel, and a fully transparent one whose hidden colour is black (what a cut-out standee's
  // background often holds); a half-transparent dark pixel would have come out solid too
  const raw = Buffer.from([128, 128, 128, 255, 0, 0, 0, 0]);
  const png = await sharp(raw, { raw: { width: 2, height: 1, channels: 4 } }).png().toBuffer();
  const out = await pictureOnWhite(png, "png");
  assert.equal(out.name, "picture.png");
  const { data, info } = await sharp(out.bytes).raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.channels, 3);
  assert.deepEqual([...data.subarray(0, 3)], [128, 128, 128]);
  assert.deepEqual([...data.subarray(3, 6)], [255, 255, 255]);
});

test("a picture without transparency goes to the rig untouched", async () => {
  const jpg = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 10, g: 20, b: 30 } } }).jpeg().toBuffer();
  const out = await pictureOnWhite(jpg, "jpeg");
  assert.equal(out.name, "picture.jpg");
  assert.equal(out.bytes, jpg);
});

// a "transparent PNG" saved from an image site: the grey-and-white checkerboard drawn in, a character in the middle
const checkered = (w: number, h: number, cell: number, shift = 0) => {
  const rgb = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const xs = x < w / 2 ? x : x + shift;            // a checkerboard pieced from two, its right half out of step
    const v = (Math.floor(xs / cell) + Math.floor(y / cell)) % 2 ? 204 : 255;
    const i = (y * w + x) * 3;
    rgb[i] = rgb[i + 1] = rgb[i + 2] = v;
  }
  // the character: a purple disc with a white collar and a light-grey patch, which must stay
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3, d = Math.hypot(x - w / 2, y - h / 2);
    if (d < h / 4) { rgb[i] = 120; rgb[i + 1] = 60; rgb[i + 2] = 170; }
    if (d < h / 8) { rgb[i] = rgb[i + 1] = rgb[i + 2] = 255; }
    if (d < h / 16) { rgb[i] = rgb[i + 1] = rgb[i + 2] = 204; }
  }
  return rgb;
};

test("a checkerboard drawn into the picture turns white; the character, her whites and greys too, stays", () => {
  for (const [cell, shift] of [[12, 0], [12, 5], [16, 0]] as const) {
    const w = 320, h = 320, rgb = checkered(w, h, cell, shift);
    assert.ok(whitenCheckerboard(rgb, w, h) > 0, `cell ${cell} shift ${shift}`);
    const px = (x: number, y: number) => rgb[(y * w + x) * 3]!;
    let grey = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (Math.hypot(x - w / 2, y - h / 2) > h / 4 + 3 && px(x, y) !== 255) grey++;
    assert.ok(grey < w * h * 0.005, `backdrop left grey: ${grey} (cell ${cell} shift ${shift})`);
    assert.equal(px(w / 2 + h / 5, h / 2), 120, "her colour");
    assert.equal(px(w / 2, h / 2), 204, "her own grey in the middle");
    assert.equal(px(w / 2 + h / 10, h / 2), 255, "her own white");
  }
});

test("a plain backdrop, a photo-like gradient and a scene are left exactly as they are", () => {
  const w = 200, h = 200;
  const plain = Buffer.alloc(w * h * 3, 250);
  assert.equal(whitenCheckerboard(Buffer.from(plain), w, h), 0);
  const grad = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 3; grad[i] = grad[i + 1] = grad[i + 2] = 180 + Math.floor(70 * x / w); }
  assert.equal(whitenCheckerboard(grad, w, h), 0);
  const stripes = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 3; stripes[i] = stripes[i + 1] = stripes[i + 2] = Math.floor(x / 10) % 2 ? 210 : 250; }
  assert.equal(whitenCheckerboard(stripes, w, h), 0, "stripes are not squares");
});
