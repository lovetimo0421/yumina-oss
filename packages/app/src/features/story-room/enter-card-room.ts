import { rememberPendingTable, type RoomKind } from "./pending-table";

// Read when used: node-run tests load this module without Vite's env.
const apiBase = () => import.meta.env?.VITE_API_URL || "";

/**
 * Straight into a room of a card's own (a rules table or a live room) from
 * the platform: an invite, a "your turn" notice. The card starts on the
 * player's latest save of it (a new one when there is none) and its own code
 * reads the room with `api.room.pendingTable()`, so no card page and no Play
 * press sit in between. Resolves false when the card could not be started.
 */
export async function enterCardRoom(
  room: { worldId: string; code: string; kind: RoomKind | null },
  navigate: (sessionId: string) => void | Promise<void>,
): Promise<boolean> {
  rememberPendingTable(room.worldId, room.code, undefined, room.kind ?? undefined);
  try {
    const sessionId = (await latestSession(room.worldId)) ?? (await newSession(room.worldId));
    if (!sessionId) return false;
    // Already in that save: the card read its invite when it loaded, so load it again.
    if (window.location.pathname === `/app/chat/${sessionId}`) window.location.reload();
    else await navigate(sessionId);
    return true;
  } catch {
    return false;
  }
}

async function latestSession(worldId: string): Promise<string | null> {
  const res = await fetch(`${apiBase()}/api/sessions?worldId=${encodeURIComponent(worldId)}`, { credentials: "include" });
  if (!res.ok) return null;
  const body = (await res.json().catch(() => null)) as { data?: Array<{ id?: unknown }> } | null;
  const first = Array.isArray(body?.data) ? body.data[0] : null;
  return typeof first?.id === "string" ? first.id : null;
}

async function newSession(worldId: string): Promise<string | null> {
  const res = await fetch(`${apiBase()}/api/sessions`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ worldId }),
  });
  if (!res.ok) return null;
  const body = (await res.json().catch(() => null)) as { data?: { id?: unknown } } | null;
  return typeof body?.data?.id === "string" ? body.data.id : null;
}
