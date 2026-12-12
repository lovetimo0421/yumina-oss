// A card's realtime rules file, as game-rt runs it (GET /api/internal/realtime-source):
// the file the room's host named, with what it imports, compiled by the same
// compiler the card's interface goes through and stitched into one CommonJS
// script. The card's interface imports the very same file to run it ahead of
// the server in each browser, so both sides run the same code.
import { createHash } from "node:crypto";
import { assembleBundle, parseImports, resolveFile } from "@yumina/shared/card-code";

export interface RealtimeSourcePayload {
  worldId: string;
  file: string;
  /** Changes when the file or anything it imports changes. */
  version: string;
  source: string;
}
export interface RealtimeSourceError {
  error: "no-such-file" | "compile-failed" | "too-large";
  message?: string;
}

/** game-rt's jail takes 256 KB (rules/sandbox.ts); the wrapper needs a little of it. */
const MAX_SOURCE_BYTES = 250 * 1024;
const MAX_FILES = 60;
const ENTRY = "__realtime_entry__.ts";

/** `file` and every file it imports (relative imports only), or what is missing. */
export function realtimeClosure(files: Record<string, string>, file: string): Record<string, string> | RealtimeSourceError {
  const name = file.trim().replace(/^\.?\//, "");
  if (!name || typeof files[name] !== "string" || !/\.(tsx?|jsx?|mjs)$/.test(name)) return { error: "no-such-file", message: `no file named ${name || "(empty)"} in this card` };
  const out: Record<string, string> = {};
  const todo = [name];
  while (todo.length) {
    const current = todo.pop()!;
    if (current in out) continue;
    out[current] = files[current]!;
    if (Object.keys(out).length > MAX_FILES) return { error: "too-large", message: `the realtime file pulls in more than ${MAX_FILES} files` };
    for (const imp of parseImports(files[current]!)) {
      const dep = resolveFile(imp.specifier, current, files);
      if (!dep) return { error: "compile-failed", message: `${current} imports ${imp.specifier}, which is not in this card` };
      todo.push(dep);
    }
  }
  return out;
}

export function realtimeVersion(file: string, closure: Record<string, string>): string {
  const hash = createHash("sha256").update(file);
  for (const name of Object.keys(closure).sort()) hash.update("\0").update(name).update("\0").update(closure[name]!);
  return hash.digest("hex").slice(0, 20);
}

/** One script whose `module.exports` is the file's exports. */
export function bundleRealtimeFile(files: Record<string, string>, file: string): { file: string; version: string; source: string } | RealtimeSourceError {
  const closure = realtimeClosure(files, file);
  if (isRealtimeSourceError(closure)) return closure;
  const name = file.trim().replace(/^\.?\//, "");
  const sources = closure;
  // The entry imports the whole file, so its exports come back as one object.
  const built = assembleBundle({ files: { ...sources, [ENTRY]: `import * as __game from "./${name}";\nexport default __game;\n` }, entryFile: ENTRY });
  if (!built.code) return { error: "compile-failed", message: (built.error ?? "the file did not compile").slice(0, 400) };
  // `exports` and `module` are hidden from the bundle: it must hand the file's
  // own exports back, not write into the jail's.
  const source = `module.exports = (function (exports, module) {\n${built.code}\n})();\n`;
  if (Buffer.byteLength(source) > MAX_SOURCE_BYTES) return { error: "too-large", message: `the realtime file and what it imports come to ${Math.round(Buffer.byteLength(source) / 1024)} KB (the most is ${MAX_SOURCE_BYTES / 1024})` };
  return { file: name, version: realtimeVersion(name, sources), source };
}

export function isRealtimeSourceError(v: Record<string, string> | RealtimeSourceError): v is RealtimeSourceError {
  const e = (v as RealtimeSourceError).error;
  return (e === "no-such-file" || e === "compile-failed" || e === "too-large") && Object.keys(v).every((k) => k === "error" || k === "message");
}
