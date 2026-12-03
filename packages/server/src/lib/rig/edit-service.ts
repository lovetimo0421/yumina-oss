/**
 * Open-source edition stub. The hosted file reads a live character's part map
 * for edits in words. Live characters are unavailable here (see rig/jobs.ts),
 * so there is no character to map.
 */
import type { generationJobs } from "../../db/schema.js";
import type { RigPartMap } from "./edit.js";
import { RigSubmissionError } from "./jobs.js";

type Job = typeof generationJobs.$inferSelect;

/** A closer look's box (x0, y0, x1, y1 in the map's 0-1 frame), checked; undefined for the whole of her. */
export function rigFocus(raw: unknown): [number, number, number, number] | undefined | null {
  if (raw == null || raw === "") return undefined;
  const v = typeof raw === "string" ? raw.split(",").map(Number)
    : Array.isArray(raw) ? raw.map(Number)
    : typeof raw === "object" ? ["x0", "y0", "x1", "y1"].map((k) => Number((raw as Record<string, unknown>)[k])) : [];
  if (v.length !== 4 || v.some((n) => !Number.isFinite(n))) return null;
  const [x0, y0, x1, y1] = v.map((n) => Math.min(1, Math.max(0, n))) as [number, number, number, number];
  return x1 - x0 >= 0.03 && y1 - y0 >= 0.03 ? [x0, y0, x1, y1] : null;
}

export async function rigPartMapFor(_userId: string, _id: string, _focus?: [number, number, number, number]): Promise<{ version: Job; map: RigPartMap }> {
  throw new RigSubmissionError(503, "Live characters are not available in this edition", "PROVIDER_UNAVAILABLE");
}

export function rigPartMapView(version: Job, map: RigPartMap) {
  return {
    character: `@rig:${version.id}`, versionId: version.id,
    parts: map.parts.map((x) => ({ n: x.label, name: x.name, kind: x.kind, box: x.box, moves: x.moves })),
    note: "",
  };
}
