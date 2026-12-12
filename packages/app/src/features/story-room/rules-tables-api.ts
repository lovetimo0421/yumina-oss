/**
 * Public rules tables: a host lists their table on the card's page
 * (server lib/rules-tables.ts, routes under /api/game/rules-tables).
 */
const apiBase = import.meta.env.VITE_API_URL || "";

export type PublicTable = {
  code: string;
  hostName: string;
  hostImage: string | null;
  phase: "lobby" | "play";
  seated: number;
  minSeats: number;
  maxSeats: number;
  online: number;
  ai: number;
  watchers: number;
  /** Seats someone could take over now (a game in play whose rules allow it). */
  takeable: number;
  /** A free seat in the lobby, or a seat to take over in a game in play. Otherwise watched. */
  joinable: boolean;
  you: boolean;
  createdAt: string;
  /** A realtime card's room (`live:` + code): walk in any time it is open. */
  live: boolean;
  /** The card version the room was opened from (live rooms of all language versions share a list). */
  worldId: string;
  /** Live rooms: the host set a password. */
  password: boolean;
  /** Live rooms: what the host's card put on the listing. */
  meta: Record<string, unknown> | null;
  /** The host is a friend of the viewer. */
  friend?: boolean;
};

export type TableVisibility = { listed: boolean; host: boolean; canList: boolean };

async function call<T>(path: string, init?: RequestInit): Promise<{ ok: true; data: T } | { ok: false; reason: string }> {
  try {
    const r = await fetch(`${apiBase}/api/game/rules-tables/${path}`, { credentials: "include", ...init });
    const body = await r.json().catch(() => null);
    if (r.status === 401) return { ok: false, reason: "sign-in" };
    return r.ok && body && "data" in body ? { ok: true, data: body.data as T } : { ok: false, reason: body?.error || "failed" };
  } catch {
    return { ok: false, reason: "network" };
  }
}

const enc = encodeURIComponent;

async function game<T>(path: string): Promise<{ ok: true; data: T } | { ok: false; reason: string }> {
  try {
    const r = await fetch(`${apiBase}/api/game/${path}`, { credentials: "include" });
    const body = await r.json().catch(() => null);
    return r.ok && body && "data" in body ? { ok: true, data: body.data as T } : { ok: false, reason: body?.error || (r.status === 401 ? "sign-in" : "failed") };
  } catch {
    return { ok: false, reason: "network" };
  }
}

export const rulesTablesApi = {
  /** The viewer's own rooms of this card, and friends' rooms they may walk into (private ones too, when the host lets friends in). */
  near: (worldId: string) => game<{ mine: PublicTable[]; friends: PublicTable[] }>(`rooms-near/${enc(worldId)}`),
  /** A code typed on the card page: the room, when there is one of this card now. */
  byCode: (worldId: string, code: string) => game<{ code: string; live: boolean; worldId: string }>(`room-code/${enc(worldId)}/${enc(code)}`),
  list: (worldId: string) => call<PublicTable[]>(enc(worldId)),
  visibility: (worldId: string, code: string) => call<TableVisibility>(`${enc(worldId)}/${enc(code)}`),
  async setPublic(worldId: string, code: string, listed: boolean): Promise<{ ok: true; listed: boolean } | { ok: false; reason: string }> {
    const r = await call<{ listed: boolean }>(`${enc(worldId)}/${enc(code)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ public: listed }),
    });
    return r.ok ? { ok: true, listed: r.data.listed } : r;
  },
};
