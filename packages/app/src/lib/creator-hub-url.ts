import i18n from "@/lib/i18n";

const CREATOR_HUB_PRODUCTION_URL = "https://creator.yumina.io";
const CREATOR_HUB_TESTING_PATH = "/creator";

export function isCreatorHost(hostname = typeof window !== "undefined" ? window.location.hostname : ""): boolean {
  return hostname.toLowerCase().startsWith("creator.");
}

function withLangParam(url: string, lang?: string): string {
  const effective = lang ?? i18n.resolvedLanguage ?? i18n.language;
  if (!effective) return url;
  try {
    const base = url.startsWith("http") || url.startsWith("//")
      ? new URL(url)
      : new URL(url, typeof window !== "undefined" ? window.location.origin : "http://localhost");
    base.searchParams.set("lang", effective);
    return url.startsWith("http") || url.startsWith("//")
      ? base.toString()
      : `${base.pathname}${base.search}${base.hash}`;
  } catch {
    const sep = url.includes("?") ? "&" : "?";
    return `${url}${sep}lang=${encodeURIComponent(effective)}`;
  }
}

/**
 * The shop, paying with tip earnings. On creator.yumina.io every /app route is
 * sent back to the creator hub, so a router link there did nothing
 * (2026-11-05, Jason); it has to open the main site.
 */
export function earningsShopUrl(hostname = typeof window !== "undefined" ? window.location.hostname : ""): string {
  return mainSiteUrl("/app/plans?tab=packs&pay=earnings", hostname);
}

/**
 * A page of the main site as an address: the path itself there, and the main site's own address from the
 * creator host, which holds nothing but the creator hub.
 */
export function mainSiteUrl(path: string, hostname = typeof window !== "undefined" ? window.location.hostname : ""): string {
  if (typeof window === "undefined" || !isCreatorHost(hostname)) return path;
  return `${window.location.protocol}//${hostname.replace(/^creator\./i, "")}${window.location.port ? `:${window.location.port}` : ""}${path}`;
}

export function getCreatorHubUrl(lang?: string): string {
  const configuredUrl = import.meta.env.VITE_CREATOR_HUB_URL?.trim();
  if (configuredUrl) return withLangParam(configuredUrl, lang);
  if (typeof window === "undefined") return withLangParam(CREATOR_HUB_TESTING_PATH, lang);

  const hostname = window.location.hostname.toLowerCase();
  if (isCreatorHost(hostname)) {
    return withLangParam(new URL(CREATOR_HUB_TESTING_PATH, window.location.origin).toString(), lang);
  }
  if (hostname === "yumina.io" || hostname === "www.yumina.io") {
    return withLangParam(CREATOR_HUB_PRODUCTION_URL, lang);
  }

  return withLangParam(new URL(CREATOR_HUB_TESTING_PATH, window.location.origin).toString(), lang);
}

/** The creator hub's club tab, at one of its sections. */
export function clubDeskUrl(section = "overview"): string {
  const url = new URL(getCreatorHubUrl(), window.location.origin);
  url.searchParams.set("tab", "club");
  url.hash = "club-desk-" + section;
  return url.origin === window.location.origin ? url.pathname + url.search + url.hash : url.toString();
}
