import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { assetOriginalPath, resolveAssetRefs, resolveAssetUrl, cardImageUrl, thumbnailImageUrl, originalImageUrl, fallbackToOriginalOnError, isAnimatedImageRef, isMotionCoverRef, coverPreviewUrl, blurredCoverWash } from "./asset-url";

// Guards the CF Image Transformations contract (see cardImageUrl doc comment):
// quality=85 (Cloudflare's default — 82 read visibly worse on DPR-1 monitors),
// onerror=redirect so a failed transform serves the original, and no
// double-wrapping so passing an already-transformed URL through is a no-op.

test("normalized videos keep their motion endpoint on local and public hosts", () => {
  const ref = `/cdn/key/${Buffer.from("worlds/one/thumbnail/a.motion.anim.image").toString("base64url")}`;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  try {
    for (const origin of ["http://localhost:5173", "https://yumina.io"]) {
      Object.defineProperty(globalThis, "window", {configurable:true,value:{location:{origin}}});
      assert.equal(isMotionCoverRef(ref), true);
      assert.equal(coverPreviewUrl(ref), `${origin}${ref}/cover-preview`);
    }
    assert.equal(isMotionCoverRef("worlds/one/still.image"), false);
    assert.equal(isMotionCoverRef("worlds/one/alpha.normalized.anim.image"), false);
  } finally { if (descriptor) Object.defineProperty(globalThis,"window",descriptor); else Reflect.deleteProperty(globalThis,"window"); }
});

test("cardImageUrl builds a transform URL at quality=85", () => {
  assert.equal(
    cardImageUrl("/cdn/some-asset-id", 480),
    "/cdn-cgi/image/width=480,quality=85,format=auto,onerror=redirect/cdn/some-asset-id",
  );
});

test("list thumbnails resize static covers and preserve original animation URLs", () => {
  assert.equal(thumbnailImageUrl("/cdn/static-cover"), cardImageUrl("/cdn/static-cover", 800));
  assert.equal(thumbnailImageUrl("/cdn/static-cover", 96), cardImageUrl("/cdn/static-cover", 96));
  const animated = `/cdn/key/${Buffer.from("covers/motion.anim.webp").toString("base64url")}`;
  assert.equal(thumbnailImageUrl(animated), animated);
  assert.equal(thumbnailImageUrl("data:image/png;base64,xyz"), "data:image/png;base64,xyz");
  assert.equal(thumbnailImageUrl("https://elsewhere.example/cover.jpg"), "https://elsewhere.example/cover.jpg");
  assert.equal(thumbnailImageUrl(null), undefined);
  const img = { src: thumbnailImageUrl("/cdn/static-cover")! } as HTMLImageElement;
  fallbackToOriginalOnError({ currentTarget: img });
  assert.equal(img.src, "/cdn/static-cover");
});

test("cardImageUrl resolves bare uuid refs onto /cdn/ before wrapping", () => {
  const uuid = "2232e6b0-132b-41b8-ad1b-78c6a37f8f96";
  assert.equal(
    cardImageUrl(uuid, 300),
    `/cdn-cgi/image/width=300,quality=85,format=auto,onerror=redirect/cdn/${uuid}`,
  );
});

test("cardImageUrl never double-wraps an already-transformed URL", () => {
  const once = cardImageUrl("/cdn/some-asset-id", 480)!;
  assert.equal(cardImageUrl(once, 896), once);
});

test("originalImageUrl undoes the transform prefix", () => {
  const once = cardImageUrl("/cdn/some-asset-id", 480)!;
  assert.equal(originalImageUrl(once), "/cdn/some-asset-id");
});

test("cardImageUrl passes foreign/data URLs through untouched", () => {
  assert.equal(cardImageUrl("data:image/png;base64,xyz"), "data:image/png;base64,xyz");
  assert.equal(cardImageUrl("https://elsewhere.example/img.png"), "https://elsewhere.example/img.png");
});

// Off Cloudflare (local dev, or transformations disabled) /cdn-cgi/image/* 404s,
// and onerror=redirect cannot help because the edge never runs. Plain <img> tags
// need this handler or every library thumbnail renders broken.
test("fallbackToOriginalOnError swaps a failed transform back to the original", () => {
  const img = { src: cardImageUrl("/cdn/some-asset-id", 400)! } as HTMLImageElement;
  fallbackToOriginalOnError({ currentTarget: img });
  assert.equal(img.src, "/cdn/some-asset-id");
});

