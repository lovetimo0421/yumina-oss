/**
 * Open-source edition stub. Clubs (a creator's paid membership that can keep a
 * world to its members) are part of yumina.io. On your own install no world is
 * locked, so every check answers "not locked".
 */
import type { Context } from "hono";
import type { ClubWorldAccess } from "@yumina/shared";

export type ClubLock = Extract<ClubWorldAccess, { allowed: false }>;

export async function clubLockFor(_viewerId: string | null | undefined, _worldId: string, _options: Record<string, unknown> = {}): Promise<ClubLock | null> {
  return null;
}

export function clubLockAnswer(c: Context, club: ClubLock): Response {
  c.header("Cache-Control", "no-store");
  return c.json({ error: "This world is for club members", code: "club_only", club }, 403);
}
