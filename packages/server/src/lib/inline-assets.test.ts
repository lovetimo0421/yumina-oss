import assert from "node:assert/strict";
import test from "node:test";
import {
  decodeInlineDataUri, existingInlineDataUris, inlineReplacement, MAX_INLINE_FILES_PER_SAVE, saveInlineAssets,
  type InlineFile, type InlineUpload,
} from "./inline-assets.js";

// Real file headers, padded past the 200-character threshold that makes a
// data URI an embedded file rather than a placeholder.
const png = (seed: number) => Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, seed),
]).toString("base64");
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]).toString("base64");
const A = `data:image/png;base64,${png(1)}`;
const B = `data:image/png;base64,${png(2)}`;
/** Same bytes as A, written under another label. */
const A_AS_JPG = `data:image/jpg;base64,${png(1)}`;

function fakeLibrary() {
  const uploads: InlineFile[] = [];
  const upload: InlineUpload = async (file) => {
    uploads.push(file);
    return { ok: true, assetId: `00000000-0000-4000-8000-${String(uploads.length).padStart(12, "0")}` };
  };
  return { uploads, upload };
}
const ID1 = "00000000-0000-4000-8000-000000000001";
const ID2 = "00000000-0000-4000-8000-000000000002";

test("each new picture is uploaded once and every copy of it gets its ref, in every kind of spot", async () => {
  const { uploads, upload } = fakeLibrary();
  const schema = {
    name: "Card",
    rootComponent: {
      entryFile: "index.tsx",
      files: {
        "index.tsx": [
          `export default function App() {`,
          `  return <div style={{ backgroundImage: "url('${A}')" }}><img className="x" src="${A}" alt="" /><img src={"${B}"} /></div>;`,
          `}`,
          `const css = \`.hero { background: url(${B}) }\`;`,
          `const sprite = new Image(); sprite.src = "${A}";`,
        ].join("\n"),
      },
      compiled: { code: `stale ${A}`, filesHash: "old" },
    },
    entries: [{ id: "lore", content: `A portrait: ![face](${A})` }],
    audioTracks: [{ id: "bgm", url: A }],
    uiDoc: { pages: [{ id: "p", parts: [{ id: "pic", type: "image", src: B }, { id: "c", type: "custom", code: `return <img src="${B}" />;` }] }] },
  };

  const result = await saveInlineAssets(schema, upload);
  assert.ok(result.ok);
  assert.equal(result.saved, 2);
  assert.equal(uploads.length, 2, "A and B, each once");
  assert.deepEqual(uploads.map((u) => u.mimeType), ["image/png", "image/png"]);

  const out = result.value;
  const code = out.rootComponent.files["index.tsx"];
  assert.ok(!code.includes("base64,"));
  // CSS url(...) and <img src>: the runtime resolves the library ref there.
  assert.match(code, new RegExp(`url\\('@asset:${ID1}'\\)`));
  assert.match(code, new RegExp(`<img className="x" src="@asset:${ID1}"`));
  assert.match(code, new RegExp(`<img src=\\{"@asset:${ID2}"\\}`));
  assert.match(code, new RegExp(`url\\(@asset:${ID2}\\)`));
  // A constant handed to new Image(): the address the runtime itself would use.
  assert.match(code, new RegExp(`sprite\\.src = "/cdn/${ID1}/original"`));
  // Outside code, always the ref.
  assert.equal(out.entries[0]!.content, `A portrait: ![face](@asset:${ID1})`);
  assert.equal(out.audioTracks[0]!.url, `@asset:${ID1}`);
  assert.equal(out.uiDoc.pages[0]!.parts[0]!.src, `@asset:${ID2}`);
  assert.equal(out.uiDoc.pages[0]!.parts[1]!.code, `return <img src="@asset:${ID2}" />;`);
  // The precompiled frontend was built from the old files.
  assert.equal("compiled" in out.rootComponent, false);
  // The input is not mutated.
  assert.ok(schema.rootComponent.files["index.tsx"].includes(A));
});

