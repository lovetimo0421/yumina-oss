import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { and, eq } from "drizzle-orm";
import { Hono, type Handler } from "hono";
import sharp from "sharp";
import { db } from "../db/index.js";
import { assetFolders, assetReferences, user, userAssets, worlds } from "../db/schema.js";
import { authMiddleware } from "../middleware/auth.js";
import { INLINE_ASSET_FOLDER, libraryInlineUpload, postUserAssetRoute } from "../lib/inline-asset-upload.js";
import { decodeInlineDataUri } from "../lib/inline-assets.js";
import type { AppEnv } from "../lib/types.js";
import { worldRoutes } from "./worlds.js";

before(async () => { await import(new URL("../../scripts/test-local-schema.mjs", import.meta.url).href); });

// Run only through scripts/test-local.mjs (isolated in-memory database, local
// disk storage). The save route is mounted without its session check;
// `x-test-user` says who saves.
const app = new Hono<AppEnv>();
app.onError((err, c) => c.text(String((err as Error).stack ?? err).slice(0, 600), 500));
app.use("*", async (c, next) => {
  const id = c.req.header("x-test-user")!;
  const [row] = await db.select({ id: user.id, name: user.name, role: user.role }).from(user).where(eq(user.id, id));
  c.set("user", { ...row, image: null } as unknown as AppEnv["Variables"]["user"]);
  await next();
});
const patchHandlers = worldRoutes.routes.filter((r) => r.method === "PATCH" && r.path === "/:id" && r.handler !== authMiddleware)
  .map((r) => r.handler as Handler<AppEnv>);
app.on("PATCH", "/:id", ...(patchHandlers as [Handler<AppEnv>]));
const save = (who: string, worldId: string, body: unknown) => app.request(`/${worldId}`, {
  method: "PATCH", headers: { "x-test-user": who, "Content-Type": "application/json" }, body: JSON.stringify(body),
});

async function person() {
  const id = crypto.randomUUID();
  await db.insert(user).values({ id, name: "Maker", email: `${id}@test.local`, username: `u${id.slice(0, 8)}` });
  return id;
}

async function card(creatorId: string, schema: Record<string, unknown>) {
  const [w] = await db.insert(worlds).values({ creatorId, name: "Pixel Inn", description: "", status: "draft", isPublished: false, schema, language: "en" }).returning();
  return w!;
}

/** A real picture, as a creator would paste it. */
async function pngDataUri(seed: number) {
  const raw = Buffer.alloc(16 * 16 * 3, 0).map((_, i) => (i * 37 + seed * 101) % 256);
  const png = await sharp(raw, { raw: { width: 16, height: 16, channels: 3 } }).png().toBuffer();
  return `data:image/png;base64,${png.toString("base64")}`;
}

const root = (code: string) => ({ id: "root", name: "Root", entryFile: "index.tsx", files: { "index.tsx": code } });

