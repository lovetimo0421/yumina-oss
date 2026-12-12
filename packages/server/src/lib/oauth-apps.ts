import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { oauthClient } from "../db/schema.js";

/**
 * What Yumina knows about an OAuth client beyond what the provider plugin
 * uses. Two kinds of client may call the AI gateway:
 *
 *  - first-party apps: rows Yumina seeded by SQL with `metadata.firstParty`
 *    (scripts/2026-10-21-oauth-apps.sql);
 *  - developer apps: games other people registered in Settings → Developer
 *    (routes/developer-apps.ts), `metadata.developerApp`. Until Yumina
 *    reviews one it works only for its developer and the testers they name.
 *
 * Open registration cannot write `metadata` (the plugin's register schema has
 * no such field) and the plugin's client CRUD endpoints are disabled
 * (lib/auth.ts), so neither flag can be set from outside.
 */
export type DeveloperAppStatus = "development" | "in_review" | "live" | "suspended";

export interface OAuthAppClient {
  clientId: string;
  name: string;
  firstParty: boolean;
  /** Prefix of every ledger line this app's calls write. */
  ledgerLabel: string;
  disabled: boolean;
  scopes: string[];
  /** A game someone registered in Settings → Developer. */
  developerApp: boolean;
  /** Developer apps only. */
  status: DeveloperAppStatus | null;
  ownerId: string | null;
  testers: string[];
  /** The manifest version Yumina reviewed when it made the app live; players run that one. */
  approvedManifestVersion: number | null;
  /** Where the app may send a player after sign-in; ties a game to the card it plays in (lib/game-card-team.ts). */
  redirectUris?: string[];
}

export interface AppMetadata {
  firstParty: boolean;
  ledgerLabel: string | null;
  developerApp: boolean;
  status: DeveloperAppStatus | null;
  testers: string[];
  approvedManifestVersion: number | null;
  /** The developer deleted the app (kept for usage history and the ledger). */
  deleted: boolean;
}

const STATUSES: readonly DeveloperAppStatus[] = ["development", "in_review", "live", "suspended"];

export function parseAppMetadata(metadata: unknown): AppMetadata {
  let value: unknown = metadata;
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { value = null; }
  }
  const record = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const label = typeof record.ledgerLabel === "string" ? record.ledgerLabel.trim().slice(0, 60) : "";
  const developerApp = record.developerApp === true && record.firstParty !== true;
  const status = developerApp && STATUSES.includes(record.status as DeveloperAppStatus) ? record.status as DeveloperAppStatus : null;
  const testers = developerApp && Array.isArray(record.testers)
    ? record.testers.filter((t): t is string => typeof t === "string").slice(0, 100) : [];
  const approved = developerApp && Number.isInteger(record.approvedManifest) ? record.approvedManifest as number : null;
  return {
    firstParty: record.firstParty === true, ledgerLabel: label || null,
    developerApp, status: developerApp ? status ?? "development" : null, testers,
    approvedManifestVersion: approved, deleted: developerApp && record.deleted === true,
  };
}

export function toAppClient(row: {
  clientId: string; name: string | null; metadata: unknown; disabled: boolean | null; scopes: string[] | null; userId?: string | null;
  redirectUris?: string[] | null;
}): OAuthAppClient {
  const meta = parseAppMetadata(row.metadata);
  const name = row.name?.trim() || "App";
  return {
    clientId: row.clientId,
    name,
    firstParty: meta.firstParty,
    ledgerLabel: meta.ledgerLabel ?? name,
    disabled: row.disabled === true,
    scopes: row.scopes ?? [],
    developerApp: meta.developerApp,
    status: meta.status,
    ownerId: meta.developerApp ? row.userId ?? null : null,
    testers: meta.testers,
    approvedManifestVersion: meta.approvedManifestVersion,
    redirectUris: row.redirectUris ?? [],
  };
}

/**
 * Why this player may not use this app through the gateway, or null when they may.
 * Who the developer named only: callers deciding for a real player use
 * `appAccessDenialFor` (lib/game-card-team.ts), which also lets in the people
 * on the card the game plays in.
 */
export function appAccessDenial(client: OAuthAppClient, userId: string): "not_an_app" | "in_development" | "suspended" | null {
  // Suspending also disables the client (no new sign-ins); say why, not just "invalid".
  if (client.developerApp && client.status === "suspended") return "suspended";
  if (client.disabled) return "not_an_app";
  if (client.firstParty) return null;
  if (!client.developerApp) return "not_an_app";
  if (client.status === "live") return null;
  return userId === client.ownerId || client.testers.includes(userId) ? null : "in_development";
}

// Client rows are configuration: a minute of staleness is fine, and the
// gateway reads one on every call. A developer's own edits clear their entry.
const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; client: OAuthAppClient | null }>();

export function forgetOAuthAppClient(clientId: string): void {
  cache.delete(clientId);
}

export async function getOAuthAppClient(clientId: string): Promise<OAuthAppClient | null> {
  const hit = cache.get(clientId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.client;
  const [row] = await db.select({
    clientId: oauthClient.clientId, name: oauthClient.name, metadata: oauthClient.metadata,
    disabled: oauthClient.disabled, scopes: oauthClient.scopes, userId: oauthClient.userId,
    redirectUris: oauthClient.redirectUris,
  }).from(oauthClient).where(eq(oauthClient.clientId, clientId)).limit(1);
  const client = row ? toAppClient(row) : null;
  if (cache.size > 5_000) cache.clear();
  cache.set(clientId, { at: Date.now(), client });
  return client;
}