test("data URIs the stored card already has stay inline; only added copies count as new", async () => {
  const stored = { entries: [{ id: "old", content: `![](${A})` }] };
  const existing = existingInlineDataUris(stored);

  // An unrelated edit to an old card: nothing moves.
  const untouched = { ...stored, entries: [...stored.entries, { id: "new", content: "plain text" }] };
  const { uploads, upload } = fakeLibrary();
  const kept = await saveInlineAssets(untouched, upload, { existing });
  assert.ok(kept.ok);
  assert.equal(kept.saved, 0);
  assert.equal(kept.value, untouched, "same object back when nothing changed");
  assert.equal(uploads.length, 0);

  // The same old picture pasted somewhere new: only the new copy moves; the
  // one the card already had stays byte for byte, even with rows reordered.
  const pasted = { entries: [{ id: "new", content: `again ![](${A}) and ![](${B})` }, ...stored.entries] };
  const moved = await saveInlineAssets(pasted, upload, { existing });
  assert.ok(moved.ok);
  assert.equal(moved.saved, 2);
  assert.equal(moved.value.entries[1]!.content, `![](${A})`);
  assert.equal(moved.value.entries[0]!.content, `again ![](@asset:${ID1}) and ![](@asset:${ID2})`);

  // Pasted again inside the same field: the first copy (the old one) stays.
  const twice = { entries: [{ id: "old", content: `![](${A}) ![](${A})` }] };
  const second = await saveInlineAssets(twice, fakeLibrary().upload, { existing });
  assert.ok(second.ok);
  assert.equal(second.value.entries[0]!.content, `![](${A}) ![](@asset:${ID1})`);
});

test("a value card code reads (a variable, a style setting) gets an address the browser loads, not a ref", async () => {
  const stored = { variables: [{ id: "sprite", type: "string", defaultValue: A }] };
  const existing = existingInlineDataUris(stored);
  const schema = {
    variables: [{ id: "sprite", type: "string", defaultValue: A }, { id: "bgm", type: "string", defaultValue: B }],
    uiDoc: { theme: { css: `.hero { --art: "${A}"; }` } },
  };
  const result = await saveInlineAssets(schema, fakeLibrary().upload, { existing });
  assert.ok(result.ok);
  // The copy that already worked is untouched.
  assert.equal(result.value.variables[0]!.defaultValue, A);
  // New copies outside code and outside a picture field: the CDN address.
  assert.equal(result.value.variables[1]!.defaultValue, `/cdn/${ID1}/original`);
  assert.equal(result.value.uiDoc.theme.css, `.hero { --art: "/cdn/${ID2}/original"; }`);
});

test(`more than ${MAX_INLINE_FILES_PER_SAVE} new files in one save are refused before any upload`, async () => {
  const { uploads, upload } = fakeLibrary();
  const many = Array.from({ length: MAX_INLINE_FILES_PER_SAVE + 1 }, (_, i) => ({ id: `e${i}`, content: `![](data:image/png;base64,${png(i + 10)})` }));
  const result = await saveInlineAssets({ entries: many }, upload);
  assert.equal(result.ok, false);
  assert.ok(!result.ok);
  assert.match(result.error, new RegExp(`adds ${MAX_INLINE_FILES_PER_SAVE + 1} embedded files`));
  assert.match(result.error, new RegExp(`up to ${MAX_INLINE_FILES_PER_SAVE}`));
  assert.match(result.error, /Library/);
  assert.equal(uploads.length, 0);
  // Exactly the limit goes through.
  const ok = await saveInlineAssets({ entries: many.slice(0, MAX_INLINE_FILES_PER_SAVE) }, fakeLibrary().upload);
  assert.ok(ok.ok);
  assert.equal(ok.saved, MAX_INLINE_FILES_PER_SAVE);
});

