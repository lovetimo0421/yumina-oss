import assert from "node:assert/strict";
import test from "node:test";
import {
  createSaveFileGate,
  deliverCardFile,
  fileNameFor,
  MAX_SAVE_FILE_BYTES,
  prepareCardFile,
  sanitizeFileName,
  saveCardFile,
  sniffImage,
  type SaveFileEnv,
} from "./card-save-file";
import { buildAPI, resolveApiCall } from "../../../sandbox/sandbox-context";
import { unwrapMessage, type SandboxMessage } from "../../../sandbox/protocol";
import { installBlobUrlRegistry } from "../../../sandbox/save-file";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 1, 2, 3]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46]);
const GIF = new TextEncoder().encode("GIF89a\x01\x00");
const WEBP = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50]);
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

test("file names lose folders, hidden characters and leading dots, and stay short", () => {
  assert.deepEqual(sanitizeFileName("../../etc/passwd"), { base: "_.._etc_passwd", ext: "" });
  assert.deepEqual(sanitizeFileName("..\\..\\boot.ini"), { base: "_.._boot", ext: "ini" });
  assert.deepEqual(sanitizeFileName("...hidden.png"), { base: "hidden", ext: "png" });
  assert.deepEqual(sanitizeFileName("a\u0000b\u0007c\u202Egnp.exe"), { base: "abcgnp", ext: "exe" });
  assert.deepEqual(sanitizeFileName("  My World.PNG  "), { base: "My World", ext: "png" });
  assert.deepEqual(sanitizeFileName('x<y>:"|?*.json'), { base: "x_y______", ext: "json" });
  assert.deepEqual(sanitizeFileName("CON.txt"), { base: "_CON", ext: "txt" });
  for (const empty of ["", "   ", "....", "/", null, undefined, 42, {}]) {
    assert.equal(sanitizeFileName(empty).base, empty === "/" ? "_" : "download", String(empty));
  }
  const long = sanitizeFileName(`${"世".repeat(300)}.png`);
  assert.equal(Array.from(long.base).length, 100);
  assert.equal(long.ext, "png");
});

test("the extension follows the content, keeping the card's own spelling when it matches", () => {
  assert.equal(fileNameFor("world.png", "image/png"), "world.png");
  assert.equal(fileNameFor("world.html", "image/png"), "world.png");
  assert.equal(fileNameFor("world.svg", "image/png"), "world.png");
  assert.equal(fileNameFor("photo.jpeg", "image/jpeg"), "photo.jpeg");
  assert.equal(fileNameFor("photo.png", "image/jpeg"), "photo.jpg");
  assert.equal(fileNameFor("save", "application/json"), "save.json");
  assert.equal(fileNameFor("", "text/plain"), "download.txt");
});

test("images are what their first bytes say", () => {
  assert.equal(sniffImage(PNG), "image/png");
  assert.equal(sniffImage(JPEG), "image/jpeg");
  assert.equal(sniffImage(GIF), "image/gif");
  assert.equal(sniffImage(WEBP), "image/webp");
  assert.equal(sniffImage(new TextEncoder().encode("<svg xmlns=")), null);
  assert.equal(sniffImage(new Uint8Array()), null);
});

test("a canvas PNG as a data: URL keeps its exact bytes", async () => {
  const r = await prepareCardFile("World Creator", `data:image/png;base64,${b64(PNG)}`);
  assert.ok(r.ok);
  assert.equal(r.file.name, "World Creator.png");
  assert.equal(r.file.type, "image/png");
  assert.deepEqual(new Uint8Array(await r.file.blob.arrayBuffer()), PNG);
});

