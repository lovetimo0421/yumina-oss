/**
 * How long a file of a game that ships beside the app may be kept.
 *
 * Such a game is plain files under packages/app/public/<folder>, built by the game's own workspace. Its build puts a
 * fingerprint of the content in the name of every file it can: models/huang.3fa9c0d1e2.glb, audio/mus_title.9b2a2b789e.mp3,
 * game.en.9ad58a8731.js. A file that changes gets a new name, so:
 *   "year": a fingerprinted file. Browsers and the edge keep it for a year. A copy held anywhere is never the wrong one,
 *           and a server that still has the last release answers 404 for a name it does not have (never an old file).
 *   "ask":  a file with a fixed name (the page, config.js). It is asked for every time and the edge does not keep it;
 *           kept, it would run a new build with the last one's config.
 *   null:   not such a game's file, or one of its pictures (the cover is linked from other pages): the site-wide rules apply.
 *
 * The edge keeps what this allows only where a cache rule makes the folder eligible (Cloudflare: one rule per folder).
 */
const FOLDERS = ["/senate-hearing/"];
const FINGERPRINTED = /\.[0-9a-f]{10}\.[a-z0-9]+$/;
const PICTURE = /\.(?:jpe?g|png|webp|avif|gif|ico|svg)$/i;

export function shippedGameCache(requestPath: string): "year" | "ask" | null {
  if (!FOLDERS.some((folder) => requestPath.startsWith(folder))) return null;
  if (FINGERPRINTED.test(requestPath)) return "year";
  return PICTURE.test(requestPath) ? null : "ask";
}
