/**
 * A card's interface reaches players as its compiled code alone, once the
 * server has checked that code was built from the source it would have sent.
 *
 * Opening a card used to ship the interface twice: the creator's source and
 * the compiled copy the player actually runs. The browser kept the source only
 * to hash it and confirm the compiled copy was current. For the heaviest cards
 * that source was half of everything downloaded (FreeCiv: 6.46 MB gzipped per
 * open). The server now does that check, once per card version per instance,
 * and sends `files: {}` with `compiled.sourceOmitted` set.
 *
 * Only for browsers that say they understand it (the x-card-code header names
 * the compiled format they run), only for viewers who are not the card's
 * creator (the creator's errors are explained from the source), and only when
 * the source is big enough to matter: a small root, like the default chat,
 * keeps its source so the checks that read it still work. A stamp that no
 * longer matches its source is sent with the source as before, and restamped.
 */
import { COMPILED_FORMAT_VERSION } from "@yumina/shared";
import { compiledOnly, rewrittenInBrowser, type RootLike } from "./compiled-only.js";
import { compileKeptNow, stampCompiledLater } from "./stamp.js";
import { MIN_KEPT_UI_CHARS, minifiedStandInReady } from "../sealed-entries.js";

export const CARD_CODE_HEADER = "x-card-code";
/** Below this much source the saving is noise, and small roots (the default
 *  chat) are read by the client to decide how to show the card. */
const MIN_SOURCE_CHARS = 20_000;

function disabled(): boolean {
  return process.env.CARD_CODE_SOURCE === "keep";
}

/**
 * The schema to send this viewer: the same object when nothing can be left
 * out, else a copy whose rootComponent carries the compiled code only.
 */
export function playerSchema<S>(
  world: { id: string; updatedAt: Date | string | null; schema: S },
  opts: { clientFormat: string | undefined; isCreator: boolean },
): S {
  if (disabled() || opts.isCreator || opts.clientFormat !== String(COMPILED_FORMAT_VERSION)) return world.schema;
  const schema = world.schema as unknown as { rootComponent?: RootLike } | null;
  const rc = schema?.rootComponent;
  const result = compiledOnly(world.id, rc);
  if (result.size < MIN_SOURCE_CHARS) return world.schema;
  if (result.kind === "stale") {
    // Stamped from older source (players compile live, as before stamps
    // existed, until the restamp lands), or rewritten in the browser.
    if (!rewrittenInBrowser((rc?.files ?? {}) as Record<string, string>)) stampCompiledLater(world, { stale: true });
    return world.schema;
  }
  if (result.kind !== "ok") return world.schema;
  return { ...(schema as object), rootComponent: result.root } as unknown as S;
}

/**
 * A card whose interface is kept from others (lib/sealed-entries.ts) goes out
 * as compiled code only, which needs a compiled copy built from the current
 * source. Small roots never reach playerSchema's restamp above, so a kept
 * interface asks for its own whenever it is read with a stale or missing one.
 */
export function keepKeptUiStamped(world: { id: string; updatedAt: Date | string | null; schema: unknown; retained?: unknown }): void {
  if (disabled()) return;
  const rc = (world.schema as { rootComponent?: RootLike & { sealed?: unknown } } | null)?.rootComponent;
  if (!rc) return;
  const kept = !!rc.sealed || (world.retained as { ui?: unknown } | null | undefined)?.ui === true;
  if (!kept) return;
  const result = compiledOnly(world.id, rc);
  if (result.kind === "ok") return;
  // A gallery source is compiled with its rewrite only by the kept compile (compileKeptUiFor).
  if (rewrittenInBrowser((rc.files ?? {}) as Record<string, string>)) return;
  stampCompiledLater(world, { stale: result.kind === "stale" });
}

/**
 * Before a kept interface is sent to someone it is kept from: if it has no
 * compiled copy of its current source, compile one now and put it in
 * `world.schema`, so redactSchemaFor can leave the source out. Without this the
 * first reader after an edit that did not stamp (the Studio assistant, an
 * import) got the source while the background stamp was still queued.
 */
export async function compileKeptUiFor(
  world: { id: string; creatorId: string | null; updatedAt: Date | string | null; schema: unknown; retained?: unknown; allowEdit?: boolean | null },
  viewerId: string | null | undefined,
  team: boolean,
): Promise<void> {
  const schema = world.schema as { rootComponent?: RootLike & { sealed?: { by?: unknown } } } | null;
  const rc = schema?.rootComponent;
  if (!rc) return;
  const keptByCopy = !!rc.sealed && rc.sealed.by !== viewerId;
  const outsider = !team && (!viewerId || viewerId !== world.creatorId);
  const keptByAuthor = (world.retained as { ui?: unknown } | null | undefined)?.ui === true && outsider;
  if (!keptByCopy && !keptByAuthor) {
    // No derivative works: the first reader after an edit waits for the
    // minified copy (about a second on the biggest cards; reads of one version
    // share one compile), so no reader gets the source meanwhile. One that will
    // not compile, or is too big to, goes out as before (lib/sealed-entries.ts).
    if (world.allowEdit === false && outsider && !disabled() && !minifiedStandInReady(world.id, rc)
      && compiledOnly(world.id, rc).size >= MIN_KEPT_UI_CHARS) {
      const compiled = await compileKeptNow(world).catch(() => null);
      if (compiled) world.schema = { ...(schema as object), rootComponent: { ...rc, compiled } };
    }
    return;
  }
  const result = compiledOnly(world.id, rc);
  if (result.size < MIN_KEPT_UI_CHARS) return;
  if (result.kind === "ok" && (rc.compiled as { minified?: unknown } | undefined)?.minified === true) return;
  const compiled = await compileKeptNow(world);
  if (compiled) world.schema = { ...(schema as object), rootComponent: { ...rc, compiled } };
}

/**
 * The schema for someone who reads the interface's source (its author, the
 * card's editors): a minified stamp is left out, so their browser compiles
 * the source itself and any error points at their own code.
 */
export function withoutMinifiedStamp<S>(schema: S): S {
  const rc = (schema as { rootComponent?: { files?: unknown; compiled?: { minified?: unknown } } } | null)?.rootComponent;
  if (!rc?.compiled || rc.compiled.minified !== true) return schema;
  const files = rc.files;
  if (!files || typeof files !== "object" || Object.keys(files).length === 0) return schema;
  const { compiled: _minified, ...rest } = rc;
  return { ...(schema as object), rootComponent: rest } as S;
}