describe("saving a card with a picture pasted into its code", { concurrency: false }, () => {
  it("files the picture in the library and stores its ref instead of refusing the save", async () => {
    const maker = await person();
    const w = await card(maker, { name: "Pixel Inn", entries: [], rootComponent: root("export default function App() { return <Chat />; }") });
    const pic = await pngDataUri(1);
    const code = `export default function App() { return <div><img src="${pic}" /><Chat /></div>; }`;

    const res = await save(maker, w.id, { schema: { name: "Pixel Inn", entries: [], rootComponent: root(code) } });
    assert.equal(res.status, 200, await res.clone().text());
    const body = await res.json() as { data: { inlineAssets?: { saved: number } } };
    assert.deepEqual(body.data.inlineAssets, { saved: 1 });

    const [row] = await db.select({ schema: worlds.schema }).from(worlds).where(eq(worlds.id, w.id));
    const stored = (row!.schema as { rootComponent: { files: Record<string, string> } }).rootComponent.files["index.tsx"]!;
    const ref = /<img src="@asset:([0-9a-f-]{36})" \/>/.exec(stored);
    assert.ok(ref, stored.slice(0, 200));
    assert.ok(!stored.includes("base64,"));

    const [asset] = await db.select().from(userAssets).where(eq(userAssets.id, ref[1]!));
    assert.equal(asset?.userId, maker);
    assert.equal(asset?.type, "image");
    assert.equal(asset?.mimeType, "image/png");
    assert.match(asset!.filename, /^Pixel Inn-[0-9a-f]{8}\.png$/);
    const [folder] = await db.select().from(assetFolders).where(eq(assetFolders.id, asset!.folderId!));
    assert.equal(folder?.name, INLINE_ASSET_FOLDER);
    const linked = await db.select().from(assetReferences).where(and(eq(assetReferences.worldId, w.id), eq(assetReferences.assetId, ref[1]!)));
    assert.equal(linked.length, 1);

    // The same picture pasted again (through the change-set autosave) is the
    // asset already in the library, not a second upload.
    const [now] = await db.select({ updatedAt: worlds.updatedAt }).from(worlds).where(eq(worlds.id, w.id));
    const again = await save(maker, w.id, {
      baseUpdatedAt: now!.updatedAt!.toISOString(),
      schemaChanges: [{ op: "file", name: "bg.tsx", content: `export const BG = "${pic}";` }],
    });
    assert.equal(again.status, 200, await again.clone().text());
    assert.deepEqual(((await again.json()) as { data: { inlineAssets?: unknown } }).data.inlineAssets, { saved: 1 });
    const [after] = await db.select({ schema: worlds.schema }).from(worlds).where(eq(worlds.id, w.id));
    const bg = (after!.schema as { rootComponent: { files: Record<string, string> } }).rootComponent.files["bg.tsx"];
    // A JS constant: the runtime doesn't resolve refs there, so it gets the address.
    assert.equal(bg, `export const BG = "/cdn/${ref[1]}/original";`);
    assert.equal((await db.select().from(userAssets).where(eq(userAssets.userId, maker))).length, 1);
  });

  it("leaves data URIs an old card already has alone", async () => {
    const maker = await person();
    const old = await pngDataUri(2);
    const w = await card(maker, { name: "Old Card", entries: [{ id: "lore", content: `![](${old})` }] });
    const res = await save(maker, w.id, { schema: { name: "Old Card", entries: [{ id: "lore", content: `![](${old})` }, { id: "new", content: "more lore" }] } });
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal(((await res.json()) as { data: { inlineAssets?: unknown } }).data.inlineAssets, undefined);
    const [row] = await db.select({ schema: worlds.schema }).from(worlds).where(eq(worlds.id, w.id));
    assert.equal((row!.schema as { entries: Array<{ content: string }> }).entries[0]!.content, `![](${old})`);
    assert.equal((await db.select().from(userAssets).where(eq(userAssets.userId, maker))).length, 0);
  });

  it("gives the upload slot back when storing or filing fails, and says 'in progress' when slots are full", async () => {
    const maker = await person();
    const file = decodeInlineDataUri(await pngDataUri(3));
    assert.ok(!("error" in file));
    const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
    const spy: typeof postUserAssetRoute = (as, path, body) => {
      calls.push({ path, body: body as Record<string, unknown> });
      return postUserAssetRoute(as, path, body);
    };

    // The storage write fails after the slot was reserved.
    const failingPut = libraryInlineUpload({ userId: maker, worldId: null, cardName: "Slots" }, {
      post: spy, put: async () => { throw new Error("storage down"); },
    });
    const stored = await failingPut(file);
    assert.equal(stored.ok, false);
    const reserved = calls.find((c) => c.path === "/upload-url")!;
    const released = calls.find((c) => c.path === "/release-upload");
    assert.ok(released, "slot released");
    assert.equal(released.body.requestId, reserved.body.requestId);
    assert.equal(typeof released.body.key, "string");

    // Filing (register) refuses: released too.
    calls.length = 0;
    const failingRegister = libraryInlineUpload({ userId: maker, worldId: null, cardName: "Slots" }, {
      put: async () => {},
      post: async (as, path, body) => {
        calls.push({ path, body: body as Record<string, unknown> });
        if (path === "/") return { status: 400, json: { error: "Invalid uploaded object" }, headers: new Headers() };
        return postUserAssetRoute(as, path, body);
      },
    });
    const filed = await failingRegister(file);
    assert.equal(filed.ok, false);
    assert.deepEqual(calls.map((c) => c.path), ["/upload-url", "/", "/release-upload"]);

    // All concurrent slots busy: a wait of seconds, not the hourly limit.
    const busy = libraryInlineUpload({ userId: maker, worldId: null, cardName: "Slots" }, {
      post: async () => ({ status: 429, json: { error: "Upload limit reached", code: "UPLOAD_BUSY" }, headers: new Headers() }),
    });
    const refused = await busy(file);
    assert.ok(!refused.ok);
    assert.match(refused.error, /still in progress/);
    assert.doesNotMatch(refused.error, /as many files as allowed/);
  });

  it("refuses with the reason when a file can't go into the library", async () => {
    const maker = await person();
    const w = await card(maker, { name: "Vector", entries: [] });
    const svg = `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${"<rect/>".repeat(40)}</svg>`).toString("base64")}`;
    const res = await save(maker, w.id, { schema: { name: "Vector", entries: [{ id: "e", content: `![](${svg})` }] } });
    assert.equal(res.status, 400);
    const body = await res.json() as { code?: string; message?: string };
    assert.equal(body.code, "INLINE_ASSET_FAILED");
    assert.match(body.message ?? "", /SVG/);
    const [row] = await db.select({ schema: worlds.schema }).from(worlds).where(eq(worlds.id, w.id));
    assert.deepEqual((row!.schema as { entries: unknown[] }).entries, []);
  });
});
