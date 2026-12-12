import { createHash } from "node:crypto";
import { edgeTtlSeconds } from "./public-asset-cache.js";

/**
 * Tell the edge cache to drop a stored file the moment we delete or replace it.
 *
 * Until now nothing told Cloudflare about a deletion, so `/cdn` could only be
 * cached for five minutes (lib/public-asset-cache.ts): that bound how long a
 * deleted account's media stayed reachable. Five minutes is also too short for
 * Cloudflare to keep the resized copies it makes, so every thumbnail was
 * fetched and resized again on each view.
 *
 * Every `/cdn` response carries tags derived from its storage key: one for the
 * key itself and one for each folder above it. A delete or overwrite purges the
 * key's tag; deleting a folder purges that folder's tag, which covers every file
 * under it in one call, whatever URL form or query string it was fetched with.
 *
 * Tags do not reach the resized copies Cloudflare makes (`/cdn-cgi/image/...`).
 * Its documentation: "Resized image variants are cached together under their
 * source's URL. When purging, use the (full-size) source image's URL", and they
 * are kept "for one hour or longer". Checked on the live site on 2026-12-07: a
 * tag purge left a thumbnail cached, a purge of the source URL dropped it. So a
 * delete also purges each address the file is served at: the key form, and the
 * id form for every asset record that points at the key.
 *
 * One purge at the delete is not enough for the resized copies. Measured on
 * 2026-12-07 with a deleted test file: Cloudflare keeps its own copy of the
 * source for resizing for about five minutes more (the edge lifetime), and in
 * that window it rebuilt a purged thumbnail and built sizes nobody had asked
 * for; each built thumbnail then lived exactly one hour. A second purge of the
 * source address ten minutes after the delete removed the thumbnail for good,
 * and new sizes answered 404. So every source address is purged twice: now, and
 * again once the edge lifetime plus five minutes has passed. The second round
 * waits in a store that outlives a restart (Redis when there is one).
 *
 * Inert unless CLOUDFLARE_ZONE_ID and CLOUDFLARE_PURGE_TOKEN are both set, so a
 * local install and the tests never call out.
 */

const TAG_LEVELS = 8;
const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 24);
export const keyTag = (key: string) => `yk-${hash(key)}`;
export const folderTag = (folder: string) => `yf-${hash(folder)}`;

/** The folders above a key, nearest last, each ending in "/". */
function foldersOf(key: string): string[] {
  const parts = key.split("/").slice(0, -1);
  return parts.slice(0, TAG_LEVELS).map((_, i) => parts.slice(0, i + 1).join("/") + "/");
}

/** The Cache-Tag header value for a served storage key. */
export function cacheTagsForKey(key: string): string {
  return [keyTag(key), ...foldersOf(key).map(folderTag)].join(",");
}

/** The tag that covers everything a prefix delete removes. A prefix that stops
 *  mid-name is widened to its folder: purging too much only costs a refetch. */
export function tagForPrefix(prefix: string): string | null {
  const folder = prefix.endsWith("/") ? prefix : prefix.slice(0, prefix.lastIndexOf("/") + 1);
  if (!folder) return null;
  // Deeper than the tagged levels: fall back to the deepest tagged folder above it.
  const parts = folder.split("/").filter(Boolean);
  return folderTag(parts.slice(0, TAG_LEVELS).join("/") + "/");
}

type PurgeConfig = { zoneId: string; token: string; origins?: string[] };

/** Every address one stored file is served at, on one origin. */
export function sourceUrlsForKey(origin: string, key: string, assetIds: readonly string[] = []): string[] {
  const byKey = `${origin}/cdn/key/${Buffer.from(key, "utf-8").toString("base64url")}`;
  return [byKey, ...assetIds.flatMap(id => [`${origin}/cdn/${id}`, `${origin}/cdn/${id}/original`])];
}

