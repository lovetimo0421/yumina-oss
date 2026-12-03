import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, isNull, type SQL } from "drizzle-orm";
import { db, readOwn } from "../db/index.js";
import { worldAccessTokens, worlds } from "../db/schema.js";

/**
 * World access tokens: what a creator pastes into Claude Code / Codex / Cursor
 * so an outside AI can work on ONE card, or (no card) an account token for an
 * AI that cannot sign in, which works as a signed-in AI does. `ymn_` + 32 random bytes, shown once;
 * only its SHA-256 is stored, so a leaked database leaks no usable token.
 */

const PREFIX = "ymn_";
/** A card token stops working this long after it was made. */
export const TOKEN_LIFETIME_DAYS = 90;
const LIFETIME_MS = TOKEN_LIFETIME_DAYS * 24 * 3600_000;
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

export interface AccessTokenInfo {
  id: string;
  name: string;
  prefix: string;
  createdAt: string | null;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

const info = (row: typeof worldAccessTokens.$inferSelect): AccessTokenInfo => ({
  id: row.id,
  name: row.name,
  prefix: row.tokenPrefix,
  createdAt: row.createdAt?.toISOString() ?? null,
  lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  expiresAt: row.createdAt ? new Date(row.createdAt.getTime() + LIFETIME_MS).toISOString() : null,
});

export async function createAccessToken(args: { userId: string; worldId: string | null; name: string }): Promise<{ token: string; info: AccessTokenInfo }> {
  const token = PREFIX + randomBytes(32).toString("base64url");
  const [row] = await db.insert(worldAccessTokens).values({
    userId: args.userId,
    worldId: args.worldId,
    name: args.name.trim().slice(0, 60) || "AI",
    tokenHash: hash(token),
    tokenPrefix: token.slice(0, PREFIX.length + 6),
  }).returning();
  return { token, info: info(row!) };
}

export interface UserAccessTokenInfo extends AccessTokenInfo {
  worldId: string | null;
  worldName: string | null;
}

/** A card's tokens, or with no card the account tokens. */
export async function listAccessTokens(userId: string, worldId: string | null): Promise<AccessTokenInfo[]> {
  const scope: SQL = worldId ? eq(worldAccessTokens.worldId, worldId) : isNull(worldAccessTokens.worldId);
  const rows = await (await readOwn(userId)).select().from(worldAccessTokens)
    .where(and(eq(worldAccessTokens.userId, userId), scope, isNull(worldAccessTokens.revokedAt)))
    .orderBy(desc(worldAccessTokens.createdAt));
  return rows.filter((r) => !r.createdAt || Date.now() - r.createdAt.getTime() <= LIFETIME_MS).map(info);
}

/** Every live access token (account-wide and card-scoped) issued by this creator, for Settings → Connected apps. */
export async function listAllUserAccessTokens(userId: string): Promise<UserAccessTokenInfo[]> {
  const rows = await (await readOwn(userId))
    .select({
      token: worldAccessTokens,
      worldName: worlds.name,
    })
    .from(worldAccessTokens)
    .leftJoin(worlds, eq(worldAccessTokens.worldId, worlds.id))
    .where(and(eq(worldAccessTokens.userId, userId), isNull(worldAccessTokens.revokedAt)))
    .orderBy(desc(worldAccessTokens.createdAt));
  return rows
    .filter(({ token: r }) => !r.createdAt || Date.now() - r.createdAt.getTime() <= LIFETIME_MS)
    .map(({ token: r, worldName }) => ({
      ...info(r),
      worldId: r.worldId,
      worldName: r.worldId ? (worldName ?? null) : null,
    }));
}

export async function revokeAccessToken(userId: string, id: string): Promise<boolean> {
  const rows = await db.update(worldAccessTokens).set({ revokedAt: new Date() })
    .where(and(eq(worldAccessTokens.id, id), eq(worldAccessTokens.userId, userId), isNull(worldAccessTokens.revokedAt)))
    .returning();
  return rows.length > 0;
}

/** worldId null: an account token. */
export interface TokenAuth { tokenId: string; userId: string; worldId: string | null; name: string }

const lastTouched = new Map<string, number>();

/** The live token behind an `Authorization: Bearer ymn_…` header, or null. */
export async function verifyAccessToken(header: string | undefined): Promise<TokenAuth | null> {
  const token = header?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token || !token.startsWith(PREFIX)) return null;
  const [row] = await db.select().from(worldAccessTokens)
    .where(and(eq(worldAccessTokens.tokenHash, hash(token)), isNull(worldAccessTokens.revokedAt)))
    .limit(1);
  if (!row) return null;
  if (row.createdAt && Date.now() - row.createdAt.getTime() > LIFETIME_MS) return null;
  // "Last used" is for the creator's list, not an audit log: once a minute.
  const now = Date.now();
  if ((lastTouched.get(row.id) ?? 0) < now - 60_000) {
    lastTouched.set(row.id, now);
    void db.update(worldAccessTokens).set({ lastUsedAt: new Date(now) }).where(eq(worldAccessTokens.id, row.id)).catch(() => {});
  }
  return { tokenId: row.id, userId: row.userId, worldId: row.worldId, name: row.name };
}
