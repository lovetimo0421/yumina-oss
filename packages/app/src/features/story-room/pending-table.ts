import { parseTableCode } from "./room-logic";

/**
 * A rules-table invite is the card's page with `?table=CODE`. The page keeps
 * the code here; once the friend presses Play, the card's UI reads it with
 * `api.room.pendingTable()` (read once) and joins `rules:CODE` itself.
 */
const key = (worldId: string) => `yumina:pending-table:${worldId}`;
// The last invite whatever card it was for: the friend may start another
// version of the card (经典版 / AI娘版), which has its own id.
const LAST_KEY = "yumina:pending-table";
const TTL_MS = 60 * 60_000;
const OTHER_VERSION_TTL_MS = 15 * 60_000;
const INVITED_KEY = "yumina:pending-table-invited";

/** The card version an invite to this room came from, when the player opened
 *  another version of the card: the room is that version's. */
export function invitedWorldOf(roomId: string): string | null {
  try {
    const code = parseTableCode(roomId.replace(/^(rules|live):/, ""));
    const saved = JSON.parse(sessionStorage.getItem(INVITED_KEY) ?? "null") as { code?: unknown; worldId?: unknown } | null;
    return code && saved?.code === code && typeof saved.worldId === "string" ? saved.worldId : null;
  } catch {
    return null;
  }
}

/** `roomWorldId`: the room was opened in another language version of this card
 *  (the card page lists them all): the join names that version (invitedWorldOf). */
export function rememberPendingTable(worldId: string, raw: unknown, roomWorldId?: string): void {
  const code = parseTableCode(raw);
  if (!code) return;
  try {
    sessionStorage.setItem(key(worldId), JSON.stringify({ code, at: Date.now() }));
    if (roomWorldId && roomWorldId !== worldId) sessionStorage.setItem(INVITED_KEY, JSON.stringify({ code, worldId: roomWorldId }));
    else sessionStorage.removeItem(INVITED_KEY);
    sessionStorage.setItem(LAST_KEY, JSON.stringify({ code, at: Date.now(), worldId }));
  } catch {
    /* private mode: the friend can still type the code into the card */
  }
}

type Saved = { code?: unknown; at?: unknown; worldId?: unknown };

function take(k: string, ttl: number): { code: string | null; worldId: unknown } | null {
  const raw = sessionStorage.getItem(k);
  if (!raw) return null;
  sessionStorage.removeItem(k);
  const saved = JSON.parse(raw) as Saved;
  const fresh = typeof saved.at === "number" && Date.now() - saved.at <= ttl;
  return { code: fresh ? parseTableCode(saved.code) : null, worldId: saved.worldId };
}

export function takePendingTable(worldId: string): string | null {
  try {
    const own = take(key(worldId), TTL_MS);
    const last = take(LAST_KEY, OTHER_VERSION_TTL_MS);
    // Read once: the copy kept for the card the invite named goes too.
    if (last && typeof last.worldId === "string") sessionStorage.removeItem(key(last.worldId));
    const code = own?.code ?? last?.code ?? null;
    // Another version's invite: its room belongs to that version's id, so the
    // join asks for a ticket naming it (invitedWorldOf).
    if (!own?.code && code && typeof last?.worldId === "string" && last.worldId !== worldId) {
      sessionStorage.setItem(INVITED_KEY, JSON.stringify({ code, worldId: last.worldId }));
    }
    return code;
  } catch {
    return null;
  }
}

/**
 * 「和好友一起玩」 / 「开一桌」 on a custom-mode card (its own code runs the
 * game): the player came to open a room with friends, so the card can go
 * straight to its multiplayer lobby. Read once by `api.room.pendingHost()`.
 */
const HOST_KEY = "yumina:pending-host";
const HOST_TTL_MS = 10 * 60_000;
// The player may start another version of the card (another id) from the picker.
const HOST_OTHER_VERSION_TTL_MS = 3 * 60_000;

export function rememberPendingHost(worldId: string | null | undefined): void {
  try {
    sessionStorage.setItem(HOST_KEY, JSON.stringify({ at: Date.now(), worldId: worldId ?? null }));
  } catch {
    /* private mode: the card's own button still opens its lobby */
  }
}

export function takePendingHost(worldId: string): boolean {
  try {
    const raw = sessionStorage.getItem(HOST_KEY);
    if (!raw) return false;
    sessionStorage.removeItem(HOST_KEY);
    const saved = JSON.parse(raw) as { at?: unknown; worldId?: unknown };
    if (typeof saved.at !== "number") return false;
    const age = Date.now() - saved.at;
    return saved.worldId === worldId ? age <= HOST_TTL_MS : age <= HOST_OTHER_VERSION_TTL_MS;
  } catch {
    return false;
  }
}
