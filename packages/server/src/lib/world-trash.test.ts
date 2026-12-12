import "../test/database-fixture.js";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { eq, sql, type SQL } from "drizzle-orm";
import { db } from "../db/index.js";
import { messages, playSessions, user, userLibrary, worldReviewSubmissions, worlds } from "../db/schema.js";
import { listDeletedWorlds, purgeDeletedWorlds, restoreWorld, trashWorld } from "./world-trash.js";

after(async () => { const client = (db as unknown as { $client: { closed?: boolean; close(): Promise<void> } }).$client; if (!client.closed) await client.close(); });

const run = (statement: SQL) => db.execute(statement) as unknown as Promise<{ rows: Record<string, unknown>[] }>;
const inTx = <T>(work: (execute: typeof run) => Promise<T>) =>
  db.transaction((tx) => work((s) => tx.execute(s) as unknown as Promise<{ rows: Record<string, unknown>[] }>));
const row = async (id: string) => (await db.select().from(worlds).where(eq(worlds.id, id)))[0];
const expire = (id: string) => db.execute(sql`UPDATE worlds SET deleted_at = deleted_at - interval '49 hours' WHERE id = ${id}`);

async function person(name: string) {
  const id = `u-${crypto.randomUUID()}`;
  await db.insert(user).values({ id, name, email: `${id}@test.local`, emailVerified: true });
  return id;
}
async function card(creatorId: string, values: Partial<typeof worlds.$inferInsert> = {}) {
  const [w] = await db.insert(worlds).values({ creatorId, name: "Reroll", schema: { name: "Reroll", entries: [] }, status: "draft", ...values }).returning();
  return w!.id;
}

test("a deleted card keeps every save and comes back as it was, with them", async () => {
  const author = await person("Author");
  const player = await person("Player");
  const id = await card(author, { status: "published", isPublished: true });
  const [mine] = await db.insert(playSessions).values({ userId: author, worldId: id, state: { hp: 3 }, name: "main" }).returning();
  const [theirs] = await db.insert(playSessions).values({ userId: player, worldId: id, state: {}, name: "run" }).returning();
  await db.insert(messages).values([{ sessionId: mine!.id, role: "user", content: "hello" }, { sessionId: mine!.id, role: "assistant", content: "hi" }]);
  await db.insert(userLibrary).values({ userId: player, worldId: id, shelf: null });

  assert.equal(await inTx((x) => trashWorld(x, player, id)), null, "only its creator deletes it");
  const trashed = await inTx((x) => trashWorld(x, author, id));
  assert.equal(trashed!.name, "Reroll");
  const hidden = await row(id);
  assert.ok(hidden!.deletedAt, "marked");
  assert.equal(hidden!.status, "unpublished", "nothing public lists it");
  assert.equal(hidden!.isPublished, false);
  assert.equal(await inTx((x) => trashWorld(x, author, id)), null, "deleting twice changes nothing");

  const [listed] = await listDeletedWorlds(run, author);
  assert.equal(listed!.id, id);
  assert.equal(listed!.saves, 1, "the creator's own saves, not the players'");
  assert.equal(listed!.messages, 2);
  assert.deepEqual(await listDeletedWorlds(run, player), [], "nobody else is offered it");

  assert.equal(await inTx((x) => restoreWorld(x, player, id)), null);
  const back = await inTx((x) => restoreWorld(x, author, id));
  assert.equal(back!.id, id);
  const restored = await row(id);
  assert.equal(restored!.deletedAt, null);
  assert.equal(restored!.deletedState, null);
  assert.equal(restored!.status, "published");
  assert.equal(restored!.isPublished, true);
  const saves = await db.select({ id: playSessions.id }).from(playSessions).where(eq(playSessions.worldId, id));
  assert.deepEqual(saves.map((s) => s.id).sort(), [mine!.id, theirs!.id].sort(), "the creator's saves and the players'");
  assert.equal((await db.select().from(userLibrary).where(eq(userLibrary.worldId, id))).length, 1, "players' library entries too");
  assert.deepEqual(await listDeletedWorlds(run, author), []);
});

test("a card waiting for review leaves the queue and comes back as a draft", async () => {
  const author = await person("Author");
  const id = await card(author, { status: "pending_review", reviewStatus: "pending", submittedForReviewAt: new Date() });
  const [submission] = await db.insert(worldReviewSubmissions).values({ worldId: id, groupKey: id, submittedBy: author }).returning();
  await inTx((x) => trashWorld(x, author, id));
  const [after] = await db.select().from(worldReviewSubmissions).where(eq(worldReviewSubmissions.id, submission!.id));
  assert.equal(after!.decision, "withdrawn");
  await inTx((x) => restoreWorld(x, author, id));
  const restored = await row(id);
  assert.equal(restored!.status, "draft");
  assert.equal(restored!.reviewStatus, null);
  assert.equal(restored!.submittedForReviewAt, null);
});

