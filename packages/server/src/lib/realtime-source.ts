// A card's realtime rules file for game-rt, read from the card and bundled
// (lib/realtime-bundle.ts). GET /api/internal/realtime-source.
import { eq, sql } from "drizzle-orm";
import { db, type DrizzleDB } from "../db/index.js";
import { worlds } from "../db/schema.js";
import {
  bundleRealtimeFile, isRealtimeSourceError, realtimeClosure, realtimeVersion,
  type RealtimeSourceError, type RealtimeSourcePayload,
} from "./realtime-bundle.js";

export type { RealtimeSourceError, RealtimeSourcePayload };

// Compiling is the costly part: keep the last few results. A hit needs the
// same sources (the version), so a saved card is never served stale.
const compiled = new Map<string, { version: string; source: string }>();
const MAX_COMPILED = 100;

export async function loadRealtimeSource(worldId: string, file: string, database: DrizzleDB = db): Promise<RealtimeSourcePayload | RealtimeSourceError> {
  const [row] = await database.select({
    files: sql<Record<string, string> | null>`${worlds.schema} #> '{rootComponent,files}'`,
  }).from(worlds).where(eq(worlds.id, worldId)).limit(1);
  const files = row?.files && typeof row.files === "object" ? row.files : {};
  const name = file.trim().replace(/^\.?\//, "");
  const closure = realtimeClosure(files, name);
  if (isRealtimeSourceError(closure)) return closure;
  const version = realtimeVersion(name, closure);
  const key = `${worldId}\n${name}`;
  const hit = compiled.get(key);
  if (hit && hit.version === version) return { worldId, file: name, version, source: hit.source };
  const built = bundleRealtimeFile(closure, name);
  if ("error" in built) return built;
  if (compiled.size >= MAX_COMPILED) compiled.delete(compiled.keys().next().value!);
  compiled.set(key, { version: built.version, source: built.source });
  return { worldId, file: name, version: built.version, source: built.source };
}
