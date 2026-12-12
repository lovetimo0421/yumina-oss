import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";
import { Users } from "lucide-react";
import type { MultiplayerSettings } from "@yumina/shared";
import { Portrait } from "./party";
import { cn } from "@/lib/utils";
import { storyRoomApi, type FriendRoom, type PublicRoom } from "./api";
import { seatRange } from "./room-logic";
import { rememberPendingTable } from "./pending-table";
import { rulesTablesApi, type PublicTable } from "./rules-tables-api";

/**
 * What the card page shows of multiplayer: that the card has it (「联机 ·
 * 2–6 人」 among its facts) and a friend's room to walk into. Play is the
 * one way in. Everything else (opening a room, the room list, a code to
 * type) is inside the game: the card's own lobby, or the platform's room
 * panel for a card that draws none.
 */

export type CardRooms = { friendRooms: FriendRoom[]; publicRooms: PublicRoom[]; tables: PublicTable[] };

const NO_ROOMS: CardRooms = { friendRooms: [], publicRooms: [], tables: [] };
const ROOMS_FRESH_MS = 15_000;
const roomsCache = new Map<string, { at: number; load: Promise<CardRooms> }>();

function loadCardRooms(worldId: string, story: boolean): Promise<CardRooms> {
  const key = `${story ? "s" : "r"}:${worldId}`;
  const hit = roomsCache.get(key);
  if (hit && Date.now() - hit.at < ROOMS_FRESH_MS) return hit.load;
  const load: Promise<CardRooms> = story
    ? Promise.all([
        storyRoomApi.friendRooms(worldId).catch(() => [] as FriendRoom[]),
        storyRoomApi.publicRooms(worldId).catch(() => [] as PublicRoom[]),
      ]).then(([friendRooms, publicRooms]) => ({
        friendRooms: Array.isArray(friendRooms) ? friendRooms : [],
        publicRooms: Array.isArray(publicRooms) ? publicRooms : [],
        tables: [],
      }))
    : Promise.all([rulesTablesApi.list(worldId), rulesTablesApi.near(worldId)]).then(([listed, near]) => {
        // Rooms the viewer is in first, then friends' (private ones too), then the listed ones.
        const seen = new Set<string>();
        const tables: PublicTable[] = [];
        const add = (list: PublicTable[]) => { for (const tb of list) if (!seen.has(tb.code)) { seen.add(tb.code); tables.push(tb); } };
        if (near.ok) { add(near.data.mine); add(near.data.friends); }
        if (listed.ok && Array.isArray(listed.data)) add(listed.data);
        return { ...NO_ROOMS, tables };
      });
  roomsCache.set(key, { at: Date.now(), load });
  return load;
}

/** Forget what was read about this card's rooms (a room was just opened, closed or joined). */
export function forgetCardRooms(worldId: string): void {
  roomsCache.delete(`s:${worldId}`);
  roomsCache.delete(`r:${worldId}`);
}

/** The card's open rooms a viewer can see: friends' and public story rooms, or (自定义) the viewer's own rooms, friends' rooms and the listed ones. */
export function useCardRooms(worldId: string | null | undefined, mp: MultiplayerSettings | null | undefined): CardRooms {
  const [rooms, setRooms] = useState<CardRooms>(NO_ROOMS);
  const enabled = !!mp?.enabled;
  const story = mp?.mode === "story";
  useEffect(() => {
    setRooms(NO_ROOMS);
    if (!worldId || !enabled) return;
    let alive = true;
    void loadCardRooms(worldId, story).then((r) => alive && setRooms(r));
    return () => {
      alive = false;
    };
  }, [worldId, enabled, story]);
  return rooms;
}

/** How many rooms are open on the card right now, as far as this viewer can see. */
export function openRoomCount(rooms: CardRooms): number {
  return new Set([...rooms.friendRooms.map((r) => r.code), ...rooms.publicRooms.map((r) => r.code), ...rooms.tables.map((tb) => `t:${tb.code}`)]).size;
}

/**
 * 「联机 · 2–6 人」 among the card page's facts (its rating, its plays): the
 * card says it can be played together, and how many rooms are open now when
 * there are any. It is a fact, not a way in. Play is the way in, and
 * multiplayer is inside the game.
 */