test("only png, jpeg, webp, gif, json and txt may be saved", async () => {
  const ok = async (name: string, data: unknown) => {
    const r = await prepareCardFile(name, data);
    assert.ok(r.ok, `${name} should save`);
    return r.file;
  };
  const no = async (name: string, data: unknown) => {
    const r = await prepareCardFile(name, data);
    assert.deepEqual(r, { ok: false, reason: "file type not allowed" }, name);
  };
  assert.equal((await ok("a.jpg", new Blob([JPEG], { type: "image/jpeg" }))).name, "a.jpg");
  assert.equal((await ok("a", new Blob([GIF], { type: "image/gif" }))).name, "a.gif");
  assert.equal((await ok("a", new Blob([WEBP], { type: "image/webp" }))).name, "a.webp");
  // untyped bytes: the name or the bytes decide
  assert.equal((await ok("pic", new Blob([PNG]))).name, "pic.png");
  assert.equal((await ok("pic.html", new Blob([PNG], { type: "application/octet-stream" }))).name, "pic.png");
  // a picture labelled as another picture is saved as what it is
  assert.equal((await ok("x.png", new Blob([JPEG], { type: "image/png" }))).name, "x.jpg");
  // text
  const json = await ok("save.json", JSON.stringify({ hp: 3 }));
  assert.equal(json.name, "save.json");
  assert.equal(json.type, "application/json");
  assert.equal(await json.blob.text(), '{"hp":3}');
  assert.equal((await ok("notes.html", "<b>hi</b>")).name, "notes.txt");
  assert.equal((await ok("n", new Blob(["hi"], { type: "text/plain;charset=utf-8" }))).name, "n.txt");
  assert.equal((await ok("t", "data:text/plain,hello%20there%E4%B8%96")).blob.size, "hello there世".length + 2);

  await no("x.html", new Blob(["<script>alert(1)</script>"], { type: "text/html" }));
  await no("x.svg", new Blob(["<svg/>"], { type: "image/svg+xml" }));
  await no("x.svg", "data:image/svg+xml;base64," + b64(new TextEncoder().encode("<svg/>")));
  await no("x.js", new Blob(["1"], { type: "text/javascript" }));
  await no("x.exe", new Blob([Uint8Array.from([0x4d, 0x5a, 0x90])], { type: "application/x-msdownload" }));
  await no("x.exe", new Blob([Uint8Array.from([0x4d, 0x5a, 0x90])]));
  await no("x.png", new Blob(["<svg/>"], { type: "image/png" }));
  await no("x.png", `data:image/png;base64,${b64(new TextEncoder().encode("MZ not a png"))}`);
  await no("x.png", "data:image/png;base64");
  await no("x", 42);
  await no("x", { not: "a file" });
  await no("x", "blob:null/1234");
});

test("files over 32MB are refused before they are read", async () => {
  const big = new Blob([new Uint8Array(MAX_SAVE_FILE_BYTES + 1)], { type: "image/png" });
  assert.deepEqual(await prepareCardFile("x.png", big), { ok: false, reason: "too large" });
  assert.deepEqual(await prepareCardFile("x.txt", "a".repeat(MAX_SAVE_FILE_BYTES + 1)), { ok: false, reason: "too large" });
  assert.deepEqual(await prepareCardFile("x.txt", "é".repeat(MAX_SAVE_FILE_BYTES / 2 + 1)), { ok: false, reason: "too large" });
  const hugeDataUrl = "data:image/png;base64," + "A".repeat(Math.ceil(MAX_SAVE_FILE_BYTES / 3) * 4 + 2048);
  assert.deepEqual(await prepareCardFile("x.png", hugeDataUrl), { ok: false, reason: "too large" });
  const atCap = new Uint8Array(MAX_SAVE_FILE_BYTES);
  atCap.set(PNG);
  assert.ok((await prepareCardFile("x.png", new Blob([atCap], { type: "image/png" }))).ok);
});

