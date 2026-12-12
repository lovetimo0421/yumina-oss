/**
 * A card's interface as its compiled code alone, when that code is known to be
 * built from the source it replaces. Shared by the player download saving
 * (source.ts) and an author keeping their interface code to themselves
 * (sealed-entries.ts). No database here, so either can use it anywhere.
 */
import { COMPILED_FORMAT_VERSION, hashRootFiles } from "@yumina/shared";

const MAX_REMEMBERED = 2000;

/** world@hash:size → whether the compiled code was built from these files. */
const verified = new Map<string, boolean>();

export interface RootLike {
  entryFile?: unknown;
  files?: unknown;
  compiled?: { code?: unknown; filesHash?: unknown; compilerVersion?: unknown } & Record<string, unknown>;
}

/** Sources the player's browser rewrites before compiling, so a plain
 *  compiled copy is not what it runs: Oncin's cloud gallery gets a hook
 *  inserted (@yumina/shared gallery-adapt.ts). Only a copy compiled after the
 *  same rewrite (`galleryAdapted`, worker.ts) stands in for them. */
export function rewrittenInBrowser(files: Record<string, string>): boolean {
  return Object.values(files).some((source) => source.includes("oncin:gallery:") && source.includes("oswUseGalleryStore"));
}

export type CompiledOnly =
  | { kind: "ok"; root: RootLike; size: number }
  /** Nothing to leave out: no source, or no current compiled copy to stand in. */
  | { kind: "none"; size: number }
  /** A compiled copy exists but was built from other source. */
  | { kind: "stale"; size: number };

/**
 * `rc` with its source left out, if its compiled copy can stand in for it.
 * Hashing the source is the only real cost, done once per card version per
 * instance.
 */
export function compiledOnly(worldId: string, rc: RootLike | null | undefined): CompiledOnly {
  const files = rc?.files;
  const compiled = rc?.compiled;
  if (!rc || !files || typeof files !== "object" || Array.isArray(files)) return { kind: "none", size: 0 };
  const sources = Object.values(files as Record<string, unknown>);
  if (sources.length === 0 || !sources.every((s) => typeof s === "string")) return { kind: "none", size: 0 };
  let size = 0;
  for (const s of sources as string[]) size += s.length;
  if (!compiled || typeof compiled.code !== "string" || typeof compiled.filesHash !== "string") return { kind: "none", size };
  if (compiled.compilerVersion !== COMPILED_FORMAT_VERSION) return { kind: "none", size };

  const entryFile = typeof rc.entryFile === "string" && rc.entryFile ? rc.entryFile : "index.tsx";
  // A gallery-adapted copy has the same hash as the plain one it replaces, and a different verdict.
  const adapted = (compiled as { galleryAdapted?: unknown }).galleryAdapted === true;
  const key = `${worldId}@${compiled.filesHash}:${size}${adapted ? ":g" : ""}`;
  let matches = verified.get(key);
  if (matches === undefined) {
    matches = hashRootFiles(entryFile, files as Record<string, string>) === compiled.filesHash
      && (adapted || !rewrittenInBrowser(files as Record<string, string>));
    if (verified.size >= MAX_REMEMBERED) verified.clear();
    verified.set(key, matches);
  }
  if (!matches) return { kind: "stale", size };
  return { kind: "ok", size, root: { ...rc, files: {}, compiled: { ...compiled, sourceOmitted: true } } };
}
