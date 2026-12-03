const PUBLIC_PREFIXES = ["worlds/", "reports/", "studio-chat/", "users/", "bundles/", "dm/", "community/"];
/** A path segment that is ".." or "." (a step out of the folder). Dots inside a
 *  name are fine: a voice line saved from "you... how could you" is
 *  `you..._how_could_you.mp3`, and refusing every ".." made such files 404. */
const stepsOut = (key: string) => key.split("/").some((segment) => segment === ".." || segment === ".");

/** Both CDN entry points apply this, including cached ID lookups. */
export function isPublicCdnKey(key: string): boolean {
    return !stepsOut(key) && !key.includes("\\") && !key.includes(".cover-previews/") && PUBLIC_PREFIXES.some(prefix => key.startsWith(prefix));
}

/** Validate both lookup sources before a key can be cached or streamed. */
export async function resolvePublicCdnKey(
    cached: string | null,
    lookup: () => Promise<string | null>,
    cache: (key: string) => void,
): Promise<string | null> {
    if (cached && isPublicCdnKey(cached)) return cached;
    const key = await lookup();
    if (!key || !isPublicCdnKey(key)) return null;
    cache(key);
    return key;
}
