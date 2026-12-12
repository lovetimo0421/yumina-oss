import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db/index.js";
import { storyRoomMembers, storyRooms } from "../db/schema.js";

/**
 * What a story room guest may do with the pinned notes of the host's session the room plays in.
 * A seated member (not left, not kicked) of the open room on that session reads them; in a room
 * that is not listed for anyone to join (a friends or invite room) they may edit them too, unless
 * the host has muted them: a muted player cannot move the game, so cannot rewrite its notes either.
 * null = no access (not a member, room closed, or no room on this session).
 * Reads the primary: this guards a write, and a just-joined seat must count.
 */
export async function roomPinnedNotesAccess(sessionId: string, userId: string): Promise<{ canEdit: boolean } | null> {
  try {
    const [row] = await db
      .select({ isPublic: storyRooms.isPublic, mutedUntil: storyRoomMembers.mutedUntil })
      .from(storyRooms)
      .innerJoin(storyRoomMembers, eq(storyRoomMembers.roomId, storyRooms.id))
      .where(and(
        eq(storyRooms.sessionId, sessionId),
        eq(storyRooms.status, "open"),
        eq(storyRoomMembers.userId, userId),
        isNull(storyRoomMembers.leftAt),
        isNull(storyRoomMembers.kickedAt),
      ))
      .limit(1);
    if (!row) return null;
    const muted = !!row.mutedUntil && row.mutedUntil.getTime() > Date.now();
    return { canEdit: !row.isPublic && !muted };
  } catch {
    return null;
  }
}