/** Where source addresses wait for their second purge. `takeDue` removes what it returns. */
export type LaterStore = {
  add: (urls: string[], dueAt: number) => Promise<void>;
  takeDue: (now: number, limit: number) => Promise<string[]>;
};
export function memoryLaterStore(): LaterStore {
  const due = new Map<string, number>();
  return {
    add: async (urls, dueAt) => { for (const url of urls) due.set(url, dueAt); },
    takeDue: async (now, limit) => {
      const ready = [...due].filter(([, at]) => at <= now).slice(0, limit).map(([url]) => url);
      for (const url of ready) due.delete(url);
      return ready;
    },
  };
}

/** Which asset records point at these keys. Set once at startup; without it only the key form is purged. */
export type AssetIdLookup = (keys: string[]) => Promise<Map<string, string[]>>;
type Options = {
  config?: () => PurgeConfig | null;
  fetch?: typeof fetch;
  onError?: (error: unknown, tags: string[]) => void;
  flushMs?: number;
  batch?: number;
  attempts?: number;
  wait?: (ms: number) => Promise<void>;
  lookup?: AssetIdLookup;
  later?: LaterStore;
  /** How long after the first purge the second one runs. */
  laterDelayMs?: () => number;
  now?: () => number;
};

const trimOrigin = (origin: string) => origin.trim().replace(/\/+$/, "");
const envConfig = (): PurgeConfig | null => {
  const zoneId = process.env.CLOUDFLARE_ZONE_ID, token = process.env.CLOUDFLARE_PURGE_TOKEN;
  if (!zoneId || !token) return null;
  // The site's own address, plus any other hostname that serves /cdn (EDGE_PURGE_EXTRA_ORIGINS, comma separated).
  const origins = [process.env.PUBLIC_ORIGIN ?? process.env.BETTER_AUTH_URL ?? "", ...(process.env.EDGE_PURGE_EXTRA_ORIGINS ?? "").split(",")]
    .map(trimOrigin).filter(origin => /^https?:\/\//.test(origin));
  return { zoneId, token, origins: [...new Set(origins)] };
};

/** Queue of tags to purge. Calls made in the same moment (a folder delete walks
 *  many files) leave as one request; a failed request is retried, then reported. */
export function createEdgePurger(options: Options = {}) {
  const { config = envConfig, onError = (error, tags) => console.error("[edge-purge] gave up on", tags.length, "tag(s):", error),
    flushMs = 250, batch = 30, attempts = 4, wait = ms => new Promise<void>(r => setTimeout(r, ms).unref()) } = options;
  const pending = new Set<string>();
  const pendingUrls = new Set<string>();
  let lookup = options.lookup;
  let later = options.later ?? memoryLaterStore();
  const laterDelayMs = options.laterDelayMs ?? (() => 10 * 60_000);
  const now = options.now ?? Date.now;
  const queueing = new Set<Promise<void>>();
  /** Purge these source addresses now, and book the second round. */
  function addUrls(urls: string[]): void {
    if (urls.length === 0) return;
    for (const url of urls) pendingUrls.add(url);
    const booked: Promise<void> = later.add(urls, now() + laterDelayMs())
      .catch(error => onError(error, urls)).finally(() => { queueing.delete(booked); });
    queueing.add(booked);
    schedule();
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  let flushing: Promise<void> = Promise.resolve();

  async function send(items: string[], cfg: PurgeConfig, field: "tags" | "files" = "tags"): Promise<boolean> {
    const tags = items;
    let lastError: unknown;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) await wait(500 * 2 ** (attempt - 1));
      try {
        const response = await (options.fetch ?? fetch)(`https://api.cloudflare.com/client/v4/zones/${cfg.zoneId}/purge_cache`, {
          method: "POST",
          headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ [field]: tags }),
          signal: AbortSignal.timeout(10_000),
        });
        if (response.ok) return true;
        lastError = new Error(`purge answered ${response.status}`);
        // A refused request (bad token, bad zone) will not get better by asking again.
        if (response.status >= 400 && response.status < 500 && response.status !== 429) break;
      } catch (error) { lastError = error; }
    }
    onError(lastError, tags);
    return false;
  }

  async function flush(): Promise<void> {
    timer = null;
    const cfg = config();
    const tags = [...pending], urls = [...pendingUrls];
    pending.clear();
    pendingUrls.clear();
    if (!cfg) return;
    for (let i = 0; i < tags.length; i += batch) await send(tags.slice(i, i + batch), cfg);
    for (let i = 0; i < urls.length; i += batch) await send(urls.slice(i, i + batch), cfg, "files");
  }

  function schedule(): void {
    if (!timer) {
      timer = setTimeout(() => { flushing = flushing.then(flush).catch(() => {}); }, flushMs);
      timer.unref?.();
    }
  }

  function purgeUrls(key: string, assetIds: readonly string[] = []): void {
    const cfg = config();
    if (!cfg) return;
    addUrls((cfg.origins ?? []).flatMap(origin => sourceUrlsForKey(origin, key, assetIds)));
  }

  /** The second round: purge every source address whose time has come. A batch
   *  that fails goes back in the store for five minutes later. */
  async function runDue(limit = 500): Promise<number> {
    const cfg = config();
    if (!cfg) return 0;
    const urls = await later.takeDue(now(), limit);
    for (let i = 0; i < urls.length; i += batch) {
      const part = urls.slice(i, i + batch);
      if (!(await send(part, cfg, "files"))) await later.add(part, now() + 5 * 60_000).catch(() => {});
    }
    return urls.length;
  }

  const resolving = new Set<Promise<void>>();
  /** Start finding the asset records for these keys now, while they still exist.
   *  The returned function queues the purge; call it once the files are gone. */
  function before(keys: readonly string[]): () => void {
    if (!config() || keys.length === 0) return () => {};
    const found: Promise<Map<string, string[]>> = lookup
      ? lookup([...keys]).catch(error => { onError(error, []); return new Map<string, string[]>(); })
      : Promise.resolve(new Map());
    return () => {
      for (const key of keys) purge(keyTag(key));
      const done: Promise<void> = found.then(ids => { for (const key of keys) purgeUrls(key, ids.get(key) ?? []); })
        .finally(() => { resolving.delete(done); });
      resolving.add(done);
    };
  }

  function purge(tag: string | null): void {
    if (!tag || !config()) return;
    pending.add(tag);
    schedule();
  }

  return {
    enabled: () => config() !== null,
    setLookup: (fn: AssetIdLookup) => { lookup = fn; },
    /** A file's bytes were replaced, or it was deleted and its records may already be gone. */
    key: (key: string) => before([key])(),
    before,
    /** An asset record was deleted: its id address goes, whatever happens to the file. */
    assetIds: (ids: readonly string[]) => {
      const cfg = config();
      if (!cfg) return;
      addUrls((cfg.origins ?? []).flatMap(origin => ids.flatMap(id => [`${origin}/cdn/${id}`, `${origin}/cdn/${id}/original`])));
    },
    setLater: (store: LaterStore) => { later = store; },
    runDue,
    /** Everything under a prefix was deleted. */
    prefix: (prefix: string) => purge(tagForPrefix(prefix)),
    /** For shutdown and tests: resolves when nothing is waiting to be sent. */
    idle: async () => {
      while (resolving.size) await Promise.all([...resolving]);
      while (queueing.size) await Promise.all([...queueing]);
      if (timer) { clearTimeout(timer); await flush(); }
      await flushing;
    },
  };
}

// The resizer's own source copy lives as long as the edge may keep the file, so the
// second round waits that long plus five minutes (ten minutes at the default).
export const edgePurge = createEdgePurger({ laterDelayMs: () => (edgeTtlSeconds() + 300) * 1000 });
