/**
 * Keeps every published world's content vector in ONE vector space.
 *
 * worlds.embedding feeds the user content centroid, the similar-played recall,
 * the session terms and the newcomer slate. All of them compare one world's
 * vector with another's, which only means something when the same model made
 * both. This job finds published worlds whose vector is missing or stamped
 * with anything other than EMBEDDING_SPACE and re-embeds them, a bounded
 * number per minute, until none are left. A model change, a failed
 * publish-time embed and rows from before the stamp existed all heal the same
 * way, with no manual backfill to remember.
 *
 * Stale vectors are replaced in place, not cleared first: if the provider is
 * down, pairs inside the old set keep working, and discovery-health reports
 * the mixed state.
 */

import { sql } from "drizzle-orm";
import type { Database } from "../db/index.js";
import { env } from "./env.js";
import { buildWorldEmbeddingInput, embedTexts, EMBEDDING_DIMENSIONS, EMBEDDING_SPACE } from "./embeddings.js";
import { runExclusive } from "./leader.js";

const BATCH = 32;
/** Worlds per run. At one run a minute the whole catalog (about 3,500) heals in under half an hour. */
const MAX_PER_RUN = 160;
/** A world that fails this many times in this process is left for the next deploy and reported by health. */
const MAX_FAILURES = 3;
const failures = new Map<string, number>();

type Row = { id: string; name: string; description: string | null; tags: string[] | null; announcement: string | null; schema: unknown };
type Embed = (inputs: string[]) => Promise<number[][]>;
const rowsOf = <T>(result: unknown) => ((result as { rows?: T[] }).rows ?? []);

export interface WorldEmbeddingHealth {
  space: string;
  /** Published worlds whose vector is in the current space. */
  current: number;
  /** Published worlds with a vector from another model, or from before vectors were stamped. */
  stale: number;
  /** Published worlds with no vector. */
  missing: number;
}

export async function worldEmbeddingHealth(db: Database): Promise<WorldEmbeddingHealth> {
  const [row] = rowsOf<{ current: number; stale: number; missing: number }>(await db.execute(sql`
    SELECT count(*) FILTER (WHERE embedding IS NOT NULL AND embedding_model = ${EMBEDDING_SPACE})::int AS current,
           count(*) FILTER (WHERE embedding IS NOT NULL AND embedding_model IS DISTINCT FROM ${EMBEDDING_SPACE})::int AS stale,
           count(*) FILTER (WHERE embedding IS NULL)::int AS missing
    FROM worlds WHERE is_published = true AND status = 'published'
  `));
  return { space: EMBEDDING_SPACE, current: Number(row?.current ?? 0), stale: Number(row?.stale ?? 0), missing: Number(row?.missing ?? 0) };
}

function validVector(vec: number[] | undefined): vec is number[] {
  return Array.isArray(vec) && vec.length === EMBEDDING_DIMENSIONS && vec.every(Number.isFinite);
}

/** Writes only if the row is still the published content that was embedded (same rule as embedAndStoreWorld). */
async function store(db: Database, row: Row, vec: number[]): Promise<boolean> {
  const result = await db.execute(sql`
    UPDATE worlds
    SET embedding = ${`[${vec.join(",")}]`}::vector, embedding_model = ${EMBEDDING_SPACE}, embedding_updated_at = now()
    WHERE id = ${row.id}
      AND is_published = true AND status = 'published'
      AND schema IS NOT DISTINCT FROM ${JSON.stringify(row.schema ?? null)}::jsonb
      AND name IS NOT DISTINCT FROM ${row.name}
      AND description IS NOT DISTINCT FROM ${row.description ?? null}
      AND tags IS NOT DISTINCT FROM ${JSON.stringify(row.tags ?? null)}::jsonb
      AND announcement IS NOT DISTINCT FROM ${row.announcement ?? null}
    RETURNING id
  `);
  return rowsOf(result).length > 0;
}

export interface RepairResult { repaired: number; failed: number; superseded: number }

/** One bounded pass. Safe to run on any schedule and from any number of callers. */
export async function repairWorldEmbeddings(
  db: Database,
  options: { maxWorlds?: number; embed?: Embed } = {},
): Promise<RepairResult> {
  const embed = options.embed ?? embedTexts;
  const maxWorlds = options.maxWorlds ?? MAX_PER_RUN;
  const out: RepairResult = { repaired: 0, failed: 0, superseded: 0 };
  const tried = new Set<string>();
  while (tried.size < maxWorlds) {
    const skip = [...new Set([...tried, ...[...failures].filter(([, n]) => n >= MAX_FAILURES).map(([id]) => id)])];
    const rows = rowsOf<Row>(await db.execute(sql`
      SELECT id, name, description, tags, announcement, schema
      FROM worlds
      WHERE is_published = true AND status = 'published'
        AND (embedding IS NULL OR embedding_model IS DISTINCT FROM ${EMBEDDING_SPACE})
        ${skip.length ? sql`AND id NOT IN (${sql.join(skip.map((id) => sql`${id}`), sql`,`)})` : sql``}
      ORDER BY embedding_updated_at ASC NULLS FIRST, id
      LIMIT ${Math.min(BATCH, maxWorlds - tried.size)}
    `));
    if (!rows.length) break;
    for (const row of rows) tried.add(row.id);
    const texts = rows.map((row) => buildWorldEmbeddingInput(row).text);
    let vectors: Array<number[] | undefined>;
    try {
      vectors = await embed(texts);
    } catch {
      // One bad input must not block the other worlds in its batch.
      vectors = [];
      for (const text of texts) vectors.push(await embed([text]).then((v) => v[0], () => undefined));
    }
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      const vec = vectors[i];
      if (!validVector(vec)) {
        failures.set(row.id, (failures.get(row.id) ?? 0) + 1);
        out.failed++;
        continue;
      }
      // Changed while embedding: the publish path embeds the new content itself, or the next pass picks it up.
      if (await store(db, row, vec)) { out.repaired++; failures.delete(row.id); } else out.superseded++;
    }
  }
  return out;
}

export function __resetWorldEmbeddingRepairForTests(): void {
  failures.clear();
}

let timer: NodeJS.Timeout | undefined;
export function startWorldEmbeddingRepairInterval(): void {
  if (timer || !env.OPENAI_API_KEY) return;
  const run = () => void runExclusive("world-embedding-repair", 50, async () => {
    const { db } = await import("../db/index.js");
    const result = await repairWorldEmbeddings(db);
    if (result.repaired || result.failed) {
      console.log(`[embeddings] repair space=${EMBEDDING_SPACE} repaired=${result.repaired} failed=${result.failed} superseded=${result.superseded}`);
    }
  }).catch(() => console.warn("[embeddings] repair run failed"));
  setTimeout(run, 90_000).unref();
  timer = setInterval(run, 60_000);
  timer.unref();
}
