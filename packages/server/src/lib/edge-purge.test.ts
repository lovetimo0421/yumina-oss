import test from "node:test";
import assert from "node:assert/strict";
import { cacheTagsForKey, createEdgePurger, folderTag, keyTag, memoryLaterStore, sourceUrlsForKey, tagForPrefix } from "./edge-purge.js";

test("a served file carries its own tag and one for each folder above it", () => {
  const tags = cacheTagsForKey("users/u1/avatars/a.png").split(",");
  assert.deepEqual(tags, [keyTag("users/u1/avatars/a.png"), folderTag("users/"), folderTag("users/u1/"), folderTag("users/u1/avatars/")]);
  assert.ok(tags.every(tag => /^[a-z0-9-]+$/.test(tag)), "printable, no spaces, nothing of the key itself");
  assert.equal(cacheTagsForKey("top.png"), keyTag("top.png"));
});

test("deleting a folder purges the tag its files carry, and a mid-name prefix widens to its folder", () => {
  const fileTags = cacheTagsForKey("users/u1/avatars/a.png").split(",");
  assert.ok(fileTags.includes(tagForPrefix("users/u1/")!));
  assert.ok(fileTags.includes(tagForPrefix("users/u1/avatars/a.png.cover-pre")!), "widened to users/u1/avatars/");
  assert.equal(tagForPrefix("users/u1/av"), folderTag("users/u1/"));
  assert.equal(tagForPrefix("loose"), null, "no folder to name: nothing is purged by tag");
  // Deeper than the tagged levels: the deepest tagged folder above it, which the file does carry.
  const deep = "a/b/c/d/e/f/g/h/i/j/file.bin";
  assert.ok(cacheTagsForKey(deep).split(",").includes(tagForPrefix("a/b/c/d/e/f/g/h/i/j/")!));
});

test("purges made together leave as one request, in batches, with the token", async () => {
  const calls: { url: string; auth: string; tags: string[] }[] = [];
  const purger = createEdgePurger({
    config: () => ({ zoneId: "zone1", token: "secret" }), batch: 2, flushMs: 5,
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, auth: (init.headers as Record<string, string>).Authorization!, tags: JSON.parse(init.body as string).tags });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch,
  });
  purger.key("a/1.png"); purger.key("a/1.png"); purger.key("a/2.png"); purger.prefix("b/");
  await purger.idle();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.flatMap(c => c.tags), [keyTag("a/1.png"), keyTag("a/2.png"), folderTag("b/")]);
  assert.equal(calls[0]!.url, "https://api.cloudflare.com/client/v4/zones/zone1/purge_cache");
  assert.equal(calls[0]!.auth, "Bearer secret");
});

test("a failed purge is retried, a refused one is not, and giving up is reported", async () => {
  let n = 0;
  const errors: string[][] = [];
  const flaky = createEdgePurger({
    config: () => ({ zoneId: "z", token: "t" }), flushMs: 1, wait: async () => {},
    fetch: (async () => new Response("", { status: ++n < 3 ? 503 : 200 })) as unknown as typeof fetch,
    onError: (_e, tags) => errors.push(tags),
  });
  flaky.key("k"); await flaky.idle();
  assert.equal(n, 3);
  assert.equal(errors.length, 0);

  let refused = 0;
  const denied = createEdgePurger({
    config: () => ({ zoneId: "z", token: "bad" }), flushMs: 1, wait: async () => {},
    fetch: (async () => { refused++; return new Response("", { status: 403 }); }) as unknown as typeof fetch,
    onError: (_e, tags) => errors.push(tags),
  });
  denied.key("k"); await denied.idle();
  assert.equal(refused, 1);
  assert.deepEqual(errors, [[keyTag("k")]]);
});

test("without a zone and token nothing is queued or sent", async () => {
  let called = 0;
  const off = createEdgePurger({ config: () => null, flushMs: 1, fetch: (async () => { called++; return new Response(""); }) as unknown as typeof fetch });
  assert.equal(off.enabled(), false);
  off.key("a"); off.prefix("b/"); await off.idle();
  assert.equal(called, 0);
});

const recorder = () => {
  const sent: { tags?: string[]; files?: string[] }[] = [];
  const fetcher = (async (_url: string, init: RequestInit) => { sent.push(JSON.parse(init.body as string)); return new Response("{}", { status: 200 }); }) as unknown as typeof fetch;
  return { sent, fetcher, files: () => sent.flatMap(s => s.files ?? []), tags: () => sent.flatMap(s => s.tags ?? []) };
};
const b64 = (key: string) => Buffer.from(key, "utf-8").toString("base64url");