test("an admin's action on a hidden card stands when it is restored", async () => {
  const author = await person("Author");
  const id = await card(author, { status: "published", isPublished: true });
  await inTx((x) => trashWorld(x, author, id));
  await db.update(worlds).set({ status: "rejected" }).where(eq(worlds.id, id));
  await inTx((x) => restoreWorld(x, author, id));
  const restored = await row(id);
  assert.equal(restored!.status, "rejected");
  assert.equal(restored!.isPublished, false);
});

test("after 48 hours it cannot be restored and is deleted for good with its saves", async () => {
  const author = await person("Author");
  const id = await card(author);
  const keep = await card(author, { name: "Kept" });
  const [save] = await db.insert(playSessions).values({ userId: author, worldId: id, state: {}, name: "main" }).returning();
  await inTx((x) => trashWorld(x, author, id));
  await inTx((x) => trashWorld(x, author, keep));
  assert.equal(await purgeDeletedWorlds(run, 50), 0, "nothing is purged inside the window");
  await expire(id);
  assert.deepEqual((await listDeletedWorlds(run, author)).map((w) => w.id), [keep]);
  assert.equal(await inTx((x) => restoreWorld(x, author, id)), null);
  assert.ok(await purgeDeletedWorlds(run, 50) >= 1);
  assert.equal(await row(id), undefined);
  assert.equal((await db.select().from(playSessions).where(eq(playSessions.id, save!.id))).length, 0);
  assert.ok((await row(keep))!.deletedAt, "a card still inside its window is left alone");
});

test("language versions: the next one becomes primary, and each deleted one returns to the group", async () => {
  const author = await person("Author");
  const group = crypto.randomUUID();
  const zh = await card(author, { language: "zh", languageGroupId: group, isPrimaryVariant: true, createdAt: new Date(Date.UTC(2026, 0, 1)) });
  const zh2 = await card(author, { language: "zh", languageGroupId: group, isPrimaryVariant: false, createdAt: new Date(Date.UTC(2026, 0, 2)) });
  const en = await card(author, { language: "en", languageGroupId: group, isPrimaryVariant: true, createdAt: new Date(Date.UTC(2026, 0, 3)) });

  await inTx((x) => trashWorld(x, author, zh));
  assert.equal((await row(zh))!.languageGroupId, null, "out of the group, so no language list shows it");
  assert.equal((await row(zh2))!.isPrimaryVariant, true, "the other Chinese version takes its place");

  await inTx((x) => trashWorld(x, author, zh2));
  assert.equal((await row(en))!.languageGroupId, group, "the last one keeps the group while the others can come back");
  await inTx((x) => trashWorld(x, author, en));

  // Restored in any order, they find each other again.
  await inTx((x) => restoreWorld(x, author, zh2));
  await inTx((x) => restoreWorld(x, author, en));
  await inTx((x) => restoreWorld(x, author, zh));
  for (const id of [zh, zh2, en]) assert.equal((await row(id))!.languageGroupId, group);
  assert.equal((await row(zh2))!.isPrimaryVariant, true);
  assert.equal((await row(zh))!.isPrimaryVariant, false, "the Chinese primary is taken: it returns as a secondary");
  assert.equal((await row(en))!.isPrimaryVariant, true);
});

test("a group left with one card stops being a group once the deleted ones are gone for good", async () => {
  const author = await person("Author");
  const group = crypto.randomUUID();
  const zh = await card(author, { language: "zh", languageGroupId: group });
  const en = await card(author, { language: "en", languageGroupId: group });
  await inTx((x) => trashWorld(x, author, en));
  assert.equal((await row(zh))!.languageGroupId, group);
  await expire(en);
  await purgeDeletedWorlds(run, 50);
  assert.equal(await row(en), undefined);
  assert.equal((await row(zh))!.languageGroupId, null);
  assert.equal((await row(zh))!.isPrimaryVariant, true);
});

test("restored alone, with nothing left of its group, a card stands by itself", async () => {
  const author = await person("Author");
  const group = crypto.randomUUID();
  const zh = await card(author, { language: "zh", languageGroupId: group });
  const en = await card(author, { language: "en", languageGroupId: group });
  await inTx((x) => trashWorld(x, author, en));
  await db.delete(worlds).where(eq(worlds.id, zh));
  await inTx((x) => restoreWorld(x, author, en));
  assert.equal((await row(en))!.languageGroupId, null);
  assert.equal((await row(en))!.isPrimaryVariant, true);
});
