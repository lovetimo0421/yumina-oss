// Public rules tables: a host lists their table on the card's page so
// strangers can walk in (Peach 11/24: a werewolf card faked this list with a
// leaderboard, re-submitting every 20 seconds from the host's tab). The game
// server owns the table (seats, phase); this side owns "listed", who may see
// the list, and the per-host limit.
import { createHmac } from "node:crypto";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { rulesPublicTables, user, userBlocks, worlds } from "../db/schema.js";
import { resolveImageCdn } from "./cdn-url.js";
import { canJoinAdultWorld, isAdultWorld } from "./adult-world-gate.js";
import { rulesPlayAccessSql } from "./rules-room.js";
import { normaliseMultiplayer } from "@yumina/shared";
import { friendsAmong, listFriends } from "./friends.js";

/** Tables one person may have listed at once. The game server already caps
 *  live tables per host (3); two listed is plenty for a host, and keeps one
 *  account from filling a card's page. */
export const MAX_PUBLIC_TABLES_PER_HOST = 2;
/** Listed rooms read per request (newest first). game-rt answers 50 ids a call: fetchLiveTables batches. */
const LIST_MAX = 300;
/** game-rt's /internal/rules-tables cap (game-server rules/tables-endpoint.ts MAX_IDS). */
const LIVE_IDS_PER_CALL = 50;
/** Rows returned: `limit` (a card's own lobby asks for more), default SHOW_MAX. */
const SHOW_MAX = 40;
export const SHOW_LIMIT_MAX = 200;
const CODE_RE = /^[A-Z0-9]{2,10}$/;

/** A table's key in the API: a rules table's code ("AB12"), or a live room's
 *  ("live:AB12", a realtime card's room, game-rt live/room.ts). */
export function parseRulesTableCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const upper = raw.trim().toUpperCase();
  const live = upper.startsWith("LIVE:");
  const code = upper.replace(/^(RULES|LIVE):/, "");
  return CODE_RE.test(code) ? (live ? `live:${code}` : code) : null;
}

const roomIdOf = (key: string) => (key.startsWith("live:") ? key : `rules:${key}`);

/** A table as the game server reports it (game-server rules/tables-endpoint.ts). */
export interface LiveTable {
  roomId: string;
  worldId: string;
  hostId: string;
  name: string | null;
  phase: "lobby" | "play" | "over";
  minSeats: number;
  maxSeats: number;
  /** `id` is the seat's player id; `user` the account sitting there (people only;
   *  never sent to players); `takeable`: someone not at the table could take it now. */
  seats: Array<{ id: string; ai: boolean; online: boolean; user?: string; takeable?: boolean }>;
  watchers: number;
  /** Live rooms: the host locked it (no newcomers). */
  locked?: boolean;
  /** Live rooms: newcomers must give a password. */
  password?: boolean;
  /** Live rooms: the host's small blob for listings (a room name, a mode). */
  meta?: Record<string, unknown> | null;
  /** The host lets friends walk in (好友可直接加入). */
  friends?: boolean;
  /** Accounts in the room now, seated or watching (rooms-of only). */
  here?: string[];
}

function tablesEndpoint(): string | null {
  const ws = process.env.GAME_RT_URL ?? (process.env.NODE_ENV === "production" ? null : "ws://localhost:8300/ws");
  if (!ws) return null;
  return ws.replace(/^wss:/, "https:").replace(/^ws:/, "http:").replace(/\/ws$/, "/internal/rules-tables");
}

function ticketSecret(): string {
  return process.env.GAME_TICKET_SECRET ?? (process.env.NODE_ENV === "production" ? "" : "dev-secret");
}

export function signTablesQuery(secret: string, ts: number, ids: readonly string[]): string {
  return createHmac("sha256", secret).update(`rules-tables:${ts}:${ids.join(",")}`).digest("base64url");
}

/** Live state of these tables, or null when the game server can't be asked
 *  (then nothing is pruned: a hiccup must not unlist every table). */
