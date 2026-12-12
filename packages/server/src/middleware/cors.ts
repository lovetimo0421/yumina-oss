import { cors } from "hono/cors";
import { env, PUBLIC_ORIGIN } from "../lib/env.js";

const isDev = process.env.NODE_ENV !== "production";

// Production allowlist — must include every subdomain that may run the SPA
// or call the API cross-origin. Most calls today are same-origin (the SPA
// is served from the same Railway service), but the OAuth post-callback
// redirect and any third-party widget will fail without an explicit entry.
const ALLOWED_ORIGINS = new Set(
  [
    PUBLIC_ORIGIN,
    env.APP_URL,
    env.BETTER_AUTH_URL,
    "https://yumina.io",
    "https://www.yumina.io",
    "https://creator.yumina.io",
  ].filter(Boolean) as string[],
);

/** Voice upgrades and mutations require a browser Origin, even in development.
 * Never infer authority from Host/forwarded headers or CORS's fallback value. */
export function strictVoiceOrigin(origin: string | null | undefined, allowed: ReadonlySet<string> = ALLOWED_ORIGINS): boolean {
  if (!origin || !allowed.has(origin)) return false;
  try {
    const url = new URL(origin);
    return (url.protocol === "https:" || url.protocol === "http:") && url.origin === origin;
  } catch { return false; }
}

export const corsMiddleware = cors({
  origin: isDev
    ? (origin) => origin
    : (origin) => (origin && ALLOWED_ORIGINS.has(origin) ? origin : env.APP_URL),
  allowHeaders: ["Content-Type", "Authorization", "X-Yumina-Wallet-Version", "X-Discovery-Account", "X-Voice-Connection-Id", "X-Yumina-State-Acknowledgement", "X-Card-Code"],
  exposeHeaders: ["X-Agent-Run-Id", "Date"],
  allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  credentials: true,
  maxAge: 86400,
});

/**
 * Paths an app on any origin calls with a Bearer token and no cookie: the AI
 * gateway, scan-to-sign-in, and the OAuth token / revoke endpoints a browser
 * game uses for its PKCE exchange. Any origin, never credentials — a cookie
 * is never what authorizes these.
 */
export function isBearerApiPath(path: string): boolean {
  return path.startsWith("/api/ai/v1/") || path === "/api/ai/v1"
    || path === "/api/apps/link" || path === "/api/apps/link/poll"
    || path === "/api/auth/oauth2/token" || path === "/api/auth/oauth2/revoke";
}

export const bearerCorsMiddleware = cors({
  origin: "*",
  allowHeaders: ["Content-Type", "Authorization", "X-Own-Key", "X-Yumina-Game"],
  // What a browser game on another origin may read off an answer: the model of an
  // open-mic session (/listen), and how long to wait after a 429.
  exposeHeaders: ["X-Voice-Model", "Retry-After"],
  allowMethods: ["GET", "POST", "OPTIONS"],
  credentials: false,
  maxAge: 86400,
});
