/**
 * One count per blog page a person opens, so we can see which posts are read
 * and where their readers came from (a search engine, ChatGPT, a forum).
 * Before this the blog had no measurement at all: it is server-rendered,
 * cached at the edge, and loads no app bundle.
 *
 * What is kept: the post's path, the host that linked here, and the
 * `utm_source` the link carried (ChatGPT adds `utm_source=chatgpt.com`).
 * No cookie, no address, no person: each view is its own anonymous event.
 */
import { randomUUID } from "node:crypto";

export interface BlogView {
  path: string;
  slug: string | null;
  /** The page's language: "en", or the code in /blog/<lang>/... */
  lang: string;
  referrerHost: string | null;
  utmSource: string | null;
}

const BOT_UA = /bot|crawl|spider|slurp|preview|fetch|monitor|headless|lighthouse|python|curl|wget/i;

function host(value: unknown): string | null {
  if (typeof value !== "string" || !value || value.length > 2000) return null;
  try {
    const h = new URL(value).hostname.toLowerCase().replace(/^www\./, "");
    return h && h.length <= 120 ? h : null;
  } catch {
    return null;
  }
}

/** Read the beacon a blog page sends. Null for anything that is not a real view of a blog page. */
export function parseBlogView(body: unknown, userAgent: string | null | undefined, ownHost: string): BlogView | null {
  if (!body || typeof body !== "object") return null;
  if (!userAgent || BOT_UA.test(userAgent)) return null;
  const { p, r, q } = body as { p?: unknown; r?: unknown; q?: unknown };
  if (typeof p !== "string" || p.length > 200) return null;
  const match = /^\/blog(?:\/(es|ja|zh|ko))?(?:\/([a-z0-9-]{1,120}))?$/.exec(p.replace(/\/+$/, "") || "/blog");
  if (!match) return null;
  const lang = match[1] ?? "en";
  const slug = match[2] ?? null;
  const base = lang === "en" ? "/blog" : `/blog/${lang}`;
  let utmSource: string | null = null;
  if (typeof q === "string" && q.length <= 1000) {
    const raw = new URLSearchParams(q).get("utm_source");
    if (raw && /^[\w.-]{1,60}$/.test(raw)) utmSource = raw.toLowerCase();
  }
  const from = host(r);
  return {
    path: slug ? `${base}/${slug}` : base,
    slug,
    lang,
    // A click from one of our own pages is not where the reader came from.
    referrerHost: from && from !== ownHost.replace(/^www\./, "") ? from : null,
    utmSource,
  };
}

/** The PostHog event for one view. `$process_person_profile: false` keeps it out of person profiles. */
export function blogViewEvent(view: BlogView) {
  return {
    distinctId: `blog-${randomUUID()}`,
    event: "blog_view" as const,
    properties: {
      path: view.path,
      slug: view.slug,
      lang: view.lang,
      referrer_host: view.referrerHost,
      utm_source: view.utmSource,
      $process_person_profile: false,
    },
  };
}

/** Sent once per page load; `sendBeacon` so it never delays the page. */
export const BLOG_VIEW_JS =
  "(function(){try{var d=JSON.stringify({p:location.pathname,r:document.referrer,q:location.search});" +
  "if(navigator.sendBeacon){navigator.sendBeacon('/blog/_view',new Blob([d],{type:'application/json'}))}" +
  "}catch(e){}})();";