test("a file is served at its key address and at each asset id that points to it", () => {
  assert.deepEqual(sourceUrlsForKey("https://x.test", "users/u1/a.png", ["id1"]), [
    `https://x.test/cdn/key/${b64("users/u1/a.png")}`, "https://x.test/cdn/id1", "https://x.test/cdn/id1/original",
  ]);
});

test("a delete purges the tag and every source address, with ids read before the file goes", async () => {
  const r = recorder();
  const order: string[] = [];
  const purger = createEdgePurger({
    config: () => ({ zoneId: "z", token: "t", origins: ["https://x.test", "https://creator.x.test"] }), flushMs: 1, fetch: r.fetcher,
    lookup: async keys => { order.push("lookup"); return new Map(keys.map(key => [key, ["id1"]])); },
  });
  const purge = purger.before(["users/u1/a.png"]);
  order.push("delete");
  assert.equal(r.sent.length, 0, "nothing leaves before the file is gone");
  purge();
  await purger.idle();
  assert.deepEqual(order, ["lookup", "delete"]);
  assert.deepEqual(r.tags(), [keyTag("users/u1/a.png")]);
  assert.deepEqual(r.files().sort(), [
    "https://creator.x.test/cdn/id1", "https://creator.x.test/cdn/id1/original", `https://creator.x.test/cdn/key/${b64("users/u1/a.png")}`,
    "https://x.test/cdn/id1", "https://x.test/cdn/id1/original", `https://x.test/cdn/key/${b64("users/u1/a.png")}`,
  ].sort());
});

test("a lookup that fails still purges the tag and the key address", async () => {
  const r = recorder();
  const errors: unknown[] = [];
  const purger = createEdgePurger({
    config: () => ({ zoneId: "z", token: "t", origins: ["https://x.test"] }), flushMs: 1, fetch: r.fetcher,
    lookup: async () => { throw new Error("database away"); }, onError: error => errors.push(error),
  });
  purger.key("users/u1/a.png");
  await purger.idle();
  assert.equal(errors.length, 1);
  assert.deepEqual(r.tags(), [keyTag("users/u1/a.png")]);
  assert.deepEqual(r.files(), [`https://x.test/cdn/key/${b64("users/u1/a.png")}`]);
});

test("a deleted asset record purges its id addresses on its own", async () => {
  const r = recorder();
  const purger = createEdgePurger({ config: () => ({ zoneId: "z", token: "t", origins: ["https://x.test"] }), flushMs: 1, fetch: r.fetcher });
  purger.assetIds(["id7"]);
  await purger.idle();
  assert.deepEqual(r.files(), ["https://x.test/cdn/id7", "https://x.test/cdn/id7/original"]);
  assert.deepEqual(r.tags(), []);
});

test("every source address is purged a second time once the resizer's source copy has expired", async () => {
  const r = recorder();
  let clock = 1_000_000;
  const purger = createEdgePurger({
    config: () => ({ zoneId: "z", token: "t", origins: ["https://x.test"] }), flushMs: 1, fetch: r.fetcher,
    later: memoryLaterStore(), laterDelayMs: () => 600_000, now: () => clock,
    lookup: async keys => new Map(keys.map(key => [key, ["id1"]])),
  });
  purger.key("users/u1/a.png");
  await purger.idle();
  const first = r.files().sort();
  assert.equal(first.length, 3);

  clock += 599_000;
  assert.equal(await purger.runDue(), 0, "not before the delay has passed");
  clock += 1_000;
  assert.equal(await purger.runDue(), 3);
  assert.deepEqual(r.files().slice(3).sort(), first, "the same addresses, a second time");
  assert.equal(await purger.runDue(), 0, "and only once");
});

test("a second round that fails is booked again, and is a no-op when purge is off", async () => {
  let clock = 0, fail = true;
  const sent: string[][] = [];
  const purger = createEdgePurger({
    config: () => ({ zoneId: "z", token: "t", origins: ["https://x.test"] }), flushMs: 1, wait: async () => {}, onError: () => {},
    later: memoryLaterStore(), laterDelayMs: () => 100, now: () => clock,
    fetch: (async (_u: string, init: RequestInit) => { const body = JSON.parse(init.body as string); if (body.files) sent.push(body.files); return new Response("", { status: fail && sent.length > 1 ? 503 : 200 }); }) as unknown as typeof fetch,
  });
  purger.assetIds(["id9"]);
  await purger.idle();
  clock = 100;
  assert.equal(await purger.runDue(), 2);
  fail = false;
  assert.equal(await purger.runDue(), 0, "booked for five minutes later, not lost");
  clock = 100 + 5 * 60_000;
  assert.equal(await purger.runDue(), 2);

  const off = createEdgePurger({ config: () => null, later: memoryLaterStore() });
  assert.equal(await off.runDue(), 0);
});