test("one file per tap: no tap, a tap already spent, or a save in progress is refused", () => {
  let active: boolean | undefined = true;
  let now = 1_000;
  const gate = createSaveFileGate({ activation: () => (active === undefined ? undefined : { isActive: active }), now: () => now });
  assert.equal(gate.begin(), null);
  assert.equal(gate.begin(), "needs a tap", "a second file from the same tap, while the first saves");
  gate.end();
  now += 1_000;
  assert.equal(gate.begin(), "needs a tap", "a burst from the same tap");
  now += 4_000;
  assert.equal(gate.begin(), null, "the old tap has lapsed, so an active one is new");
  gate.end();
  now += 10_000;
  active = false;
  assert.equal(gate.begin(), "needs a tap", "card code on its own");
  active = undefined;
  assert.equal(gate.begin(), "needs a tap", "a browser that can't tell");
});

test("a refused file doesn't spend the tap", () => {
  let now = 0;
  const gate = createSaveFileGate({ activation: () => ({ isActive: true }), now: () => now });
  assert.equal(gate.begin(), null);
  gate.release();
  now += 100;
  assert.equal(gate.begin(), null);
});

function fakeEnv(over: Partial<SaveFileEnv> = {}) {
  const downloads: File[] = [];
  const shares: File[][] = [];
  const env: SaveFileEnv = {
    preferShare: false,
    makeFile: (blob, name, type) => new File([blob], name, { type }),
    download: (f) => { downloads.push(f); },
    canShare: () => true,
    share: async (d) => { shares.push(d.files); },
    ...over,
  };
  return { env, downloads, shares };
}

test("phones get the share sheet, cancel is {saved:false}, everything else downloads", async () => {
  const prepared = await prepareCardFile("w.png", new Blob([PNG], { type: "image/png" }));
  assert.ok(prepared.ok);
  const desktop = fakeEnv();
  assert.deepEqual(await deliverCardFile(prepared.file, desktop.env), { saved: true });
  assert.equal(desktop.shares.length, 0);
  assert.equal(desktop.downloads[0]!.name, "w.png");
  assert.equal(desktop.downloads[0]!.type, "image/png");

  const phone = fakeEnv({ preferShare: true });
  assert.deepEqual(await deliverCardFile(prepared.file, phone.env), { saved: true });
  assert.equal(phone.shares[0]![0]!.name, "w.png");
  assert.deepEqual(new Uint8Array(await phone.shares[0]![0]!.arrayBuffer()), PNG);
  assert.equal(phone.downloads.length, 0);

  const cancelled = fakeEnv({ preferShare: true, share: async () => { throw Object.assign(new Error("x"), { name: "AbortError" }); } });
  assert.deepEqual(await deliverCardFile(prepared.file, cancelled.env), { saved: false });
  assert.equal(cancelled.downloads.length, 0);

  const notAllowed = fakeEnv({ preferShare: true, share: async () => { throw Object.assign(new Error("x"), { name: "NotAllowedError" }); } });
  assert.deepEqual(await deliverCardFile(prepared.file, notAllowed.env), { saved: true });
  assert.equal(notAllowed.downloads.length, 1);

  const noFiles = fakeEnv({ preferShare: true, canShare: () => false });
  assert.deepEqual(await deliverCardFile(prepared.file, noFiles.env), { saved: true });
  assert.equal(noFiles.downloads.length, 1);
});

const neverAsk = async () => { throw new Error("asked the player though the tap was live"); };

test("saveCardFile with a live tap: saves straight away, one file per tap, and reports the reason", async () => {
  const now = 0;
  const gate = createSaveFileGate({ activation: () => ({ isActive: true }), now: () => now });
  const { env, downloads } = fakeEnv();
  const opts = { gate, env: () => env, available: true, ask: neverAsk };
  await assert.rejects(saveCardFile("x.png", new Blob([PNG]), { ...opts, available: false }), /not available here/);
  await assert.rejects(saveCardFile("x.html", new Blob(["<html>"], { type: "text/html" }), opts), /file type not allowed/);
  // the refused file left the tap for the right one
  assert.deepEqual(await saveCardFile("x.png", new Blob([PNG]), opts), { saved: true });
  await assert.rejects(saveCardFile("y.png", new Blob([PNG]), opts), /needs a tap/);
  assert.equal(downloads.length, 1);
});