export function MultiplayerStat({
  mp,
  worldId,
  divider,
  className,
}: {
  mp: MultiplayerSettings | null | undefined;
  worldId?: string | null;
  /** In a row of facts: the hairline before this one. */
  divider?: boolean;
  className?: string;
}) {
  const { t } = useTranslation("common");
  const count = openRoomCount(useCardRooms(worldId, mp));
  if (!mp?.enabled) return null;
  return (
    <>
      {divider && <div className="h-3 w-px bg-white/10" aria-hidden />}
      <div className={cn("flex items-center gap-1.5 text-white/70", className)} data-multiplayer-stat="">
        <Users className="h-3.5 w-3.5" aria-hidden />
        <span>{t("storyRoom.badge", { seats: seatRange(mp) })}</span>
        {count > 0 && (
          <span className="flex items-center gap-1.5 text-emerald-300/90" data-multiplayer-open-rooms={count}>
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" aria-hidden />
            {t("storyRoom.openRooms", { count })}
          </span>
        )}
      </div>
    </>
  );
}

const apiBase = import.meta.env.VITE_API_URL || "";
const settingCache = new Map<string, MultiplayerSettings | null>();

/** The card's multiplayer setting for surfaces whose list rows do not carry it (the library). */
export function useCardMultiplayer(worldId: string | null | undefined, enabled = true): MultiplayerSettings | null {
  const [mp, setMp] = useState<MultiplayerSettings | null>(() => (worldId ? settingCache.get(worldId) ?? null : null));
  useEffect(() => {
    if (!worldId || !enabled) {
      setMp(null);
      return;
    }
    if (settingCache.has(worldId)) {
      setMp(settingCache.get(worldId) ?? null);
      return;
    }
    let alive = true;
    fetch(`${apiBase}/api/worlds/${encodeURIComponent(worldId)}?preview=true`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        const value = (body?.data?.multiplayer as MultiplayerSettings | null | undefined) ?? null;
        settingCache.set(worldId, value);
        if (alive) setMp(value);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [worldId, enabled]);
  return mp;
}

const joinLook = "group inline-flex min-h-11 min-w-0 max-w-full items-center gap-2 rounded-xl border border-[#C9A25E]/30 bg-[#C9A25E]/[0.07] py-1 pl-1.5 pr-3.5 text-left text-[13px] font-medium text-white/85 transition-colors hover:border-[#D8B26B]/70 hover:bg-[#C9A25E]/[0.12] disabled:opacity-60";

function FriendJoin({ friend, taken, max }: { friend: { name: string; image: string | null }; taken: number; max: number }) {
  const { t } = useTranslation("common");
  return (
    <>
      <Portrait src={friend.image} name={friend.name} className="h-8 w-8 shrink-0 rounded-lg" monogramClassName="text-xs" />
      <span className="min-w-0 truncate">{t("storyRoom.friendPlaying", { name: friend.name })}</span>
      <span className="shrink-0 tabular-nums text-white/45">{taken}/{max}</span>
      <span className="ml-auto shrink-0 pl-1 font-bold text-[#D8B26B] transition-colors group-hover:text-[#F3E3BF]">{t("storyRoom.join")}</span>
    </>
  );
}

/**
 * 「Ann 在玩 · 2/6 · 加入」 beside Play: walk into a friend's room on this
 * card. One friend at a time (the rest are in the game's lobby). A story room
 * goes to its join page; a room of the card's own (自定义) starts the card,
 * whose code reads the room (`api.room.pendingTable()`), like an invite.
 */
export function FriendRoomsBar({
  worldId,
  mp,
  onPlay,
  loading,
  className,
}: {
  worldId: string | null | undefined;
  mp: MultiplayerSettings | null | undefined;
  /** Starts the card: needed to join a friend's room on a 自定义 card. */
  onPlay?: () => void | Promise<void>;
  loading?: boolean;
  className?: string;
}) {
  const rooms = useCardRooms(worldId, mp);
  const story = rooms.friendRooms[0];
  const table = onPlay ? rooms.tables.find((tb) => tb.friend && tb.joinable && !tb.you) : undefined;
  if (story) {
    return (
      <Link to="/app/room/$code" params={{ code: story.code }} className={cn(joinLook, className)} data-friend-rooms="">
        <FriendJoin friend={{ name: story.hostName, image: story.hostImage }} taken={story.members} max={story.maxSeats} />
      </Link>
    );
  }
  if (!table) return null;
  return (
    <button
      type="button"
      disabled={loading}
      onClick={() => {
        if (worldId) rememberPendingTable(worldId, table.code, table.worldId, table.live ? "live" : "rules");
        void onPlay?.();
      }}
      className={cn(joinLook, className)}
      data-friend-rooms=""
      data-friend-table={table.code}
    >
      <FriendJoin friend={{ name: table.hostName, image: table.hostImage }} taken={table.seated} max={table.maxSeats} />
    </button>
  );
}
