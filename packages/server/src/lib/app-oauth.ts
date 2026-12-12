import { PUBLIC_ORIGIN } from "./env.js";
import { MCP_SCOPE } from "./mcp-oauth.js";

/**
 * Outside apps (desktop game mods, the future desktop app, hardware) that sign
 * a player in to Yumina with OAuth 2.1 (lib/auth.ts oauthProvider) and then
 * use the AI gateway (routes/ai-gateway.ts) as that player.
 *
 * A native app is a public client: Authorization Code + PKCE (S256) with a
 * loopback redirect (RFC 8252), `resource` = the AI gateway (RFC 8707) so its
 * access token is a short-lived JWT bound to that audience.
 */

/** Chat with Yumina's models, billed to the player's mushies. */
export const AI_CHAT_SCOPE = "ai:chat";
/** Read the player's balance and plan. */
export const WALLET_READ_SCOPE = "wallet:read";
/** Read and claim the player's daily and weekly quests. */
export const QUESTS_SCOPE = "quests";
/** List the published cards made for the app's game. */
export const CARDS_READ_SCOPE = "cards:read";
/**
 * Make media with Yumina's models, billed to the player's mushies: pictures (routes/ai-gateway.ts
 * /images), music (/music) and every media tool (/media: sound, video, 3D). One scope, so a player is
 * asked once in one line ("Make pictures, sound, video and 3D for you; each one spends your mushies",
 * approved by the owner 2026-12-07, widened 2026-12-12). A game asks for it only if it makes media (the SDK's `media: true`).
 */
export const AI_MEDIA_SCOPE = "ai:media";

/**
 * Scopes only an app Yumina knows may hold: a first-party app (a row seeded by
 * SQL with `metadata.firstParty`, see scripts/2026-10-21-oauth-apps.sql) or a
 * developer app (routes/developer-apps.ts, which writes the row's scopes).
 * Open (dynamic) client registration can never ask for these.
 */
export const FIRST_PARTY_APP_SCOPES = [AI_CHAT_SCOPE, WALLET_READ_SCOPE, QUESTS_SCOPE, CARDS_READ_SCOPE, AI_MEDIA_SCOPE] as const;

/** What a developer app may ask for: no quests (those stay Yumina's own apps'). */
/** The Mod Workshop and every mod it makes (scripts/2026-10-26-workshop-client.sql): first-party, manifest sent per turn. */
export const WORKSHOP_CLIENT_ID = "yumina-workshop";
export const DEVELOPER_APP_SCOPES = ["openid", "profile", "offline_access", AI_CHAT_SCOPE, WALLET_READ_SCOPE, CARDS_READ_SCOPE, AI_MEDIA_SCOPE];

/** What any client may register with through open registration (the card MCP). */
export const DYNAMIC_CLIENT_SCOPES = ["openid", "profile", "offline_access", MCP_SCOPE];

/** Every scope the authorization server knows. */
export const ALL_OAUTH_SCOPES = [...DYNAMIC_CLIENT_SCOPES, ...FIRST_PARTY_APP_SCOPES];

/** An app token for the gateway lives this long; the app refreshes it. */
export const APP_ACCESS_TOKEN_LIFETIME = "15m";

export const AI_GATEWAY_PATH = "/api/ai/v1";

/** The AI gateway's resource identifier (RFC 8707): its public URL. */
export function aiGatewayResourceUrl(): string {
  return `${PUBLIC_ORIGIN}${AI_GATEWAY_PATH}`;
}
