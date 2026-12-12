import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "@tanstack/react-router";
import { Loader2, Lock, Users } from "lucide-react";
import type { MultiplayerSettings } from "@yumina/shared";
import { absoluteImageUrl } from "@/lib/asset-url";
import { cn } from "@/lib/utils";
import { storyRoomApi, type FriendRoom, type PublicRoom } from "./api";
import { Portrait } from "./party";
import { seatRange } from "./room-logic";
import { requestRoomOnNextPlay } from "./room-store";
import { rememberPendingHost, rememberPendingTable } from "./pending-table";
import { rulesTablesApi, type PublicTable } from "./rules-tables-api";
import { useCardRooms } from "./card-entry";

/**
 * The card page's 联机 tab, the one place to find and open rooms: what kind
 * of game it is and how many it seats, 开房间 (a story room, or a room of a
 * custom card's game), friends' rooms, public rooms to walk into, who a
 * player can be, and the AI seats. Inside the game there is only the room
 * the player is in.
 */

/** Open public rooms on this card with a free seat, most people online first. */
function usePublicRooms(worldId: string | null | undefined, enabled: boolean): PublicRoom[] {
  const [rooms, setRooms] = useState<PublicRoom[]>([]);
  useEffect(() => {
    setRooms([]);
    if (!worldId || !enabled) return;
    let alive = true;
    storyRoomApi
      .publicRooms(worldId)
      .then((list) => {
        if (alive && Array.isArray(list)) setRooms(list);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [worldId, enabled]);
  return rooms;
}

/** One room of a 自定义 card: its host (or name), seats, and what a tap does. */
function TableRow({ tb, disabled, onSit, friend }: { tb: PublicTable; disabled?: boolean; onSit: () => void; friend?: boolean }) {
  const { t } = useTranslation("common");
  // A live room's host may name it (api.room.sendCommand("meta", { data: { name } })).
  const tableName = typeof tb.meta?.name === "string" && tb.meta.name.trim() ? tb.meta.name.trim().slice(0, 40) : null;
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onSit}
      data-public-table={tb.code}
      className="group flex items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-3 text-left transition-colors hover:border-[#C9A25E]/50 hover:bg-[#C9A25E]/[0.06] disabled:opacity-50"
    >
      <Portrait src={tb.hostImage} name={tb.hostName} className="h-11 w-11 shrink-0 rounded-xl" monogramClassName="text-sm" />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-center gap-1.5 text-sm font-semibold text-foreground">
          {tb.password && <Lock className="h-3.5 w-3.5 shrink-0 text-[#D8B26B]" aria-label={t("storyRoom.tab.passwordRoom")} />}
          <span className="truncate">{tableName ?? (tb.you ? `${t("storyRoom.roomCode")} ${tb.code}` : friend ? t("storyRoom.friendPlaying", { name: tb.hostName }) : t("storyRoom.roomOf", { name: tb.hostName }))}</span>
          {tableName && <span className="shrink-0 truncate text-xs font-normal text-muted-foreground">· {tb.you ? tb.code : tb.hostName}</span>}
        </span>
        <span className="flex items-center gap-1" aria-label={`${tb.seated}/${tb.maxSeats}`}>
          {Array.from({ length: Math.min(tb.maxSeats, 12) }, (_, i) => (
            <span key={i} className={cn("h-1.5 w-2.5 rounded-full", i < tb.seated ? "bg-[#C9A25E]" : "bg-white/15")} />
          ))}
          <span className="pl-1 text-xs tabular-nums text-muted-foreground">
            {tb.seated}/{tb.maxSeats}
            {tb.phase === "play" && <> · {t("storyRoom.tab.inPlay")}</>}
          </span>
        </span>
      </span>
      <span
        className={cn(
          "shrink-0 rounded-xl px-3.5 py-2 text-xs font-bold transition-colors",
          tb.joinable || tb.you ? "bg-white/[0.08] text-foreground group-hover:bg-[#C9A25E] group-hover:text-[#1A1A22]" : "text-muted-foreground group-hover:text-foreground",
        )}
      >
        {tb.you ? t("storyRoom.tab.backToRoom") : tb.joinable && (tb.phase === "lobby" || tb.live) ? t("storyRoom.join") : tb.joinable ? t("storyRoom.tab.takeSeat") : t("storyRoom.tab.watch")}
      </span>
    </button>
  );
}

/** A room code from a friend: typed here, straight into that room. */
function RoomCodeBox({ story, worldId, onSit }: { story: boolean; worldId: string; onSit: (tb: { code: string; worldId: string; live: boolean }) => void }) {
  const { t } = useTranslation("common");
  const navigate = useNavigate();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [miss, setMiss] = useState(false);
  const clean = code.replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 10);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (clean.length < 2 || busy) return;
    if (story) {
      void navigate({ to: "/app/room/$code", params: { code: clean } });
      return;
    }
    setBusy(true);
    setMiss(false);
    const r = await rulesTablesApi.byCode(worldId, clean);
    setBusy(false);
    if (r.ok) onSit(r.data);
    else setMiss(true);
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-1.5" data-room-code-box="">
      <div className="flex gap-2">
        <input
          value={code}
          onChange={(e) => { setCode(e.target.value); setMiss(false); }}
          placeholder={t("storyRoom.tab.codePlaceholder")}
          aria-label={t("storyRoom.roomCode")}
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          maxLength={16}
          className="h-10 min-w-0 flex-1 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 text-sm uppercase tracking-[0.18em] text-foreground placeholder:normal-case placeholder:tracking-normal placeholder:text-muted-foreground focus:border-[#C9A25E]/60 focus:outline-none"
        />
        <button
          type="submit"
          disabled={clean.length < 2 || busy}
          className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-white/[0.08] px-4 text-sm font-bold text-foreground transition-colors hover:bg-[#C9A25E] hover:text-[#1A1A22] disabled:opacity-40 disabled:hover:bg-white/[0.08] disabled:hover:text-foreground"
        >
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          {t("storyRoom.join")}
        </button>
      </div>
      {miss && <p className="px-1 text-xs text-rose-300">{t("storyRoom.tab.noSuchRoom")}</p>}
    </form>
  );
}

