// Published game packs use content-addressed directories and an uploader that
// refuses overwrites. Keep mutable/user-owned media on its deletion-aware TTL:
// five minutes at the edge (no purge exists, so this bounds how long a deleted
// account's media stays reachable) and five minutes fresh in the browser. The
// edge sends Age, which the browser subtracts, so the two together still end
// about five minutes after the edge fetched it.
const IMMUTABLE_GAME_RESOURCE=/^worlds\/pvz-previews\/[0-9a-f]{64}\/(?:main\.pak|properties\/(?:default\.xml|Layout\.xml|partner\.xml(?:\.sig)?|partner_logo\.jpg))$/;
// Voice readouts are keyed by sha256(model|voice|text) and never rewritten.
const IMMUTABLE_TTS_AUDIO=/^tts\/[0-9a-f]{64}\.mp3$/;
const IMMUTABLE='public, max-age=31536000, immutable';
const isImmutable=(key:string)=>IMMUTABLE_GAME_RESOURCE.test(key)||IMMUTABLE_TTS_AUDIO.test(key);
// What the browser is told. Mutable media stays fresh for five minutes, as before. After that the browser may
// show the copy it already holds at once and re-ask in the background, for up to a day: a cover you have seen
// paints without a network wait, which is most of the wait on a slow connection. A deleted object answers 404
// to that background check and drops out; until then only a device that had already downloaded it can show it
// once more. One day matches the browser lifetime of the site's own static images (index.ts).
const MUTABLE_BROWSER='public, max-age=300, stale-while-revalidate=86400';
// What Cloudflare is told, in the header only Cloudflare reads (it takes it over Cache-Control and does not
// pass it on). The edge keeps the old rule exactly: five minutes, then it must ask the origin, so a deleted
// object is unreachable for new viewers within five minutes.
const MUTABLE_EDGE='public, max-age=300, must-revalidate';
export function publicAssetCacheControl(key:string):string {
 return isImmutable(key)?IMMUTABLE:MUTABLE_BROWSER;
}
export function publicAssetEdgeCacheControl(key:string):string {
 return isImmutable(key)?IMMUTABLE:MUTABLE_EDGE;
}
