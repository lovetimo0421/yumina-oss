import { eq } from "drizzle-orm";
import { migrateWorldDefinition, type WorldDefinition } from "@yumina/engine";
import { db } from "../db/index.js";
import { worlds } from "../db/schema.js";
import { getPendingEdit } from "./pending-edit.js";
import { viewerCanEditSql, viewerSeesWorkingCopy } from "./working-copy.js";
import { worldPlayAccessSql } from "./world-testers.js";

/**
 * Parsed (migrated) world definitions, one process-wide cache for every route
 * that turns `worlds.schema` into a WorldDefinition: the message route
 * (routes/messages.ts), the session write paths (loadSessionWorldDef below) and
 * the card's side AI calls (routes/completions.ts). They used to keep three
 * caches of their own (200 + 200 + 100), so a world being played was parsed and
 * held up to three times, and each evicted its oldest INSERTED entry, so the
 * hottest worlds were the ones thrown out and re-parsed.
 *
 * Keyed by world id, checked against the world's `updatedAt` version stamp,
 * which every caller re-reads cheaply on each call: the cache can never serve a
 * stale schema and needs no invalidation. DO NOT add a TTL fallback (see the
 * 2026-05-19 note in routes/messages.ts): the stamp is the authority.
 *
 * Entries are shared across requests and routes: treat a returned definition as
 * read-only (copy, never mutate).
 *
 * The held working copy of a published world (what its creator and editors see
 * while an edit waits for review) lives in its OWN cache below, keyed by the
 * pending row's `updatedAt`, and is only read after the caller has decided the
 * viewer sees the working copy. It must never enter the live cache that serves
 * every other player.
 */
export class VersionedLru<V> {
  private readonly map = new Map<string, { value: V; stamp: number }>();
  constructor(readonly max: number) {}

  /** The value stored for this exact version, refreshing its recency; null on any mismatch. */
  get(key: string, stamp: Date | null | undefined): V | null {
    if (!stamp) return null;
    const entry = this.map.get(key);
    if (!entry || entry.stamp !== stamp.getTime()) return null;
    // True LRU: a hit moves the entry to the young end.
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  /** Null stamps are never cached (forces a re-parse, the safe choice). */
  set(key: string, stamp: Date | null | undefined, value: V): void {
    if (!stamp) return;
    this.map.delete(key);
    while (this.map.size >= this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
    this.map.set(key, { value, stamp: stamp.getTime() });
  }

  delete(key: string): void {
    this.map.delete(key);
  }

  get size(): number {
    return this.map.size;
  }

  /** Oldest first (tests). */
  keys(): string[] {
    return [...this.map.keys()];
  }

  clear(): void {
    this.map.clear();
  }
}

/** Live (approved) definitions. Below the 500 the three old caches could hold
 * together; one copy per world, and a hit keeps a hot world in. */
export const LIVE_WORLD_DEF_CACHE_MAX = 300;
/** Held working copies: the size the message route's own cache had. */
export const PENDING_WORLD_DEF_CACHE_MAX = 200;

export const liveWorldDefCache = new VersionedLru<WorldDefinition>(LIVE_WORLD_DEF_CACHE_MAX);
export const pendingWorldDefCache = new VersionedLru<WorldDefinition>(PENDING_WORLD_DEF_CACHE_MAX);

/**
 * Migrate a live schema and cache it under the stamp read WITH that schema (not
 * an earlier metadata probe), so the label always names the content it holds.
 */
export function cacheLiveWorldDef(worldId: string, row: { schema: unknown; updatedAt: Date | null }): WorldDefinition {
  const worldDef = migrateWorldDefinition(row.schema as WorldDefinition);
  liveWorldDefCache.set(worldId, row.updatedAt, worldDef);
  return worldDef;
}

/** Same for a held working copy (pending row's own stamp). */
export function cachePendingWorldDef(worldId: string, row: { schema: unknown; updatedAt: Date | null }): WorldDefinition {
  const worldDef = migrateWorldDefinition(row.schema as WorldDefinition);
  pendingWorldDefCache.set(worldId, row.updatedAt, worldDef);
  return worldDef;
}

/**
 * The world definition a viewer's session should be normalised against. A
 * creator (or editor collaborator) playing a published world they work on gets
 * the held working copy (never cached here — it is theirs alone and rare);
 * everyone else gets the live schema from the version-stamped cache. Null when
 * the world is gone. The editor check rides in the meta query (no extra trip).
 */
export async function loadSessionWorldDef(worldId: string, viewerId: string): Promise<WorldDefinition | null> {
  const [meta] = await db
    .select({ id: worlds.id, status: worlds.status, creatorId: worlds.creatorId, updatedAt: worlds.updatedAt, viewerCanReadFollowers: worldPlayAccessSql(viewerId), viewerCanEdit: viewerCanEditSql(viewerId) })
    .from(worlds)
    .where(eq(worlds.id, worldId))
    .limit(1);
  // Editor collaborators are the card's team: they pass the audience/tester gate.
  if (!meta || (!meta.viewerCanReadFollowers && meta.viewerCanEdit !== true)) return null;

  if (viewerSeesWorkingCopy(meta.status, meta.creatorId, viewerId, meta.viewerCanEdit === true)) {
    const pending = await getPendingEdit(meta.id);
    if (pending?.schema) return migrateWorldDefinition(pending.schema as unknown as WorldDefinition);
  }

  const cached = liveWorldDefCache.get(meta.id, meta.updatedAt);
  if (cached) return cached;

  const [row] = await db.select({ schema: worlds.schema, updatedAt: worlds.updatedAt }).from(worlds).where(eq(worlds.id, meta.id)).limit(1);
  if (!row) return null;
  return cacheLiveWorldDef(meta.id, row);
}
