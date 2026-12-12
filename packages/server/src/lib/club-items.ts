/**
 * Open-source edition stub. Clubs (a creator's paid membership that can keep a
 * pack, a model, a voice or a work to its members) are part of yumina.io. On
 * your own install nothing is a club item, so nothing is locked.
 */
import type { SQL } from "drizzle-orm";
import type { ClubItemKind, ClubWorldAccess } from "@yumina/shared";

export type ClubLock = Extract<ClubWorldAccess, { allowed: false }>;
export interface ItemLockOptions { database?: unknown; now?: Date; billing?: unknown }

export async function clubLockedSql(_tx: unknown, _kind: ClubItemKind, _id: SQL, _now: Date): Promise<SQL | null> {
  return null;
}

export async function lockedItems(_viewerId: string | null | undefined, _kind: ClubItemKind, _itemIds: readonly string[], _options: ItemLockOptions = {}): Promise<Set<string>> {
  return new Set();
}

export async function itemLockFor(_viewerId: string | null | undefined, _kind: ClubItemKind, _itemId: string, _options: ItemLockOptions = {}): Promise<ClubLock | null> {
  return null;
}