test("no tap the host can see: the player is asked, and the file goes out inside their click on Save", async () => {
  const gate = createSaveFileGate({ activation: () => undefined, now: () => 0 });
  const shared: File[][] = [];
  const { env, downloads } = fakeEnv({ preferShare: true, share: async (d) => { shared.push(d.files); } });
  let asked: { name: string; save: () => void; answer: (yes: boolean) => void } | null = null;
  const ask = (name: string, save: () => void) => new Promise<boolean>((answer) => { asked = { name, save, answer }; });
  const opts = { gate, env: () => env, available: true, ask };

  // Save: the share runs synchronously inside the click, before the dialog's promise settles.
  const pending = saveCardFile("World/../Creator.png", `data:image/png;base64,${b64(PNG)}`, opts);
  await new Promise((r) => setImmediate(r));
  assert.ok(asked);
  const a = asked as { name: string; save: () => void; answer: (yes: boolean) => void };
  assert.equal(a.name, "World_.._Creator.png");
  // one dialog at a time
  await assert.rejects(saveCardFile("b.png", new Blob([PNG]), opts), /already asking the player/);
  a.save();
  assert.equal(shared.length, 1, "share ran inside the click");
  a.answer(true);
  assert.deepEqual(await pending, { saved: true });
  assert.deepEqual(new Uint8Array(await shared[0]![0]!.arrayBuffer()), PNG);

  // Dismiss: nothing saved.
  asked = null;
  const dismissed = saveCardFile("c.png", new Blob([PNG]), opts);
  await new Promise((r) => setImmediate(r));
  (asked as unknown as { answer: (yes: boolean) => void }).answer(false);
  assert.deepEqual(await dismissed, { saved: false });
  assert.equal(shared.length, 1);
  assert.equal(downloads.length, 0);

  // A file it may not save is refused before any dialog opens.
  asked = null;
  await assert.rejects(saveCardFile("x.svg", new Blob(["<svg/>"], { type: "image/svg+xml" }), opts), /file type not allowed/);
  assert.equal(asked, null);
});

test("the card's api.saveFile sends the Blob behind its own blob: URL to the host", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  const sent: SandboxMessage[] = [];
  Object.defineProperty(globalThis, "window", { configurable: true, value: { parent: { postMessage(data: unknown) { sent.push(unwrapMessage<SandboxMessage>(data)!); } } } });
  t.after(() => { if (previous) Object.defineProperty(globalThis, "window", previous); else Reflect.deleteProperty(globalThis, "window"); });
  installBlobUrlRegistry();
  const api = buildAPI({
    variables: {}, globalVariables: {}, worldName: "Test", worldId: "w1", sessionId: "s1", messages: [],
  } as unknown as Parameters<typeof buildAPI>[0]);

  const blob = new Blob([PNG], { type: "image/png" });
  const url = URL.createObjectURL(blob);
  const pending = api.saveFile("world.png", url);
  const call = sent.find((m) => m.type === "api-call");
  assert.ok(call && call.type === "api-call");
  assert.equal(call.method, "saveFile");
  assert.equal(call.args[0], "world.png");
  assert.equal(call.args[1], blob);
  resolveApiCall(call.callId, { saved: true });
  assert.deepEqual(await pending, { saved: true });

  const dataUrl = `data:image/png;base64,${b64(PNG)}`;
  void api.saveFile("w", dataUrl);
  assert.equal((sent.at(-1) as Extract<SandboxMessage, { type: "api-call" }>).args[1], dataUrl);

  URL.revokeObjectURL(url);
  const count = sent.length;
  await assert.rejects(api.saveFile("world.png", url), /revoked or not made by this card/);
  assert.equal(sent.length, count);
});