test("fallbackToOriginalOnError does not loop on an untransformed src", () => {
  const img = { src: "/cdn/some-asset-id" } as HTMLImageElement;
  fallbackToOriginalOnError({ currentTarget: img });
  assert.equal(img.src, "/cdn/some-asset-id", "a genuinely broken image must fail once, not retry forever");
});

// Animated covers paint a still first (anim=false), then fade the animation in.
test("cardImageUrl still variant asks the edge for the first frame only", () => {
  assert.equal(
    cardImageUrl("/cdn/some-asset-id", 480, { still: true }),
    "/cdn-cgi/image/width=480,quality=85,format=auto,anim=false,onerror=redirect/cdn/some-asset-id",
  );
});

test("isAnimatedImageRef reads the key out of a /cdn/key/ URL", () => {
  const url = (key: string) => `https://yumina.io/cdn/key/${Buffer.from(key).toString("base64url")}`;
  assert.equal(isAnimatedImageRef(url("worlds/w1/thumbnail/abc.gif")), true);
  assert.equal(isAnimatedImageRef(url("worlds/w1/thumbnail/abc.anim.webp")), true);
  // a plain WebP cover is static: never fetched twice
  assert.equal(isAnimatedImageRef(url("worlds/w1/thumbnail/abc.webp")), false);
  assert.equal(isAnimatedImageRef(url("worlds/w1/thumbnail/abc.png")), false);
  assert.equal(isAnimatedImageRef("worlds/w1/thumbnail/abc.anim.webp"), true);
  assert.equal(isAnimatedImageRef("/cdn/2232e6b0-132b-41b8-ad1b-78c6a37f8f96"), false);
  assert.equal(isAnimatedImageRef(null), false);
});

// 2026-11-21: Cloudflare Polish handed a WebP-accepting browser a lossy WebP of
// a card's 96px pixel-art tile once the edge had a polished copy, so sprites
// went blurry "at random". Card code resolves its @asset: refs to the
// no-transform original route instead.
test("card asset refs resolve to the original-bytes route", async () => {
  const id = "096fe451-ec7e-8391-9936-f1552e603868";
  assert.equal(assetOriginalPath(id), `/cdn/${id}/original`);
  assert.equal(assetOriginalPath("not-a-uuid"), "/cdn/not-a-uuid");
  assert.match(await resolveAssetUrl(`@asset:${id}`, { original: true }), new RegExp(`/cdn/${id}/original$`));
  assert.match(await resolveAssetUrl(`@asset:${id}`), new RegExp(`/cdn/${id}$`));
  assert.match(
    await resolveAssetRefs(`background:url(@asset:${id})`, { original: true }),
    new RegExp(`url[(].*/cdn/${id}/original[)]$`),
  );
});

test("the play sandbox and Studio hand card code the original route", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  assert.match(read("../../sandbox/sandbox-context.tsx"), /ASSET_UUID_RE\.test\(id\) \? `\/cdn\/\$\{id\}\/original`/);
  for (const host of ["../../sandbox/component-host.tsx", "../../sandbox/hosts/html-component.tsx", "../features/studio/lib/custom-component-renderer.tsx"]) {
    const src = read(host);
    assert.match(src, /resolveAssetUrl\(src, \{ original: true \}\)/, host);
    assert.doesNotMatch(src, /resolveAssetRefs\((cssText|styleAttr)\)/, host);
  }
});

test("the opening screen's colour wash is blurred by the resizer, and absent where the resizer is not serving", () => {
  // A CSS blur over a screen-sized picture froze iPhones on iOS 16 for 9 to 15 seconds (2026-12-05), so the
  // blur has to come with the picture.
  assert.equal(
    blurredCoverWash("/cdn/some-asset-id"),
    "/cdn-cgi/image/width=64,quality=85,format=auto,anim=false,blur=12,onerror=redirect/cdn/some-asset-id",
  );
  assert.equal(blurredCoverWash(null), undefined);
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  try {
    Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { origin: "http://localhost:5173" } } });
    assert.equal(blurredCoverWash("/cdn/some-asset-id"), undefined);
  } finally { if (descriptor) Object.defineProperty(globalThis, "window", descriptor); else Reflect.deleteProperty(globalThis, "window"); }
});

test("the opening screen applies no CSS filter to its picture", () => {
  const css = readFileSync(new URL("../features/chat/play-opening.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(css, /filter\s*:/);
});
