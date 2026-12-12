// Every published world's vector must be in one vector space. Regression for
// the ten weeks (2026-09-25 to 2026-12-06) in which about 1,900 worlds kept
// old-model vectors after a model switch because nothing recorded which model
// made a vector and the manual backfill never ran.

import "../test/database-fixture.js";
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { eq, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { user, worlds } from "../db/schema.js";
import { EMBEDDING_DIMENSIONS, EMBEDDING_SPACE } from "./embeddings.js";
import { __resetWorldEmbeddingRepairForTests, repairWorldEmbeddings, worldEmbeddingHealth } from "./world-embedding-repair.js";

const vec = (value: number) => Array(EMBEDDING_DIMENSIONS).fill(value);
const literal = (value: number) => `[${vec(value).join(",")}]`;

async function world(name: string, options: { published?: boolean; embedding?: number; model?: string | null } = {}) {
  const creatorId = `emb-${crypto.randomUUID()}`;
  await db.insert(user).values({ id: creatorId, name: "Maker", email: `${creatorId}@test.local`, emailVerified: true });
  const published = options.published ?? true;
  const [row] = await db.insert(worlds).values({
    creatorId, name, schema: { entries: [] }, isPublished: published, status: published ? "published" : "draft",
  }).returning();
  if (options.embedding !== undefined) {
    await db.execute(sql`UPDATE worlds SET embedding = ${literal(options.embedding)}::vector, embedding_model = ${options.model ?? null},
      embedding_updated_at = now() WHERE id = ${row!.id}`);
  }
  return row!.id;
}

async function stamp(id: string) {
  const [row] = await db.select({ model: worlds.embeddingModel, has: sql<boolean>`${worlds.embedding} IS NOT NULL`,
    first: sql<number>`(${worlds.embedding}::text::json->>0)::float` }).from(worlds).where(eq(worlds.id, id));
  return row!;
}

describe("world embedding repair", () => {
  beforeEach(async () => {
    __resetWorldEmbeddingRepairForTests();
    await db.execute(sql`UPDATE worlds SET is_published = false, status = 'draft'`);
  });

  it("re-embeds vectors that are missing, unstamped or from another model, and leaves current ones alone", async () => {
    const missing = await world("Missing");
    const unstamped = await world("Before the stamp", { embedding: 0.1, model: null });
    const oldModel = await world("Old model", { embedding: 0.1, model: "text-embedding-3-small@1536" });
    const current = await world("Current", { embedding: 0.7, model: EMBEDDING_SPACE });
    const draft = await world("Draft", { published: false });

    assert.deepEqual(await worldEmbeddingHealth(db), { space: EMBEDDING_SPACE, current: 1, stale: 2, missing: 1 });

    const asked: string[][] = [];
    const result = await repairWorldEmbeddings(db, { embed: async (texts) => { asked.push(texts); return texts.map(() => vec(0.5)); } });

    assert.deepEqual(result, { repaired: 3, failed: 0, superseded: 0 });
    assert.equal(asked.flat().length, 3);
    for (const id of [missing, unstamped, oldModel]) assert.deepEqual(await stamp(id), { model: EMBEDDING_SPACE, has: true, first: 0.5 });
    assert.deepEqual(await stamp(current), { model: EMBEDDING_SPACE, has: true, first: 0.7 });
    assert.equal((await stamp(draft)).has, false);
    assert.deepEqual(await worldEmbeddingHealth(db), { space: EMBEDDING_SPACE, current: 4, stale: 0, missing: 0 });

    // Nothing left: a second pass asks the provider for nothing.
    asked.length = 0;
    assert.deepEqual(await repairWorldEmbeddings(db, { embed: async (texts) => { asked.push(texts); return texts.map(() => vec(0.5)); } }),
      { repaired: 0, failed: 0, superseded: 0 });
    assert.equal(asked.length, 0);
  });

  it("stops at its per-run bound and carries on next run", async () => {
    for (let i = 0; i < 5; i++) await world(`World ${i}`);
    const embed = async (texts: string[]) => texts.map(() => vec(0.5));
    assert.equal((await repairWorldEmbeddings(db, { maxWorlds: 2, embed })).repaired, 2);
    assert.equal((await worldEmbeddingHealth(db)).missing, 3);
    assert.equal((await repairWorldEmbeddings(db, { embed })).repaired, 3);
  });

  it("one world the provider rejects does not block the rest, and is not retried forever", async () => {
    const bad = await world("Rejected by the provider");
    const good = await world("Fine");
    let calls = 0;
    const embed = async (texts: string[]) => {
      calls++;
      if (texts.some((text) => text.includes("Rejected by the provider"))) throw new Error("provider said no");
      return texts.map(() => vec(0.5));
    };
    const first = await repairWorldEmbeddings(db, { embed });
    assert.deepEqual(first, { repaired: 1, failed: 1, superseded: 0 });
    assert.equal((await stamp(good)).model, EMBEDDING_SPACE);
    assert.equal((await stamp(bad)).has, false);
    await repairWorldEmbeddings(db, { embed });
    await repairWorldEmbeddings(db, { embed });
    calls = 0;
    await repairWorldEmbeddings(db, { embed });
    assert.equal(calls, 0, "after three failures the world is left alone for this process");
    assert.equal((await worldEmbeddingHealth(db)).missing, 1, "and health still reports it");
  });

  it("does not store a vector for content that changed while it was being embedded", async () => {
    const id = await world("Before edit");
    const result = await repairWorldEmbeddings(db, { embed: async (texts) => {
      await db.update(worlds).set({ name: "After edit" }).where(eq(worlds.id, id));
      return texts.map(() => vec(0.5));
    } });
    assert.deepEqual(result, { repaired: 0, failed: 0, superseded: 1 });
    assert.equal((await stamp(id)).has, false);
  });

  it("rejects a vector of the wrong size", async () => {
    const id = await world("Wrong size");
    assert.deepEqual(await repairWorldEmbeddings(db, { embed: async (texts) => texts.map(() => [0.1, 0.2]) }), { repaired: 0, failed: 1, superseded: 0 });
    assert.equal((await stamp(id)).has, false);
  });
});
