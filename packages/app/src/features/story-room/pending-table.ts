import { parseTableCode } from "./room-logic";

/**
 * A room of a card's own (a rules table or a live room) reached from the
 * platform: an invite, 好友在玩 · 加入, a "your turn" notice. The page keeps
 * the code here; once the card starts, its UI reads it with
 * `api.room.pendingTable()` (read once) and joins the room itself.
 */
export type RoomKind = "rules" | "live";

const key = (worldId: string) => `yumina:pending-table:${worldId}`;
// The last invite whatever card it was for: the friend may start another
// version of the card (经典版 / AI娘版), which has its own id.
const LAST_KEY = "yumina:pending-table";
const TTL_MS = 60 * 60_000;
const OTHER_VERSION_TTL_MS = 15 * 60_000;
const INVITED_KEY = "yumina:pending-table-invited";
// The room the platform last handed to a card: its kind (the card's code only
// gets the code), kept so the join goes to the right room.
const HANDED_KEY = "yumina:pending-table-handed";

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
export function rememberPendingTable(worldId: string, raw: unknown, roomWorldId?: string, kind?: RoomKind): void {
  const code = parseTableCode(raw);
  if (!code) return;
  try {
    sessionStorage.setItem(key(worldId), JSON.stringify({ code, at: Date.now(), ...(kind ? { kind } : {}) }));
    if (roomWorldId && roomWorldId !== worldId) sessionStorage.setItem(INVITED_KEY, JSON.stringify({ code, worldId: roomWorldId }));
    else sessionStorage.removeItem(INVITED_KEY);
    sessionStorage.setItem(LAST_KEY, JSON.stringify({ code, at: Date.now(), worldId, ...(kind ? { kind } : {}) }));
  } catch {
    /* private mode: the friend can still type the code into the card */
  }
}

type Saved = { code?: unknown; at?: unknown; worldId?: unknown; kind?: unknown };

function take(k: string, ttl: number): { code: string | null; worldId: unknown; kind: RoomKind | null } | null {
  const raw = sessionStorage.getItem(k);
  if (!raw) return null;
  sessionStorage.removeItem(k);
  const saved = JSON.parse(raw) as Saved;
  const fresh = typeof saved.at === "number" && Date.now() - saved.at <= ttl;
  return { code: fresh ? parseTableCode(saved.code) : null, worldId: saved.worldId, kind: saved.kind === "live" || saved.kind === "rules" ? saved.kind : null };
}

/**
 * The room id a card's join should go to. The card's code builds it from the
 * bare code (`"rules:" + code` or `"live:" + code`); when the platform handed
 * that code over and knows which kind the room is, that kind wins. Also says
 * whether the platform sent the player here (`handed`), which is when a
 * password room is asked for by the platform, once.
 */
export function handedRoomId(roomId: string): { roomId: string; handed: boolean } {
  try {
    const m = /^(rules|live):(.+)$/.exec(roomId);
    const code = m ? parseTableCode(m[2]) : null;
    const saved = JSON.parse(sessionStorage.getItem(HANDED_KEY) ?? "null") as { code?: unknown; kind?: unknown } | null;
    if (!m || !code || saved?.code !== code) return { roomId, handed: false };
    const kind = saved.kind === "live" || saved.kind === "rules" ? saved.kind : m[1];
    return { roomId: `${kind}:${m[2]}`, handed: true };
  } catch {
    return { roomId, handed: false };
  }
}

/** An invite's room is waiting for this card to read it (not read here). */
export function pendingTableWaiting(worldId: string): boolean {
  try {
    return sessionStorage.getItem(key(worldId)) !== null || sessionStorage.getItem(LAST_KEY) !== null;
  } catch {
    return false;
  }
}

export function takePendingTable(worldId: string): string | null {
  try {
    const own = take(key(worldId), TTL_MS);
    const last = take(LAST_KEY, OTHER_VERSION_TTL_MS);
    // Read once: the copy kept for the card the invite named goes too.
    if (last && typeof last.worldId === "string") sessionStorage.removeItem(key(last.worldId));
    const code = own?.code ?? last?.code ?? null;
    if (code) sessionStorage.setItem(HANDED_KEY, JSON.stringify({ code, kind: (own?.code ? own.kind : last?.kind) ?? null }));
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
 * 「开房间」 asked for outside the card's own code: Studio's test button, and
 * the platform's room panel on a card that draws no lobby. The card starts
 * and its code opens a room straight away. Read once by
 * `api.room.pendingHost()`.
 */
const HOST_KEY = "yumina:pending-host";
const HOST_TTL_MS = 10 * 60_000;
// The player may start another version of the card (another id) from the picker.
const HOST_OTHER_VERSION_TTL_MS = 3 * 60_000;

export function rememberPendingHost(worldId: string | null | undefined): void {
  try {
    sessionStorage.setItem(HOST_KEY, JSON.stringify({ at: Date.now(), worldId: worldId ?? null }));
  } catch {
    /* private mode: the card's own button still opens a room */
  }
}

/** `api.room.pendingHost()`. */
export function takePendingHost(worldId: string): boolean {
  try {
    const raw = sessionStorage.getItem(HOST_KEY);
    if (!raw) return false;
    sessionStorage.removeItem(HOST_KEY);
    const saved = JSON.parse(raw) as { at?: unknown; worldId?: unknown };
    const age = typeof saved.at === "number" ? Date.now() - saved.at : Infinity;
    return saved.worldId === worldId ? age <= HOST_TTL_MS : age <= HOST_OTHER_VERSION_TTL_MS;
  } catch {
    return false;
  }
}
