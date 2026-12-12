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
// With purge on delete (lib/edge-purge.ts) the edge is told the moment a file is removed or replaced, so
// its timer no longer has to bound that. CDN_EDGE_TTL_SECONDS then sets how long it may keep a file; an
// hour or more also lets Cloudflare keep the resized copies it makes instead of resizing on every view.
// Without both purge settings this stays at five minutes, whatever the variable says. A purge can still be
// lost if a process dies in the moment between a delete and the request, so the value is also the longest
// a deleted file can stay reachable in that case.
export function edgeTtlSeconds(env:Record<string,string|undefined>=process.env):number {
 if(!env.CLOUDFLARE_ZONE_ID||!env.CLOUDFLARE_PURGE_TOKEN)return 300;
 const asked=Number(env.CDN_EDGE_TTL_SECONDS);
 return Number.isInteger(asked)&&asked>300?Math.min(asked,30*86400):300;
}
export function publicAssetCacheControl(key:string):string {
 return isImmutable(key)?IMMUTABLE:MUTABLE_BROWSER;
}
export function publicAssetEdgeCacheControl(key:string):string {
 if(isImmutable(key))return IMMUTABLE;
 const ttl=edgeTtlSeconds();
 return ttl>300?`public, max-age=${ttl}`:MUTABLE_EDGE;
}
