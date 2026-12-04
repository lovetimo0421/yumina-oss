import "../test/database-fixture.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, before, beforeEach, mock, test } from "node:test";
import { Hono } from "hono";
import { db } from "../db/index.js";
import { user, userBlocks, worlds, worldCollaborators } from "../db/schema.js";
import { cardWorksSql } from "../db/card-works.js";
import { auth } from "../lib/auth.js";
import { WORK_HIDE_AT_REPORTS, WORKS_PER_PERSON, cardWorkRoutes } from "./card-works.js";

const app = new Hono().route("/api/card-works", cardWorkRoutes);
const p = `cw-${crypto.randomUUID().slice(0, 8)}`;
const ids = { author: `${p}-author`, editor: `${p}-editor`, ann: `${p}-ann`, bea: `${p}-bea`, cy: `${p}-cy`, dee: `${p}-dee`, eve: `${p}-eve` };
const card = { zh: "", en: "", draft: "" };

function call(path: string, actor: string, method = "GET", body?: unknown) {
  return app.request(path, {
    method,
    headers: { "x-test-user": actor, "Content-Type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}
const json = async (r: Response) => (await r.json()) as { data?: any; error?: string; code?: string };
const tank = (name: string, code = "function think(){return {move:1}}") => ({ name, data: { code }, meta: { model: "me" } });

before(async () => {
  await db.insert(user).values(Object.values(ids).map((id) => ({ id, name: id.slice(p.length + 1), email: `${id}@test.invalid` })));
  const group = `${p}-group`;
  const schema = { id: "w", name: "Tanks", entries: [], variables: [] };
  const [zh] = await db.insert(worlds).values({ creatorId: ids.author, name: "坦克", status: "published", languageGroupId: group, schema }).returning();
  const [en] = await db.insert(worlds).values({ creatorId: ids.author, name: "Tanks", status: "published", languageGroupId: group, schema }).returning();
  const [draft] = await db.insert(worlds).values({ creatorId: ids.author, name: "Draft", status: "draft", schema }).returning();
  Object.assign(card, { zh: zh!.id, en: en!.id, draft: draft!.id });
  await db.insert(worldCollaborators).values({ worldId: card.zh, userId: ids.editor, role: "editor", status: "accepted", invitedBy: ids.author } as never);
});

beforeEach(() => {
  mock.method(auth.api, "getSession", async ({ headers }: { headers: Headers }) => {
    const id = headers.get("x-test-user");
    return id ? { user: { id, name: id }, session: { id: `${id}-session`, userId: id, expiresAt: new Date(Date.now() + 60_000), token: "fixture" } } : null;
  });
});
afterEach(() => mock.restoreAll());

test("the SQL file is the boot DDL", () => {
  const file = readFileSync(new URL("../../scripts/card-works.sql", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.equal(file.replace(/^(--.*\n)+/, ""), cardWorksSql());
});

test("a player shares a work; every language version sees it; data comes with one work, not the list", async () => {
  const made = await call(`/api/card-works/${card.zh}/tank`, ids.ann, "POST", tank("绕后刺客"));
  assert.equal(made.status, 201);
  const work = (await json(made)).data;
  assert.equal(work.mine, true);
  assert.deepEqual(work.data, { code: "function think(){return {move:1}}" });

  const list = (await json(await call(`/api/card-works/${card.en}/tank`, ids.bea))).data;
  assert.equal(list.works.length, 1);
  assert.equal(list.works[0].name, "绕后刺客");
  assert.equal(list.works[0].author.name, "ann");
  assert.equal(list.works[0].mine, false);
  assert.equal("data" in list.works[0], false, "the list is light");
  assert.equal(list.canModerate, false);
  const one = (await json(await call(`/api/card-works/${card.en}/tank/${work.id}`, ids.bea))).data;
  assert.deepEqual(one.data, work.data);

  assert.equal((await json(await call(`/api/card-works/${card.zh}/level`, ids.bea))).data.works.length, 0, "kinds are apart");
  assert.equal((await call(`/api/card-works/${card.draft}/tank`, ids.bea)).status, 404, "a draft is only its team's");
  assert.equal((await json(await call(`/api/card-works/${card.draft}/tank`, ids.author))).data.works.length, 0, "a draft keeps its own gallery");
});

test("likes count once per person and sort the top list", async () => {
  const a = (await json(await call(`/api/card-works/${card.zh}/tank`, ids.cy, "POST", tank("A")))).data;
  const b = (await json(await call(`/api/card-works/${card.zh}/tank`, ids.cy, "POST", tank("B")))).data;
  for (const who of [ids.ann, ids.bea]) assert.equal((await json(await call(`/api/card-works/${card.zh}/tank/${a.id}/like`, who, "PUT", { liked: true }))).data.likes, who === ids.ann ? 1 : 2);
  assert.equal((await json(await call(`/api/card-works/${card.zh}/tank/${a.id}/like`, ids.bea, "PUT", { liked: true }))).data.likes, 2, "twice is once");
  const top = (await json(await call(`/api/card-works/${card.zh}/tank?sort=top`, ids.ann))).data.works;
  assert.equal(top[0].id, a.id);
  assert.equal(top[0].liked, true);
  assert.equal((await json(await call(`/api/card-works/${card.zh}/tank/${a.id}/like`, ids.bea, "PUT", { liked: false }))).data.likes, 1);
  const newest = (await json(await call(`/api/card-works/${card.zh}/tank`, ids.ann))).data.works;
  assert.equal(newest[0].id, b.id);
});

test("only the maker changes a work; the maker or the card's team removes it", async () => {
  const w = (await json(await call(`/api/card-works/${card.zh}/tank`, ids.dee, "POST", tank("Dee's")))).data;
  assert.equal((await call(`/api/card-works/${card.zh}/tank/${w.id}`, ids.ann, "PUT", { name: "mine now" })).status, 403);
  assert.equal((await json(await call(`/api/card-works/${card.zh}/tank/${w.id}`, ids.dee, "PUT", { name: "Dee 2", data: { code: "x" } }))).data.name, "Dee 2");
  assert.equal((await call(`/api/card-works/${card.zh}/tank/${w.id}`, ids.ann, "DELETE")).status, 403);
  assert.equal((await json(await call(`/api/card-works/${card.zh}/tank`, ids.editor))).data.canModerate, true);
  assert.equal((await call(`/api/card-works/${card.zh}/tank/${w.id}`, ids.editor, "DELETE")).status, 200, "an editor keeps the gallery clean");
  const own = (await json(await call(`/api/card-works/${card.zh}/tank`, ids.dee, "POST", tank("again")))).data;
  assert.equal((await call(`/api/card-works/${card.zh}/tank/${own.id}`, ids.dee, "DELETE")).status, 200);
});

test("reports hide a work from others; blocks hide it both ways", async () => {
  const w = (await json(await call(`/api/card-works/${card.zh}/tank`, ids.eve, "POST", tank("Eve's")))).data;
  const seen = async (who: string) => (await json(await call(`/api/card-works/${card.zh}/tank`, who))).data.works.some((x: { id: string }) => x.id === w.id);
  assert.equal((await call(`/api/card-works/${card.zh}/tank/${w.id}/report`, ids.eve, "POST", {})).status, 400, "not your own");
  const reporters = [ids.ann, ids.bea, ids.cy].slice(0, WORK_HIDE_AT_REPORTS);
  for (const who of reporters) await call(`/api/card-works/${card.zh}/tank/${w.id}/report`, who, "POST", { reason: "spam" });
  await call(`/api/card-works/${card.zh}/tank/${w.id}/report`, ids.ann, "POST", { reason: "again" });
  assert.equal(await seen(ids.dee), false, "hidden from players");
  assert.equal((await call(`/api/card-works/${card.zh}/tank/${w.id}`, ids.dee)).status, 404, "not by its id either");
  assert.equal((await call(`/api/card-works/${card.zh}/tank/${w.id}/like`, ids.dee, "PUT", { liked: true })).status, 404, "nor liked");
  assert.equal((await call(`/api/card-works/${card.zh}/tank/${w.id}`, ids.author)).status, 200, "the team still opens it");
  assert.equal(await seen(ids.eve), true, "its maker still sees it");
  assert.equal(await seen(ids.author), true, "the team sees it to decide");

  const d = (await json(await call(`/api/card-works/${card.zh}/tank`, ids.dee, "POST", tank("Dee's 3")))).data;
  await db.insert(userBlocks).values({ blockerId: ids.ann, blockedId: ids.dee });
  const annSees = (await json(await call(`/api/card-works/${card.zh}/tank`, ids.ann))).data.works.map((x: { id: string }) => x.id);
  assert.equal(annSees.includes(d.id), false);
  assert.equal((await call(`/api/card-works/${card.zh}/tank/${d.id}`, ids.ann)).status, 404);
  assert.equal((await call(`/api/card-works/${card.zh}/tank/${d.id}/like`, ids.ann, "PUT", { liked: true })).status, 404, "a block covers likes");
  assert.equal((await call(`/api/card-works/${card.zh}/tank/${d.id}/report`, ids.ann, "POST", {})).status, 404, "and reports, both ways");
  const a = (await json(await call(`/api/card-works/${card.zh}/tank`, ids.ann, "POST", tank("Ann's")))).data;
  assert.equal((await call(`/api/card-works/${card.zh}/tank/${a.id}/report`, ids.dee, "POST", {})).status, 404, "the one blocked can't report the blocker");
  assert.equal((await call(`/api/card-works/${card.zh}/tank/${d.id}`, ids.dee)).status, 200);
});

test("limits: name, data size, works per person", async () => {
  assert.equal((await call(`/api/card-works/${card.zh}/tank`, ids.bea, "POST", { name: "", data: {} })).status, 400);
  assert.equal((await call(`/api/card-works/${card.zh}/tank`, ids.bea, "POST", { name: "big", data: { code: "x".repeat(70_000) } })).status, 400);
  assert.equal((await call(`/api/card-works/${card.zh}/tank`, ids.bea, "POST", { name: "no data" })).status, 400);
  assert.ok(WORKS_PER_PERSON >= 10);
});