test("identical bytes under different labels are one upload", async () => {
  const { uploads, upload } = fakeLibrary();
  const result = await saveInlineAssets({ entries: [{ id: "a", content: `${A} ${A_AS_JPG}` }] }, upload);
  assert.ok(result.ok);
  assert.equal(uploads.length, 1);
  assert.equal(result.value.entries[0]!.content, `/cdn/${ID1}/original /cdn/${ID1}/original`);
});

test("a picture's real format wins over its label", () => {
  const file = decodeInlineDataUri(`data:image/png;base64,${jpeg}`);
  assert.ok(!("error" in file));
  assert.equal(file.mimeType, "image/jpeg");
  assert.equal(file.ext, "jpg");
});

test("audio, video and fonts go in as their own kinds; SVG and unknown types are refused with what to do", () => {
  const body = Buffer.alloc(200, 3).toString("base64");
  const mp3 = decodeInlineDataUri(`data:audio/mp3;base64,${body}`);
  assert.ok(!("error" in mp3));
  assert.deepEqual([mp3.kind, mp3.mimeType, mp3.ext], ["audio", "audio/mpeg", "mp3"]);
  const font = decodeInlineDataUri(`data:font/woff2;base64,${body}`);
  assert.ok(!("error" in font));
  assert.equal(font.kind, "font");
  const svg = decodeInlineDataUri(`data:image/svg+xml;base64,${body}`);
  assert.ok("error" in svg);
  assert.match(svg.error, /SVG/);
  assert.match(svg.error, /PNG or WebP/);
  const bmp = decodeInlineDataUri(`data:image/bmp;base64,${body}`);
  assert.ok("error" in bmp);
  assert.match(bmp.error, /image\/bmp/);
});

test("one file that can't be stored refuses the whole save and rewrites nothing", async () => {
  let calls = 0;
  const upload: InlineUpload = async () => (++calls === 1
    ? { ok: true, assetId: ID1 }
    : { ok: false, error: "Card-1234.png doesn't fit in your library" });
  const schema = { entries: [{ id: "a", content: `${A} ${B}` }] };
  const result = await saveInlineAssets(schema, upload);
  assert.deepEqual(result, { ok: false, error: "Card-1234.png doesn't fit in your library" });
});

test("a tool's old_code is left as written so it still matches the file", async () => {
  const { upload } = fakeLibrary();
  const args = { id: "index.tsx", old_code: `<img src="${A}" />`, new_code: `<img src="${A}" width={64} />` };
  const result = await saveInlineAssets(args, upload, { skipKey: (k) => k.startsWith("old") });
  assert.ok(result.ok);
  assert.equal(result.value.old_code, args.old_code);
  assert.equal(result.value.new_code, `<img src="@asset:${ID1}" width={64} />`);
});

test("small placeholders under the threshold are not files", async () => {
  const { uploads, upload } = fakeLibrary();
  const tiny = "data:image/png;base64,iVBORw0KGgo=";
  const result = await saveInlineAssets({ entries: [{ id: "a", content: tiny }] }, upload);
  assert.ok(result.ok);
  assert.equal(result.saved, 0);
  assert.equal(uploads.length, 0);
});

test("the ref goes only where it is resolved", () => {
  const code = { code: true, whole: false };
  assert.equal(inlineReplacement("x", code, `<img alt="a" src="`), "@asset:x");
  assert.equal(inlineReplacement("x", code, `background: url(`), "@asset:x");
  assert.equal(inlineReplacement("x", code, `<audio src="`), "/cdn/x/original");
  assert.equal(inlineReplacement("x", code, `const BG = "`), "/cdn/x/original");
  assert.equal(inlineReplacement("x", { code: false, key: "url", whole: true }, ""), "@asset:x");
  assert.equal(inlineReplacement("x", { code: false, key: "content", whole: false }, "a picture ![face]("), "@asset:x");
  assert.equal(inlineReplacement("x", { code: false, key: "defaultValue", whole: true }, ""), "/cdn/x/original");
  assert.equal(inlineReplacement("x", { code: false, key: "url", whole: false }, "prefix "), "/cdn/x/original");
});