export async function fetchLiveTables(roomIds: readonly string[]): Promise<Map<string, LiveTable> | null> {
  const out = new Map<string, LiveTable>();
  if (roomIds.length === 0) return out;
  const endpoint = tablesEndpoint();
  const secret = ticketSecret();
  if (!endpoint || !secret) return null;
  const batches: string[][] = [];
  for (let i = 0; i < roomIds.length; i += LIVE_IDS_PER_CALL) batches.push(roomIds.slice(i, i + LIVE_IDS_PER_CALL));
  try {
    const answers = await Promise.all(batches.map(async (ids) => {
      const ts = Date.now();
      const url = `${endpoint}?${new URLSearchParams({ ids: ids.join(","), ts: String(ts), sig: signTablesQuery(secret, ts, ids) })}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
      if (!res.ok) return null;
      return ((await res.json()) as { tables?: LiveTable[] }).tables ?? [];
    }));
    // One batch unanswered: treat the whole answer as unknown, so nothing is unlisted by mistake.
    if (answers.some((a) => a === null)) return null;
    for (const t of answers.flat() as LiveTable[]) out.set(t.roomId, t);
    return out;
  } catch {
    return null;
  }
}

export interface PublicTable {
  code: string;
  hostName: string;
  hostImage: string | null;
  phase: "lobby" | "play";
  /** Seats taken (people and AI). */
  seated: number;
  minSeats: number;
  maxSeats: number;
  /** People at their seats right now. */
  online: number;
  ai: number;
  watchers: number;
  /** Seats someone could take over right now (a game in play whose rules allow it). */
  takeable: number;
  /** A free seat in the lobby, or a seat to take over in a game in play:
   *  joining sits you down. Otherwise a table in play is watched. */
  joinable: boolean;
  /** The viewer already sits here (a card's lobby offers "back to your table"). */
  you: boolean;
  createdAt: string;
  /** A realtime card's room (`live:` + code) rather than a rules table. */
  live: boolean;
  /** The card version (language) the room was opened from: join with it, so
   *  a room opened in another language of this card can be entered. */
  worldId: string;
  /** Live rooms: newcomers must give the host's password. */
  password: boolean;
  /** Live rooms: what the host's card put on the listing (a room name, a mode), or null. */
  meta: Record<string, unknown> | null;
  /** The host is a friend of the viewer (好友在玩): set by listPublicTables. */
  friend?: boolean;
}

/** Pure: one listed table as the page shows it, or null when it is gone/over. */
export function presentTable(
  row: { roomId: string; worldId: string; hostId: string; createdAt: Date },
  live: LiveTable | undefined,
  host: { name: string | null; image: string | null } | undefined,
  viewerId: string,
  /** The card's seat range: a live room has none of its own. */
  cardSeats?: { min: number; max: number },
): PublicTable | null {
  if (!live || live.worldId !== row.worldId || live.phase === "over") return null;
  const seated = live.seats.length;
  const isLive = row.roomId.startsWith("live:");
  if (isLive) {
    // A live room: anyone may walk in while the host keeps it open and there
    // is room; the card decides what a newcomer mid-game does.
    const max = cardSeats?.max ?? live.maxSeats;
    const you = live.seats.some((s) => s.user === viewerId);
    // Locked or full: nobody new gets in, so it isn't shown to strangers.
    if ((live.locked || seated >= max) && !you) return null;
    return {
      code: row.roomId.slice("live:".length),
      hostName: host?.name ?? "",
      hostImage: host?.image ? resolveImageCdn(host.image) : null,
      phase: live.phase,
      seated, minSeats: cardSeats?.min ?? live.minSeats, maxSeats: max,
      online: seated, ai: 0, watchers: 0, takeable: 0,
      joinable: !live.locked && seated < max,
      you,
      createdAt: row.createdAt.toISOString(),
      live: true,
      worldId: row.worldId,
      password: live.password === true,
      meta: live.meta && typeof live.meta === "object" && !Array.isArray(live.meta) ? live.meta : null,
    };
  }
  const takeable = live.phase === "play" ? live.seats.filter((s) => s.takeable).length : 0;
  return {
    code: row.roomId.slice("rules:".length),
    hostName: host?.name ?? "",
    hostImage: host?.image ? resolveImageCdn(host.image) : null,
    phase: live.phase,
    seated,
    minSeats: live.minSeats,
    maxSeats: live.maxSeats,
    online: live.seats.filter((s) => s.online).length,
    ai: live.seats.filter((s) => s.ai).length,
    watchers: live.watchers,
    takeable,
    joinable: (live.phase === "lobby" && seated < live.maxSeats) || takeable > 0,
    you: live.seats.some((s) => !s.ai && s.user === viewerId),
    createdAt: row.createdAt.toISOString(),
    live: false,
    worldId: row.worldId,
    password: false,
    meta: null,
  };
}

/** Lobby tables with room first (fullest first: they start soonest), then games to watch. */
export function sortTables(list: PublicTable[]): PublicTable[] {
  return list.sort((a, b) => Number(b.joinable) - Number(a.joinable) || b.online - a.online || b.seated - a.seated || a.createdAt.localeCompare(b.createdAt));
}

type ListRefusal = { error: "not-found" | "unavailable" | "adult-gate"; status: 403 | 404 };

/** The card's listed tables a viewer may see: only on a published card they
 *  can play, past the adult gate, never a host they blocked or who blocked them. */
export async function listPublicTables(viewerId: string, worldId: string, opts: { limit?: number } = {}): Promise<PublicTable[] | ListRefusal> {
  const [world] = await db.select({
    status: worlds.status, ageRating: worlds.ageRating, isNsfw: worlds.isNsfw,
    multiplayer: sql<unknown>`${worlds.schema} #> '{settings,multiplayer}'`,
    mayPlay: rulesPlayAccessSql(viewerId),
    languageGroupId: worlds.languageGroupId,
  }).from(worlds).where(eq(worlds.id, worldId)).limit(1);
  // Any custom (自定义) multiplayer card: a rules table, or a realtime card's live rooms.
  const mp = normaliseMultiplayer(world?.multiplayer);
  if (!world || !mp || mp.mode !== "rules") return { error: "not-found", status: 404 };
  if (world.status !== "published" || !world.mayPlay) return [];
  let adultOk: boolean | null = null;
  const passesAdultGate = async () => {
    if (adultOk === null) {
      const [account] = await db.select({ birthYear: user.birthYear, preferences: user.preferences, limitedContentOnly: user.limitedContentOnly })
        .from(user).where(eq(user.id, viewerId)).limit(1);
      adultOk = !!account && canJoinAdultWorld(account).ok;
    }
    return adultOk;
  };
  if (isAdultWorld(world) && !(await passesAdultGate())) return [];
  // Live rooms of every published language version of this card share one list
  // (the ticket lets a player into another version's room: routes/game.ts
  // roomWorldId). Rules tables stay per version: each runs its own rules file.
  // A sibling passes the same checks as this card: the viewer may play it and clears its adult gate.
  const siblingRows = world.languageGroupId
    ? await db.select({ id: worlds.id, ageRating: worlds.ageRating, isNsfw: worlds.isNsfw, mayPlay: rulesPlayAccessSql(viewerId) }).from(worlds)
        .where(and(eq(worlds.languageGroupId, world.languageGroupId), eq(worlds.status, "published")))
    : [];
  const siblings: string[] = [];
  for (const w of siblingRows) {
    if (w.id === worldId || !w.mayPlay) continue;
    if (isAdultWorld(w) && !(await passesAdultGate())) continue;
    siblings.push(w.id);
  }
  const rows = await db.select().from(rulesPublicTables)
    .where(siblings.length
      ? sql`${rulesPublicTables.worldId} = ${worldId} OR (${inArray(rulesPublicTables.worldId, siblings)} AND ${rulesPublicTables.roomId} LIKE 'live:%')`
      : eq(rulesPublicTables.worldId, worldId))
    // Newest first: with many listed, a room opened just now is always read.
    .orderBy(desc(rulesPublicTables.createdAt)).limit(LIST_MAX);
  if (rows.length === 0) return [];
  const live = await fetchLiveTables(rows.map((r) => r.roomId));
  if (!live) return [];
  // Tables that closed or finished since they were listed leave the list. A
  // table whose host left and passed it on stays listed, under its new host.
  const gone = rows.filter((r) => { const t = live.get(r.roomId); return !t || t.phase === "over" || t.worldId !== r.worldId; });
  if (gone.length) await db.delete(rulesPublicTables).where(inArray(rulesPublicTables.roomId, gone.map((r) => r.roomId)));
  const kept = rows.filter((r) => !gone.includes(r));
  for (const row of kept) {
    const now = live.get(row.roomId)!.hostId;
    if (now === row.hostId) continue;
    await db.update(rulesPublicTables).set({ hostId: now }).where(eq(rulesPublicTables.roomId, row.roomId));
    row.hostId = now;
  }
  const hosts = kept.length
    ? await db.select({ id: user.id, name: user.name, image: user.image }).from(user).where(inArray(user.id, [...new Set(kept.map((r) => r.hostId))]))
    : [];
  const hostById = new Map(hosts.map((h) => [h.id, h]));
  // Blocks either way with anyone at a table hide it: one query for every table.
  const peopleOf = (row: (typeof kept)[number]) => [row.hostId, ...live.get(row.roomId)!.seats.map((s) => s.user)].filter((id): id is string => !!id && id !== viewerId);
  const everyone = [...new Set(kept.flatMap(peopleOf))];
  const blockRows = everyone.length
    ? await db.select({ blockerId: userBlocks.blockerId, blockedId: userBlocks.blockedId }).from(userBlocks).where(or(
        and(eq(userBlocks.blockerId, viewerId), inArray(userBlocks.blockedId, everyone)),
        and(eq(userBlocks.blockedId, viewerId), inArray(userBlocks.blockerId, everyone)),
      ))
    : [];
  const blocked = new Set(blockRows.map((b) => (b.blockerId === viewerId ? b.blockedId : b.blockerId)));
  // 好友在玩: a listed room whose host is the viewer's friend.
  const friendIds = await friendsAmong(viewerId, kept.map((r) => r.hostId));
  const out: PublicTable[] = [];
  for (const row of kept) {
    const table = presentTable(row, live.get(row.roomId), hostById.get(row.hostId), viewerId, { min: mp.minSeats, max: mp.maxSeats });
    if (!table) continue;
    if (peopleOf(row).some((id) => blocked.has(id))) continue;
    out.push({ ...table, friend: friendIds.has(row.hostId) });
  }
  const limit = Math.max(1, Math.min(SHOW_LIMIT_MAX, Math.floor(opts.limit ?? SHOW_MAX)));
  return sortTables(out).slice(0, limit);
}

export type TableVisibility = { listed: boolean; host: boolean; canList: boolean };

/** What the invite sheet shows the host: is this table listed, may it be. */
export async function tableVisibility(userId: string, worldId: string, code: string): Promise<TableVisibility> {
  const roomId = roomIdOf(code);
  const [[row], [world], live] = await Promise.all([
    db.select().from(rulesPublicTables).where(eq(rulesPublicTables.roomId, roomId)).limit(1),
    db.select({ status: worlds.status }).from(worlds).where(eq(worlds.id, worldId)).limit(1),
    fetchLiveTables([roomId]),
  ]);
  const table = live?.get(roomId);
  const host = !!table && table.hostId === userId && table.worldId === worldId;
  return { listed: !!row && row.worldId === worldId, host, canList: host && world?.status === "published" && table!.phase !== "over" };
}

export type SetPublicResult =
  | { ok: true; listed: boolean }
  | { ok: false; error: "not-host" | "card-not-published" | "table-over" | "too-many-public-tables" | "game-unavailable"; status: 403 | 409 | 429 | 503 };

/** The host lists or unlists their table. Only the host the game server
 *  names, only on a published card, at most MAX_PUBLIC_TABLES_PER_HOST. */
export async function setTablePublic(userId: string, worldId: string, code: string, listed: boolean): Promise<SetPublicResult> {
  const roomId = roomIdOf(code);
  if (!listed) {
    // The host who listed it, or whoever hosts it now (a host who left passes
    // the table, and its listing, on).
    const removed = await db.execute(sql`DELETE FROM rules_public_tables WHERE room_id = ${roomId} AND host_id = ${userId} RETURNING 1`);
    if (removed.rows.length === 0) {
      const live = (await fetchLiveTables([roomId]))?.get(roomId);
      if (live && live.hostId === userId) await db.delete(rulesPublicTables).where(eq(rulesPublicTables.roomId, roomId));
    }
    return { ok: true, listed: false };
  }
  const [world] = await db.select({ status: worlds.status }).from(worlds).where(eq(worlds.id, worldId)).limit(1);
  if (world?.status !== "published") return { ok: false, error: "card-not-published", status: 409 };
  const mine = await db.select({ roomId: rulesPublicTables.roomId }).from(rulesPublicTables).where(eq(rulesPublicTables.hostId, userId));
  const live = await fetchLiveTables([...new Set([roomId, ...mine.map((r) => r.roomId)])]);
  if (!live) return { ok: false, error: "game-unavailable", status: 503 };
  const table = live.get(roomId);
  if (!table || table.hostId !== userId || table.worldId !== worldId) return { ok: false, error: "not-host", status: 403 };
  if (table.phase === "over") return { ok: false, error: "table-over", status: 409 };
  // Listings of tables that have since closed don't count against the limit.
  const stale = mine.filter((r) => r.roomId !== roomId && (!live.get(r.roomId) || live.get(r.roomId)!.phase === "over"));
  if (stale.length) await db.delete(rulesPublicTables).where(inArray(rulesPublicTables.roomId, stale.map((r) => r.roomId)));
  const others = mine.filter((r) => r.roomId !== roomId && !stale.includes(r)).length;
  if (others >= MAX_PUBLIC_TABLES_PER_HOST) return { ok: false, error: "too-many-public-tables", status: 429 };
  // A code a closed table listed before belongs to this table now.
  await db.insert(rulesPublicTables).values({ roomId, worldId, hostId: userId })
    .onConflictDoUpdate({ target: rulesPublicTables.roomId, set: { worldId, hostId: userId, createdAt: new Date() } });
  return { ok: true, listed: true };
}

function roomsOfEndpoint(): string | null {
  const tables = tablesEndpoint();
  return tables ? tables.replace(/\/internal\/rules-tables$/, "/internal/rooms-of") : null;
}

export function signRoomsOfQuery(secret: string, ts: number, users: readonly string[], worldIds: readonly string[]): string {
  return createHmac("sha256", secret).update(`rooms-of:${ts}:${users.join(",")}:${worldIds.join(",")}`).digest("base64url");
}

/** The rules tables and live rooms of these cards where any of these accounts
 *  is now (game-server rules/tables-endpoint.ts handleRoomsOf), or null when
 *  the game server can't be asked. */
export async function fetchRoomsOf(users: readonly string[], worldIds: readonly string[]): Promise<LiveTable[] | null> {
  const endpoint = roomsOfEndpoint();
  const secret = ticketSecret();
  if (!endpoint || !secret || !users.length || !worldIds.length) return null;
  const ts = Date.now();
  const u = users.slice(0, 300);
  const w = worldIds.slice(0, 20);
  try {
    const url = `${endpoint}?${new URLSearchParams({ users: u.join(","), worlds: w.join(","), ts: String(ts), sig: signRoomsOfQuery(secret, ts, u, w) })}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    return ((await res.json()) as { tables?: LiveTable[] }).tables ?? [];
  } catch {
    return null;
  }
}

/** This card and its language versions: rooms of any of them belong on its page. */
async function cardVersions(worldId: string): Promise<string[]> {
  const [world] = await db.select({ group: worlds.languageGroupId }).from(worlds).where(eq(worlds.id, worldId)).limit(1);
  if (!world) return [];
  if (!world.group) return [worldId];
  const rows = await db.select({ id: worlds.id }).from(worlds).where(eq(worlds.languageGroupId, world.group)).limit(19);
  return [worldId, ...rows.map((r) => r.id).filter((id) => id !== worldId)];
}

export interface NearbyTables {
  /** Rooms the viewer is in now (back to your room). */
  mine: PublicTable[];
  /** Friends' rooms the viewer may walk into: the host is a friend and lets friends in (好友在玩). */
  friends: PublicTable[];
}

/** The card page's 你的房间 and 好友在玩 for a 自定义 card: asks the game
 *  server where the viewer and their friends are, private rooms included. */
export async function nearbyTables(viewerId: string, worldId: string): Promise<NearbyTables> {
  const none: NearbyTables = { mine: [], friends: [] };
  const [world] = await db.select({
    status: worlds.status, ageRating: worlds.ageRating, isNsfw: worlds.isNsfw,
    multiplayer: sql<unknown>`${worlds.schema} #> '{settings,multiplayer}'`,
    mayPlay: rulesPlayAccessSql(viewerId),
  }).from(worlds).where(eq(worlds.id, worldId)).limit(1);
  const mp = normaliseMultiplayer(world?.multiplayer);
  if (!world || !mp || mp.mode !== "rules") return none;
  const versions = await cardVersions(worldId);
  // Friends' rooms only where the viewer could play anyway (published, access, adult gate).
  let mayJoinFriends = world.status === "published" && !!world.mayPlay;
  if (mayJoinFriends && isAdultWorld(world)) {
    const [account] = await db.select({ birthYear: user.birthYear, preferences: user.preferences, limitedContentOnly: user.limitedContentOnly })
      .from(user).where(eq(user.id, viewerId)).limit(1);
    mayJoinFriends = !!account && canJoinAdultWorld(account).ok;
  }
  const friendIds = mayJoinFriends ? (await listFriends(viewerId, 299)).map((f) => f.id) : [];
  const rooms = await fetchRoomsOf([viewerId, ...friendIds], versions);
  if (!rooms?.length) return none;
  const friendSet = new Set(friendIds);
  const mineRooms = rooms.filter((t) => t.here?.includes(viewerId) || t.seats.some((s) => s.user === viewerId));
  const friendRooms = rooms.filter((t) => !mineRooms.includes(t) && t.friends === true && friendSet.has(t.hostId) && t.phase !== "over");
  const everyone = [...new Set(friendRooms.flatMap((t) => [t.hostId, ...(t.here ?? [])]))].filter((id) => id !== viewerId);
  const blockRows = everyone.length
    ? await db.select({ blockerId: userBlocks.blockerId, blockedId: userBlocks.blockedId }).from(userBlocks).where(or(
        and(eq(userBlocks.blockerId, viewerId), inArray(userBlocks.blockedId, everyone)),
        and(eq(userBlocks.blockedId, viewerId), inArray(userBlocks.blockerId, everyone)),
      ))
    : [];
  const blocked = new Set(blockRows.map((b) => (b.blockerId === viewerId ? b.blockedId : b.blockerId)));
  const hostIds = [...new Set([...mineRooms, ...friendRooms].map((t) => t.hostId))];
  const hosts = hostIds.length ? await db.select({ id: user.id, name: user.name, image: user.image }).from(user).where(inArray(user.id, hostIds)) : [];
  const hostById = new Map(hosts.map((h) => [h.id, h]));
  const present = (t: LiveTable) =>
    presentTable({ roomId: t.roomId, worldId: t.worldId, hostId: t.hostId, createdAt: new Date() }, t, hostById.get(t.hostId), viewerId, { min: mp.minSeats, max: mp.maxSeats });
  const mine = mineRooms.map(present).filter((t): t is PublicTable => !!t).map((t) => ({ ...t, you: true }));
  const friends = friendRooms
    .filter((t) => ![t.hostId, ...(t.here ?? [])].some((id) => blocked.has(id)))
    .map(present)
    .filter((t): t is PublicTable => !!t && t.joinable)
    .map((t) => ({ ...t, friend: true }));
  return { mine: mine.slice(0, 3), friends: sortTables(friends).slice(0, 6) };
}

/** A room code typed on the card page: is there such a room of this card now? */
export async function findTableByCode(worldId: string, code: string): Promise<{ code: string; live: boolean; worldId: string } | null> {
  const bare = code.replace(/^(rules|live):/i, "").toUpperCase();
  if (!CODE_RE.test(bare)) return null;
  const versions = await cardVersions(worldId);
  const live = await fetchLiveTables([`rules:${bare}`, `live:${bare}`]);
  if (!live) return null;
  for (const t of live.values()) {
    if (!versions.includes(t.worldId) || t.phase === "over") continue;
    return { code: bare, live: t.roomId.startsWith("live:"), worldId: t.worldId };
  }
  return null;
}
