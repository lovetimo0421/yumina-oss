import "../test/database-fixture.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, before, mock, test } from "node:test";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { follows, rulesPublicTables, user, worlds, worldTesters } from "../db/schema.js";
import { rulesTablesSql } from "../db/rules-tables.js";
import { userBlocks } from "../db/schema.js";
import { checkRulesTicket } from "./rules-room.js";
import { MAX_PUBLIC_TABLES_PER_HOST, listPublicTables, parseRulesTableCode, setTablePublic, signTablesQuery, tableVisibility, type LiveTable } from "./rules-tables.js";

const p = `rt-${crypto.randomUUID().slice(0, 8)}`;
const ids = { author: `${p}-author`, host: `${p}-host`, ann: `${p}-ann`, tester: `${p}-tester`, rude: `${p}-rude` };
const card = { pub: "", draft: "", adult: "" };
const rules = { enabled: true, mode: "rules", rulesFile: "rules.js", minSeats: 2, maxSeats: 4 };
const schema = (mp: unknown) => ({ id: "w", name: "Werewolf", entries: [], variables: [], settings: { multiplayer: mp }, rootComponent: { files: { "rules.js": "module.exports = {}" } } });

/** What the game server says is open right now. */
let live: LiveTable[] = [];
function fakeGameServer() {
  mock.method(globalThis, "fetch", async (input: string | URL) => {
    const url = new URL(String(input));
    assert.equal(url.pathname, "/internal/rules-tables");
    const wanted = (url.searchParams.get("ids") ?? "").split(",");
    // game-rt answers at most 50 ids a call (game-server rules/tables-endpoint.ts).
    if (wanted.length > 50) return new Response(JSON.stringify({ error: "bad-ids" }), { status: 400 });
    const ts = Number(url.searchParams.get("ts"));
    assert.equal(url.searchParams.get("sig"), signTablesQuery("dev-secret", ts, wanted), "signed with the ticket key");
    return new Response(JSON.stringify({ tables: live.filter((t) => wanted.includes(t.roomId)) }), { status: 200 });
  });
}
const table = (code: string, worldId: string, hostId: string, extra: Partial<LiveTable> = {}): LiveTable => ({
  roomId: `rules:${code}`, worldId, hostId, name: "Werewolf", phase: "lobby", minSeats: 2, maxSeats: 4,
  seats: [{ id: `p-${hostId}`, ai: false, online: true, user: hostId }], watchers: 0, ...extra,
});

before(async () => {
  await db.insert(user).values([
    { id: ids.author, name: "Author", email: `${ids.author}@test.invalid` },
    { id: ids.host, name: "Hana", email: `${ids.host}@test.invalid` },
    { id: ids.ann, name: "Ann", email: `${ids.ann}@test.invalid` },
    { id: ids.tester, name: "Tess", email: `${ids.tester}@test.invalid` },
    { id: ids.rude, name: "Rude", email: `${ids.rude}@test.invalid` },
  ]);
  const [pub] = await db.insert(worlds).values({ creatorId: ids.author, name: "Werewolf", status: "published", isPublished: true, schema: schema(rules) }).returning();
  const [draft] = await db.insert(worlds).values({ creatorId: ids.author, name: "Werewolf draft", status: "draft", schema: schema(rules) }).returning();
  const [adult] = await db.insert(worlds).values({ creatorId: ids.author, name: "Night", status: "published", isPublished: true, ageRating: "18+", schema: schema(rules) }).returning();
  Object.assign(card, { pub: pub!.id, draft: draft!.id, adult: adult!.id });
  await db.insert(worldTesters).values({ worldId: card.draft, userId: ids.tester, invitedBy: ids.author });
});
afterEach(() => { mock.restoreAll(); live = []; });