export function MultiplayerTab({
  mp,
  cover,
  worldId,
  friendRooms,
  onPlay,
  loading,
}: {
  mp: MultiplayerSettings;
  cover: string | null | undefined;
  /** The card, for its public rooms (story mode only). */
  worldId?: string | null;
  friendRooms: readonly FriendRoom[];
  onPlay: () => void | Promise<void>;
  loading?: boolean;
}) {
  const { t } = useTranslation("common");
  const story = mp.mode === "story";
  const coverUrl = absoluteImageUrl(cover ?? null);
  const roles = story ? mp.roles : [];
  // AI seats: a turn-based game's (the server plays them) or a realtime game's (its bot()).
  const aiNames = !story && (mp.rulesFile || mp.realtimeFile) ? mp.ai.names : [];
  const publicRooms = usePublicRooms(worldId, story);
  // Rules tables and realtime cards' live rooms alike: the viewer's own, friends' (private ones too), the listed ones.
  const cardTables = useCardRooms(worldId, story ? null : mp).tables;
  const myTables = cardTables.filter((tb) => tb.you);
  const friendTables = cardTables.filter((tb) => !tb.you && tb.friend && tb.joinable);
  const publicTables = cardTables.filter((tb) => !myTables.includes(tb) && !friendTables.includes(tb));
  // Many listed: six first, the rest one tap away (scrolling inside the box).
  const [allTables, setAllTables] = useState(false);
  const friendCodes = new Set(friendRooms.map((r) => r.code));
  const strangers = publicRooms.filter((r) => !friendCodes.has(r.code));
  const start = (opts?: { public?: boolean }) => {
    if (story) requestRoomOnNextPlay(opts);
    else rememberPendingHost(worldId);
    void onPlay();
  };
  // A listed table: the card's own UI finds the code with api.room.pendingTable(), like an invite link.
  const sitAt = (tb: Pick<PublicTable, "code" | "worldId" | "live">) => {
    if (worldId) rememberPendingTable(worldId, tb.code, tb.worldId, tb.live ? "live" : "rules");
    void onPlay();
  };
  // Quick join never lands in a room that asks for a password.
  const firstOpen = publicTables.find((tb) => tb.joinable && !tb.you && !tb.password);

  return (
    <div className="flex flex-col gap-6" data-multiplayer-tab="">
      {/* The table: what kind, how many, and the one button. */}
      <div className="relative overflow-hidden rounded-2xl border border-white/10 bg-[#141418]">
        {coverUrl && (
          <>
            <img src={coverUrl} alt="" aria-hidden className="absolute inset-0 h-full w-full scale-110 object-cover opacity-30 blur-[2px]" />
            <div className="absolute inset-0 bg-gradient-to-r from-[#141418] via-[#141418]/85 to-[#141418]/50" />
          </>
        )}
        <div className="relative flex flex-wrap items-center gap-x-6 gap-y-4 p-5 sm:p-6">
          <div className="min-w-0 flex-1">
            <h3 className="font-serif text-xl font-black leading-tight text-[#FFF5D6]">
              {story ? t("storyRoom.tab.modeStory") : t("storyRoom.tab.modeRules")}
            </h3>
            <div className="mt-1 text-sm tabular-nums text-white/60">{seatRange(mp)} {t("storyRoom.tab.people")}</div>
          </div>
          <div className="flex w-full flex-col gap-2 sm:w-auto">
            <button
              type="button"
              disabled={loading}
              onClick={() => start()}
              data-multiplayer-open=""
              className="inline-flex min-h-[2.75rem] w-full items-center justify-center gap-2 rounded-xl bg-[#C9A25E] px-6 text-[15px] font-bold text-[#1A1A22] transition-colors hover:bg-[#D8B26B] disabled:opacity-50 sm:w-auto"
            >
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Users className="h-4 w-4" />}
              {t("storyRoom.openRoom")}
            </button>
            {story && worldId && (
              <button
                type="button"
                disabled={loading}
                onClick={() => start({ public: true })}
                data-multiplayer-open-public=""
                className="inline-flex min-h-[2.5rem] w-full items-center justify-center rounded-xl border border-white/15 px-6 text-sm font-semibold text-white/85 transition-colors hover:border-[#C9A25E]/60 hover:text-white disabled:opacity-50 sm:w-auto"
              >
                {t("storyRoom.tab.openPublic")}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* The rooms the viewer is in: straight back */}
      {myTables.length > 0 && (
        <section className="flex flex-col gap-2.5" data-my-tables="">
          <h4 className="text-sm font-semibold text-foreground">{t("storyRoom.tab.yours")}</h4>
          <div className="grid gap-2 sm:grid-cols-2">
            {myTables.map((tb) => <TableRow key={tb.code} tb={tb} disabled={loading} onSit={() => sitAt(tb)} />)}
          </div>
        </section>
      )}

      {/* Friends already playing */}
      {(friendRooms.length > 0 || friendTables.length > 0) && (
        <section className="flex flex-col gap-2.5">
          <h4 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <span className="h-2 w-2 rounded-full bg-emerald-400" />
            {t("storyRoom.tab.friendsPlaying")}
          </h4>
          <div className="grid gap-2 sm:grid-cols-2">
            {friendRooms.slice(0, 4).map((r) => {
              const people = [{ name: r.hostName, image: r.hostImage }, ...(r.friends ?? []).filter((f) => f.name !== r.hostName)];
              return (
                <Link
                  key={r.code}
                  to="/app/room/$code"
                  params={{ code: r.code }}
                  className="group flex items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-3 transition-colors hover:border-[#C9A25E]/50 hover:bg-[#C9A25E]/[0.06]"
                >
                  <span className="flex shrink-0 -space-x-3">
                    {people.slice(0, 3).map((p, i) => (
                      <Portrait key={i} src={p.image} name={p.name} className="h-11 w-11 rounded-xl border-2 border-[#1A1A1F]" monogramClassName="text-sm" />
                    ))}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="truncate text-sm font-semibold text-foreground">{t("storyRoom.friendPlaying", { name: r.hostName })}</span>
                    <span className="flex items-center gap-1" aria-label={`${r.members}/${r.maxSeats}`}>
                      {Array.from({ length: Math.min(r.maxSeats, 8) }, (_, i) => (
                        <span key={i} className={cn("h-1.5 w-3 rounded-full", i < r.members ? "bg-[#C9A25E]" : "bg-white/15")} />
                      ))}
                      <span className="pl-1 text-xs tabular-nums text-muted-foreground">{r.members}/{r.maxSeats}</span>
                    </span>
                  </span>
                  <span className="shrink-0 rounded-xl bg-[#C9A25E] px-3.5 py-2 text-xs font-bold text-[#1A1A22] transition-colors group-hover:bg-[#D8B26B]">
                    {t("storyRoom.join")}
                  </span>
                </Link>
              );
            })}
            {friendTables.slice(0, 4).map((tb) => <TableRow key={tb.code} tb={tb} friend disabled={loading} onSit={() => sitAt(tb)} />)}
          </div>
        </section>
      )}

      {/* A code from a friend */}
      {worldId && <RoomCodeBox story={story} worldId={worldId} onSit={sitAt} />}

      {/* Public rooms: anyone can walk in (each pays their share, unless the host treats) */}
      {strangers.length > 0 && (
        <section className="flex flex-col gap-2.5" data-public-rooms="">
          <div className="flex items-baseline justify-between gap-3">
            <h4 className="text-sm font-semibold text-foreground">{t("storyRoom.tab.publicRooms")}</h4>
            <Link
              to="/app/room/$code"
              params={{ code: strangers[0]!.code }}
              data-public-quick-join=""
              className="text-xs font-semibold text-[#D8B26B] transition-colors hover:text-[#F0C674]"
            >
              {t("storyRoom.tab.quickJoin")}
            </Link>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {strangers.slice(0, 6).map((r) => (
              <Link
                key={r.code}
                to="/app/room/$code"
                params={{ code: r.code }}
                className="group flex items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-3 transition-colors hover:border-[#C9A25E]/50 hover:bg-[#C9A25E]/[0.06]"
              >
                <span className="flex shrink-0 -space-x-3">
                  {r.people.slice(0, 3).map((p, i) => (
                    <Portrait key={i} src={p.image} name={p.name} className="h-11 w-11 rounded-xl border-2 border-[#1A1A1F]" monogramClassName="text-sm" />
                  ))}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="truncate text-sm font-semibold text-foreground">{t("storyRoom.tab.publicHost", { name: r.hostName })}</span>
                  <span className="flex items-center gap-1.5 text-xs tabular-nums text-muted-foreground">
                    {r.online > 0 && <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />}
                    {r.members}/{r.maxSeats}
                    <span aria-hidden>·</span>
                    {r.costMode === "split" ? t("storyRoom.costSplit") : t("storyRoom.costHost")}
                  </span>
                </span>
                <span className="shrink-0 rounded-xl bg-white/[0.08] px-3.5 py-2 text-xs font-bold text-foreground transition-colors group-hover:bg-[#C9A25E] group-hover:text-[#1A1A22]">
                  {t("storyRoom.join")}
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Public tables (rules): a host listed theirs; sitting down goes through the card's own lobby */}
      {publicTables.length > 0 && (
        <section className="flex flex-col gap-2.5" data-public-tables="">
          <div className="flex items-baseline justify-between gap-3">
            <h4 className="text-sm font-semibold text-foreground">{t("storyRoom.tab.publicRooms")}</h4>
            {firstOpen && (
              <button
                type="button"
                disabled={loading}
                onClick={() => sitAt(firstOpen)}
                data-public-table-quick-join=""
                className="text-xs font-semibold text-[#D8B26B] transition-colors hover:text-[#F0C674] disabled:opacity-50"
              >
                {t("storyRoom.tab.quickJoin")}
              </button>
            )}
          </div>
          <div className={cn("grid gap-2 sm:grid-cols-2", allTables && "max-h-[420px] overflow-y-auto overscroll-contain pr-1")}>
            {(allTables ? publicTables : publicTables.slice(0, 6)).map((tb) => (
              <TableRow key={tb.code} tb={tb} disabled={loading} onSit={() => sitAt(tb)} />
            ))}
          </div>
          {publicTables.length > 6 && (
            <button type="button" onClick={() => setAllTables((v) => !v)} data-public-tables-all="" className="self-start text-xs font-semibold text-[#D8B26B] transition-colors hover:text-[#F0C674]">
              {allTables ? t("storyRoom.tab.fewerTables") : t("storyRoom.tab.allTables", { count: publicTables.length })}
            </button>
          )}
        </section>
      )}

      {/* Who you can be */}
      {roles.length > 0 && (
        <section className="flex flex-col gap-2.5">
          <h4 className="flex items-baseline gap-2 text-sm font-semibold text-foreground">
            {t("storyRoom.tab.roles")}
            {mp.rolesRequired && <span className="text-xs font-normal text-muted-foreground">{t("storyRoom.tab.rolesRequired")}</span>}
          </h4>
          <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-5">
            {roles.map((role) => (
              <div key={role.id} className="relative flex aspect-[3/4] flex-col justify-end overflow-hidden rounded-2xl border border-white/10" data-mp-role={role.id}>
                <Portrait src={role.image ?? null} name={role.name} seed={role.id} className="absolute inset-0 h-full w-full" monogramClassName="text-4xl opacity-80" />
                <span className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/25 to-transparent" />
                <span className="relative flex flex-col gap-0.5 p-2.5">
                  <span className="truncate text-sm font-bold text-white">{role.name}</span>
                  {role.note && <span className="line-clamp-2 text-[11px] leading-snug text-white/70">{role.note}</span>}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Who fills the empty seats */}
      {aiNames.length > 0 && (
        <section className="flex flex-col gap-2.5">
          <h4 className="text-sm font-semibold text-foreground">{t("storyRoom.tab.aiSeats")}</h4>
          <div className="flex flex-wrap gap-2">
            {aiNames.map((name) => (
              <span key={name} className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.03] py-1 pl-1 pr-3 text-sm text-foreground/85">
                <Portrait name={name} className="h-7 w-7 rounded-full" monogramClassName="text-xs" />
                {name}
              </span>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
