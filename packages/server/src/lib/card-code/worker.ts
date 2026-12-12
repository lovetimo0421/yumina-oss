/**
 * Compiles one card's code off the main thread (see stamp.ts). The biggest
 * cards take up to a second in Sucrase; on the request thread that second
 * would stall every other request on the instance.
 */
import { parentPort } from "node:worker_threads";
import { adaptGalleryFiles, compileRootComponent, hashRootFiles, type CompiledRoot } from "@yumina/shared/card-code";
import { minifyCardCode } from "./minify.js";

/** The server's own test for an embedded file (asset-validation.ts), without
 *  the /g flag that makes .test() stateful. A card carrying one is left to the
 *  live compile, as the editor does: a stamp would double that bloat. */
const EMBEDDED_FILE = /data:(?:image|audio|video|font)\/[^;,]+;base64,[A-Za-z0-9+/=]{200,}/;

export interface CompileJob {
  id: number;
  entryFile: string;
  files: Record<string, string>;
  /** An interface its author keeps (stamp.ts compileKeptNow): compiled even
   *  when it carries an embedded file, then minified (minify.ts), all here
   *  under the job's timeout rather than on the request thread. */
  kept?: boolean;
}

export interface CompileOutcome {
  id: number;
  /** null: did not compile, or was skipped. */
  compiled: CompiledRoot | null;
  /** The files exactly as compiled, for the write's "still the same code" guard. */
  filesJson: string;
  skipped?: "embedded-file";
  /** kept: it compiled but would not minify. */
  minifyError?: string;
  ms: number;
}

parentPort?.on("message", async (job: CompileJob) => {
  const started = performance.now();
  const filesJson = JSON.stringify(job.files);
  let compiled: CompiledRoot | null = null;
  let skipped: CompileOutcome["skipped"];
  let minifyError: string | undefined;
  if (!job.kept && EMBEDDED_FILE.test(filesJson)) {
    skipped = "embedded-file";
  } else {
    // A copy that stands in for the source runs what the browser would have
    // compiled: the gallery adaptation first (gallery-adapt.ts), the stored
    // source's hash kept so the copy is matched to it.
    const source = job.kept ? adaptGalleryFiles(job.files) : job.files;
    try {
      compiled = compileRootComponent(job.entryFile, source);
      if (compiled && source !== job.files) compiled = { ...compiled, filesHash: hashRootFiles(job.entryFile, job.files), galleryAdapted: true };
    } catch {
      compiled = null;
    }
    if (compiled && job.kept) {
      try {
        compiled = { ...compiled, code: await minifyCardCode(compiled.code), minified: true };
      } catch (err) {
        compiled = null;
        minifyError = err instanceof Error ? err.message : String(err);
      }
    }
  }
  const outcome: CompileOutcome = { id: job.id, compiled, filesJson, skipped, minifyError, ms: Math.round(performance.now() - started) };
  parentPort!.postMessage(outcome);
});