test("the SQL file is the boot DDL", () => {
  const file = readFileSync(new URL("../../scripts/rules-tables.sql", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.equal(file.replace(/^(--.*\n)+/, ""), rulesTablesSql());
});

test("table codes", () => {
  assert.equal(parseRulesTableCode("rules:ab12"), "AB12");
  assert.equal(parseRulesTableCode(" XYZ9 "), "XYZ9");
  assert.equal(parseRulesTableCode("x"), null);
  assert.equal(parseRulesTableCode("bad code"), null);
});

test("a draft's tables seat its creator and testers, nobody else", async () => {
  assert.equal(await checkRulesTicket(ids.author, card.draft), null);
  assert.equal(await checkRulesTicket(ids.tester, card.draft), null, "a tester on the list tries the table before release");
  assert.deepEqual(await checkRulesTicket(ids.ann, card.draft), { error: "world-unavailable", status: 403 });
  assert.equal(await checkRulesTicket(ids.ann, card.pub), null);
});

test("only the host lists a table, only on a published card, and it shows to others", async () => {
  fakeGameServer();
  live = [table("WOLF1", card.pub, ids.host)];
  assert.deepEqual(await setTablePublic(ids.ann, card.pub, "WOLF1", true), { ok: false, error: "not-host", status: 403 });
  assert.deepEqual(await tableVisibility(ids.host, card.pub, "WOLF1"), { listed: false, host: true, canList: true });
  assert.deepEqual(await setTablePublic(ids.host, card.pub, "WOLF1", true), { ok: true, listed: true });

  const seen = await listPublicTables(ids.ann, card.pub);
  assert.ok(Array.isArray(seen));
  assert.equal(seen.length, 1);
  assert.deepEqual({ ...seen[0], createdAt: "" }, {
    code: "WOLF1", hostName: "Hana", hostImage: null, phase: "lobby", seated: 1, minSeats: 2, maxSeats: 4,
    online: 1, ai: 0, watchers: 0, takeable: 0, joinable: true, you: false, createdAt: "", live: false,
    worldId: card.pub, password: false, meta: null, friend: false,
  });
  const hostView = await listPublicTables(ids.host, card.pub);
  assert.equal(Array.isArray(hostView) && hostView[0]!.you, true);

  // 好友在玩: a friend is someone who follows you back.
  await db.insert(follows).values({ followerId: ids.ann, followingId: ids.host });
  const oneWay = await listPublicTables(ids.ann, card.pub);
  assert.equal(Array.isArray(oneWay) && oneWay[0]!.friend, false, "following the host is not friendship yet");
  await db.insert(follows).values({ followerId: ids.host, followingId: ids.ann });
  const asFriend = await listPublicTables(ids.ann, card.pub);
  assert.equal(Array.isArray(asFriend) && asFriend[0]!.friend, true);
  await db.delete(follows);

  live = [table("TEST1", card.draft, ids.author)];
  assert.deepEqual(await setTablePublic(ids.author, card.draft, "TEST1", true), { ok: false, error: "card-not-published", status: 409 });
  assert.deepEqual(await listPublicTables(ids.tester, card.draft), [], "a draft never lists tables");
  await db.delete(rulesPublicTables);
});

test("a realtime card's live room lists the same way, and leaves the list when locked or full", async () => {
  fakeGameServer();
  const [rt] = await db.insert(worlds).values({ creatorId: ids.author, name: "Tanks", status: "published", isPublished: true, schema: schema({ enabled: true, mode: "rules", minSeats: 2, maxSeats: 3 }) }).returning();
  const room = (extra: Partial<LiveTable> = {}) => table("TANK1", rt!.id, ids.host, { roomId: "live:TANK1", name: null, minSeats: 1, maxSeats: 16, ...extra });
  assert.equal(parseRulesTableCode("live:tank1"), "live:TANK1");
  live = [room()];
  assert.deepEqual(await tableVisibility(ids.host, rt!.id, "live:TANK1"), { listed: false, host: true, canList: true });
  assert.deepEqual(await setTablePublic(ids.host, rt!.id, "live:TANK1", true), { ok: true, listed: true });
  const seen = await listPublicTables(ids.ann, rt!.id);
  assert.ok(Array.isArray(seen));
  assert.deepEqual({ code: seen[0]!.code, live: seen[0]!.live, maxSeats: seen[0]!.maxSeats, joinable: seen[0]!.joinable }, { code: "TANK1", live: true, maxSeats: 3, joinable: true }, "seats come from the card's setting");
  live = [room({ phase: "play" })];
  assert.equal((await listPublicTables(ids.ann, rt!.id) as unknown[]).length, 1, "a game going still takes people");
  live = [room({ locked: true })];
  assert.deepEqual(await listPublicTables(ids.ann, rt!.id), [], "locked: nobody new gets in");
  const seats = [ids.host, ids.tester, ids.rude].map((u) => ({ id: u, ai: false, online: true, user: u }));
  live = [room({ seats })];
  assert.deepEqual(await listPublicTables(ids.ann, rt!.id), [], "full at the card's maximum");
  assert.equal((await listPublicTables(ids.host, rt!.id) as unknown[]).length, 1, "but its people still see it");
  await db.delete(rulesPublicTables);
});

test("live rooms: the host's password flag and meta reach the list; every language version of a card shares its live rooms", async () => {
  fakeGameServer();
  const group = `lg-${p}`;
  const mp = { enabled: true, mode: "rules", minSeats: 2, maxSeats: 6 };
  const [zh] = await db.insert(worlds).values({ creatorId: ids.author, name: "坦克", status: "published", isPublished: true, language: "zh", languageGroupId: group, schema: schema(mp) }).returning();
  const [en] = await db.insert(worlds).values({ creatorId: ids.author, name: "Tanks", status: "published", isPublished: true, language: "en", languageGroupId: group, schema: schema(mp) }).returning();
  const [ja] = await db.insert(worlds).values({ creatorId: ids.author, name: "戦車", status: "draft", language: "ja", languageGroupId: group, schema: schema(mp) }).returning();
  const room = (code: string, worldId: string, extra: Partial<LiveTable> = {}) => table(code, worldId, ids.host, { roomId: `live:${code}`, name: null, minSeats: 1, maxSeats: 16, ...extra });
  live = [room("ZH1", zh!.id, { password: true, meta: { n: "周五局" } }), room("JA1", ja!.id), table("RULE1", zh!.id, ids.host)];
  assert.deepEqual(await setTablePublic(ids.host, zh!.id, "live:ZH1", true), { ok: true, listed: true });
  assert.deepEqual(await setTablePublic(ids.host, zh!.id, "RULE1", true), { ok: true, listed: true });
  // A draft version can't list (and wouldn't be shown).
  await db.insert(rulesPublicTables).values({ roomId: "live:JA1", worldId: ja!.id, hostId: ids.host });
  const fromEn = await listPublicTables(ids.ann, en!.id);
  assert.ok(Array.isArray(fromEn));
  assert.deepEqual(fromEn.map((t) => [t.code, t.worldId, t.password, t.meta]), [["ZH1", zh!.id, true, { n: "周五局" }]],
    "the English version sees the Chinese live room (not its rules table, not a draft version's room)");
  const fromZh = await listPublicTables(ids.ann, zh!.id);
  assert.deepEqual(Array.isArray(fromZh) && fromZh.map((t) => t.code).sort(), ["RULE1", "ZH1"]);
  // A version the viewer couldn't enter (here: rated 18+, and ann has no birth year) keeps its rooms to itself.
  const [ko] = await db.insert(worlds).values({ creatorId: ids.author, name: "탱크", status: "published", isPublished: true, ageRating: "18+", language: "ko", languageGroupId: group, schema: schema(mp) }).returning();
  live = [...live, room("KO1", ko!.id)];
  await db.insert(rulesPublicTables).values({ roomId: "live:KO1", worldId: ko!.id, hostId: ids.host });
  const fromEn2 = await listPublicTables(ids.ann, en!.id);
  assert.deepEqual(Array.isArray(fromEn2) && fromEn2.map((t) => t.code), ["ZH1"], "an 18+ version's room isn't shown past its adult gate");
  await db.delete(rulesPublicTables);
});

test("many rooms: every one is read (in batches), the newest included, and a lobby can ask for up to 200", async () => {
  fakeGameServer();
  const mp = { enabled: true, mode: "rules", minSeats: 1, maxSeats: 6 };
  const [card2] = await db.insert(worlds).values({ creatorId: ids.author, name: "Busy", status: "published", isPublished: true, schema: schema(mp) }).returning();
  const hosts = Array.from({ length: 120 }, (_, i) => `${p}-h${i}`);
  await db.insert(user).values(hosts.map((id) => ({ id, name: id, email: `${id}@test.invalid` })));
  const codes = hosts.map((_, i) => `B${String(i).padStart(3, "0")}`);
  live = codes.map((code, i) => table(code, card2!.id, hosts[i]!, { roomId: `live:${code}`, name: null, minSeats: 1, maxSeats: 16 }));
  const t0 = Date.now() - 1_000_000;
  await db.insert(rulesPublicTables).values(codes.map((code, i) => ({ roomId: `live:${code}`, worldId: card2!.id, hostId: hosts[i]!, createdAt: new Date(t0 + i * 1000) })));
  const all = await listPublicTables(ids.ann, card2!.id, { limit: 200 });
  assert.ok(Array.isArray(all));
  assert.equal(all.length, 120, "past game-rt's 50 ids a call, nothing is dropped");
  assert.ok(all.some((t) => t.code === "B119"), "the newest room is there");
  assert.equal((await listPublicTables(ids.ann, card2!.id) as unknown[]).length, 40, "the card page's default");
  await db.insert(userBlocks).values({ blockerId: ids.ann, blockedId: hosts[7]! });
  const seen = await listPublicTables(ids.ann, card2!.id, { limit: 200 });
  assert.ok(Array.isArray(seen) && seen.length === 119 && !seen.some((t) => t.code === "B007"), "one block query still hides a blocked host's room");
  await db.delete(userBlocks).where(eq(userBlocks.blockerId, ids.ann));
  await db.delete(rulesPublicTables);
});

test("a table that ends, closes or fills its seats leaves the list or turns watch-only", async () => {
  fakeGameServer();
  live = [table("A1", card.pub, ids.host), table("B1", card.pub, ids.author)];
  await setTablePublic(ids.host, card.pub, "A1", true);
  await setTablePublic(ids.author, card.pub, "B1", true);
  live = [table("A1", card.pub, ids.host, { phase: "play", seats: [{ id: "p-host", ai: false, online: true, user: ids.host }, { id: "ai-1", ai: true, online: false }] })];
  const seen = await listPublicTables(ids.ann, card.pub);
  assert.ok(Array.isArray(seen));
  assert.deepEqual(seen.map((t) => [t.code, t.phase, t.joinable, t.ai]), [["A1", "play", false, 1]]);
  assert.deepEqual((await db.select().from(rulesPublicTables)).map((r) => r.roomId), ["rules:A1"], "the closed table's listing is gone");
  live = [table("A1", card.pub, ids.host, { phase: "over" })];
  assert.deepEqual(await listPublicTables(ids.ann, card.pub), []);
  assert.equal((await db.select().from(rulesPublicTables)).length, 0);
});

test("a host lists at most a few tables; closed ones don't count", async () => {
  fakeGameServer();
  const codes = ["H1", "H2", "H3"];
  live = codes.map((c) => table(c, card.pub, ids.host));
  for (const c of codes.slice(0, MAX_PUBLIC_TABLES_PER_HOST)) assert.equal((await setTablePublic(ids.host, card.pub, c, true)).ok, true);
  assert.deepEqual(await setTablePublic(ids.host, card.pub, "H3", true), { ok: false, error: "too-many-public-tables", status: 429 });
  live = live.filter((t) => t.roomId !== "rules:H1");
  assert.deepEqual(await setTablePublic(ids.host, card.pub, "H3", true), { ok: true, listed: true });
  assert.deepEqual(await setTablePublic(ids.host, card.pub, "H3", false), { ok: true, listed: false });
  await db.delete(rulesPublicTables);
});

test("blocks and the adult gate hide tables", async () => {
  fakeGameServer();
  live = [table("R1", card.pub, ids.rude), table("N1", card.adult, ids.host)];
  await setTablePublic(ids.rude, card.pub, "R1", true);
  await setTablePublic(ids.host, card.adult, "N1", true);
  await db.insert(userBlocks).values({ blockerId: ids.ann, blockedId: ids.rude });
  assert.deepEqual(await listPublicTables(ids.ann, card.pub), [], "a host Ann blocked");
  assert.deepEqual(await listPublicTables(ids.ann, card.adult), [], "Ann has no birth year on file");
  await db.delete(rulesPublicTables);
});

test("someone blocked by the card's creator (or blocking them) gets no ticket to its rooms", async () => {
  await db.insert(userBlocks).values({ blockerId: ids.author, blockedId: ids.rude });
  assert.deepEqual(await checkRulesTicket(ids.rude, card.pub), { error: "world-not-found", status: 404 });
  assert.deepEqual(await checkRulesTicket(ids.rude, card.pub, undefined, { live: true }), { error: "world-not-found", status: 404 });
  assert.equal(await checkRulesTicket(ids.ann, card.pub), null);
  await db.delete(userBlocks).where(eq(userBlocks.blockerId, ids.author));
});

test("when the game server can't be asked, nothing is unlisted", async () => {
  await db.insert(rulesPublicTables).values({ roomId: "rules:KEEP1", worldId: card.pub, hostId: ids.host });
  mock.method(globalThis, "fetch", async () => new Response("down", { status: 503 }));
  assert.deepEqual(await listPublicTables(ids.ann, card.pub), []);
  assert.equal((await db.select().from(rulesPublicTables)).length, 1);
  await db.delete(rulesPublicTables);
});

test("a game in play with a seat to take over is joinable; a table whose host left stays listed under the new host", async () => {
  fakeGameServer();
  live = [table("T1", card.pub, ids.host)];
  await setTablePublic(ids.host, card.pub, "T1", true);
  live = [table("T1", card.pub, ids.host, { phase: "play", seats: [{ id: "p-host", ai: false, online: true, user: ids.host }, { id: "ai-1", ai: true, online: false, takeable: true }] })];
  let seen = await listPublicTables(ids.ann, card.pub);
  assert.ok(Array.isArray(seen));
  assert.deepEqual(seen.map((t) => [t.code, t.phase, t.takeable, t.joinable]), [["T1", "play", 1, true]]);
  // The host leaves; the game server hands the table to Ann's seat.
  live = [table("T1", card.pub, ids.ann, { phase: "play", seats: [{ id: "p-ann", ai: false, online: true, user: ids.ann }, { id: "ai-1", ai: true, online: false }] })];
  seen = await listPublicTables(ids.tester, card.pub);
  assert.ok(Array.isArray(seen));
  assert.deepEqual(seen.map((t) => [t.code, t.joinable]), [["T1", false]], "still listed, watch-only now");
  assert.equal((await db.select().from(rulesPublicTables))[0]!.hostId, ids.ann, "the listing follows the new host");
  assert.deepEqual(await setTablePublic(ids.ann, card.pub, "T1", false), { ok: true, listed: false }, "the new host can unlist it");
  assert.equal((await db.select().from(rulesPublicTables)).length, 0);
});
