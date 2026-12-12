/**
 * The platform's room for a 自定义 game whose 联机 setting names its game file
 * and whose code opens no room itself (room-logic platformGame). The card
 * draws only the game; this draws everything around it, the same for every
 * such card:
 *
 *   before a room   开房间 · the card's public rooms · a room code
 *   in the room     who is in, AI seats (host), invite, public, 开始 (host)
 *   playing         a small pill: the code, invite, leave
 *   over            who won, 再来一局 (host), leave
 *
 * It joins through the renderer's own room.join (one connection per card,
 * the same password prompt, billing and 自己测 wiring a card's join gets) and
 * tells the card's sandbox which seat it holds ("platform-joined"), so the
 * card's api.room.realtime / onFrame work as if the card had joined.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bot, Globe, Loader2, LogOut, Plus, RotateCcw, UserCheck, UserPlus, Users, X } from "lucide-react";
import { RT_EVENT } from "@yumina/shared";
import { absoluteImageUrl } from "@/lib/asset-url";
import { cn } from "@/lib/utils";
import { Portrait } from "./party";
import { seatRange, type PlatformGame } from "./room-logic";
import { takePendingHost, takePendingTable } from "./pending-table";
import { selfTestSeat } from "./self-test";
import { forgetCardRooms } from "./card-entry";
import { confirmAction } from "@/components/ui/global-confirm-dialog";

type Frame = Record<string, unknown>;
type Call = (method: string, args: unknown[]) => unknown;

/** 联机 in the chat's menu asks the lobby to show itself (room-store openRoomEntry). */
export const GAME_LOBBY_OPEN_EVENT = "yumina:game-lobby-open";

const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function newCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (b) => CODE_CHARS[b % CODE_CHARS.length]).join("");
}

interface Seat { id: string; name: string; ai: boolean; online: boolean }
type Stage = "pick" | "joining" | "room" | "playing" | "over";
interface Over { result: unknown; reason?: string }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The room as one shape, whichever kind it is. */
function seatsOf(kind: PlatformGame["kind"], snap: Frame | null, liveAi: string[]): Seat[] {
  if (!snap) return [];
  if (kind === "turns") {
    const seats = Array.isArray(snap.seats) ? snap.seats : [];
    return seats.filter(isObj).map((s) => ({ id: String(s.id), name: String(s.name ?? ""), ai: s.ai === true, online: s.ai === true || s.online === true }));
  }
  const people = (Array.isArray(snap.seats) ? snap.seats : []).filter(isObj)
    .map((s) => ({ id: String(s.seatId ?? s.id), name: String(s.name ?? ""), ai: false, online: true }));
  return [...people, ...liveAi.map((name, i) => ({ id: `b${i + 1}`, name, ai: true, online: true }))];
}

/** A line saying who won, when the rules' result names seats the usual ways. */
function resultLine(result: unknown, seats: Seat[], t: (k: string, o?: Record<string, unknown>) => string): string | null {
  if (!isObj(result)) return null;
  const nameOf = (id: unknown) => seats.find((s) => s.id === id)?.name ?? null;
  const winners = Array.isArray(result.winners) ? result.winners : result.winner !== undefined && result.winner !== null ? [result.winner] : [];
  const names = winners.map(nameOf).filter((n): n is string => !!n);
  if (names.length) return t("storyRoom.game.won", { name: names.join("、") });
  if (result.draw === true || (Array.isArray(result.winners) && result.winners.length === 0)) return t("storyRoom.game.draw");
  return null;
}

/** Scores keyed by seat, highest first, when the result has them. */
function scoresOf(result: unknown, seats: Seat[]): Array<{ name: string; score: number }> {
  const scores = isObj(result) && isObj(result.scores) ? result.scores : null;
  if (!scores) return [];
  return Object.entries(scores)
    .map(([id, v]) => ({ name: seats.find((s) => s.id === id)?.name ?? "", score: Number(v) }))
    .filter((r) => r.name && Number.isFinite(r.score))
    .sort((a, b) => b.score - a.score)
    .slice(0, 12);
}

export function GameLobby({
  game, worldId, worldName, cover, ready, call, subscribe, toCard,
}: {
  game: PlatformGame;
  worldId: string;
  worldName: string;
  cover: string | null;
  /** The card's sandbox is up: frames sent to it now arrive. */
  ready: boolean;
  call: Call;
  subscribe: (cb: (frame: Frame) => void) => () => void;
  toCard: (frame: Frame) => void;
}) {
  const { t } = useTranslation("common");
  const tt = t as unknown as (k: string, o?: Record<string, unknown>) => string;
  const prefix = game.kind === "turns" ? "rules:" : "live:";
  const [stage, setStage] = useState<Stage>("pick");
  const [roomId, setRoomId] = useState<string | null>(null);
  const [snap, setSnap] = useState<Frame | null>(null);
  const [liveAi, setLiveAi] = useState<string[]>([]);
  const [over, setOver] = useState<Over | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [listed, setListed] = useState(false);
  /** The connection to the room: dropped ones go back in by themselves ("reconnecting"). */
  const [link, setLink] = useState<"open" | "reconnecting" | "closed">("open");
  const lost = link !== "open";
  const roomRef = useRef<string | null>(null);
  roomRef.current = roomId;
  const stageRef = useRef(stage);
  stageRef.current = stage;

  const you = snap ? String((game.kind === "turns" ? snap.me : snap.you) ?? "") : "";
  const host = snap ? String(snap.host ?? "") : "";
  const isHost = !!you && you === host;
  const friendsOpen = snap?.friends === true;
  const seats = useMemo(() => seatsOf(game.kind, snap, liveAi), [game.kind, snap, liveAi]);
  const code = roomId ? roomId.slice(roomId.indexOf(":") + 1) : "";
  const enough = seats.length >= game.minSeats;
  const room = seats.length < game.maxSeats;

  const errorText = useCallback((reason: unknown) => {
    const r = String(reason ?? "");
    if (r === "room-full") return tt("storyRoom.errFull");
    if (r === "kicked") return tt("storyRoom.errKicked");
    if (r === "closed") return tt("storyRoom.errClosed");
    if (r === "not-enough-seats") return tt("storyRoom.game.needMore", { count: game.minSeats - seats.length });
    return tt("storyRoom.game.failed", { reason: r || "error" });
  }, [tt, game.minSeats, seats.length]);

  // ── The room's frames ──
  useEffect(() => subscribe((frame) => {
    if (!roomRef.current) return;
    if (frame.t === "status") { setLink(frame.state === "reconnecting" ? "reconnecting" : frame.state === "closed" ? "closed" : "open"); return; }
    if (frame.t === "bye") {
      setError(frame.reason === "kicked" ? tt("storyRoom.errKicked") : tt("storyRoom.errClosed"));
      setRoomId(null); setSnap(null); setStage("pick");
      toCard({ t: "platform-left" });
      return;
    }
    if (frame.t === "snap" && isObj(frame.body)) {
      const body = frame.body;
      setSnap((prev) => (game.kind === "turns" ? body : { ...(prev ?? {}), ...body }));
      if (game.kind === "turns") {
        if (body.phase === "lobby") { setStage("room"); setOver(null); }
        else if (body.phase === "play") { setStage("playing"); setOver(null); setOpen(false); }
        else if (body.phase === "over") { setStage("over"); setOver({ result: body.result ?? null }); }
      }
      return;
    }
    if (frame.t === "presence" && Array.isArray(frame.seats) && game.kind === "realtime") {
      setSnap((prev) => ({ ...(prev ?? {}), seats: frame.seats }));
      return;
    }
    if (frame.t !== "event") return;
    if (frame.name === "$friends" && isObj(frame.body)) {
      const on = frame.body.friends === true;
      setSnap((prev) => (prev ? { ...prev, friends: on } : prev));
      return;
    }
    if (frame.name === "$host" && isObj(frame.body)) {
      const next = frame.body.host;
      setSnap((prev) => (prev ? { ...prev, host: next } : prev));
      return;
    }
    if (frame.name === "$kept" && isObj(frame.body)) {
      const data = frame.body.data;
      if (isObj(data) && Array.isArray(data.lobbyAi)) setLiveAi(data.lobbyAi.filter((n): n is string => typeof n === "string").slice(0, 16));
      return;
    }
    if (frame.name === RT_EVENT && isObj(frame.body)) {
      const y = frame.body.y;
      if (y === "start") { setStage("playing"); setOver(null); setOpen(false); setBusy(false); }
      else if (y === "end") {
        const reason = typeof frame.body.reason === "string" ? frame.body.reason : undefined;
        // "not-running": the answer to a card asking for a game when none is on.
        if (reason === "empty" || reason === "not-running" || stageRef.current !== "playing") return;
        setStage("over");
        setOver({ result: frame.body.result ?? null, ...(reason ? { reason } : {}) });
      } else if (y === "fail") {
        setBusy(false);
        setStage("room");
        setError(tt("storyRoom.game.failed", { reason: String(frame.body.message ?? frame.body.reason ?? "error") }));
      }
    }
  }), [subscribe, game.kind, toCard, tt]);

  // ── Joining ──
  const join = useCallback(async (target: string) => {
    setBusy(true); setError(null); setStage("joining");
    const joined = await Promise.resolve(call("room.join", [target])) as { ok?: boolean; seatId?: string; roomId?: string; snap?: Frame; reason?: string } | null;
    setBusy(false);
    if (!joined?.ok || !joined.snap) {
      setStage("pick");
      setError(errorText(joined?.reason));
      return false;
    }
    const id = typeof joined.roomId === "string" && joined.roomId ? joined.roomId : target;
    const welcome = joined.snap;
    setRoomId(id); setSnap(welcome); setLink("open"); setListed(false);
    forgetCardRooms(worldId);
    toCard({ t: "platform-joined", roomId: id, seatId: joined.seatId ?? null, snap: welcome });
    if (game.kind === "turns") {
      setStage(welcome.phase === "play" ? "playing" : welcome.phase === "over" ? "over" : "room");
      if (welcome.phase === "over") setOver({ result: welcome.result ?? null });
    } else {
      const kept = welcome.kept;
      setLiveAi(isObj(kept) && Array.isArray(kept.lobbyAi) ? kept.lobbyAi.filter((n): n is string => typeof n === "string") : []);
      setStage(welcome.rt ? "playing" : "room");
    }
    return true;
  }, [call, errorText, game.kind, toCard, worldId]);

  const openRoom = useCallback(() => join(prefix + newCode()), [join, prefix]);

  // An invite, 自己测 or a 开房间 from elsewhere: straight in, once the card is up.
  const started = useRef(false);
  useEffect(() => {
    if (!ready || started.current) return;
    started.current = true;
    const seat = selfTestSeat();
    const invited = seat === 1 ? null : takePendingTable(worldId);
    if (invited) { void join(prefix + invited); return; }
    if (seat !== 2 && takePendingHost(worldId)) void openRoom();
  }, [ready, worldId, join, openRoom, prefix]);

  // 联机 in the chat's menu: show the room.
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(GAME_LOBBY_OPEN_EVENT, show);
    return () => window.removeEventListener(GAME_LOBBY_OPEN_EVENT, show);
  }, []);

  const leave = () => {
    forgetCardRooms(worldId);
    void call("room.leave", []);
    toCard({ t: "platform-left" });
    setRoomId(null); setSnap(null); setOver(null); setLiveAi([]); setOpen(false); setError(null);
    setStage("pick");
  };
  const cmd = async (name: string, body: unknown) => {
    const ack = await Promise.resolve(call("room.cmd", [name, body])) as { ok?: boolean; body?: { reason?: string } } | null;
    if (!ack?.ok) setError(errorText(ack?.body?.reason));
    return !!ack?.ok;
  };
  const setLobbyAi = (names: string[]) => {
    setLiveAi(names);
    void cmd("keep", { data: { lobbyAi: names } });
  };
  const aiName = (i: number) => game.aiNames[i] ?? `AI ${i + 1}`;
  const addAi = () => {
    if (game.kind === "turns") void cmd("addAi", {});
    else setLobbyAi([...liveAi, aiName(liveAi.length)]);
  };
  const removeAi = (seat: Seat) => {
    if (game.kind === "turns") void cmd("removeAi", { seatId: seat.id });
    else setLobbyAi(liveAi.filter((_, i) => `b${i + 1}` !== seat.id));
  };
  const start = async () => {
    setBusy(true); setError(null);
    const ok = game.kind === "turns"
      ? await cmd("start", {})
      : await cmd("rt.start", { file: game.file, options: null, bots: liveAi.map((name) => ({ name })) });
    // Realtime: the game is on when its first frame comes ("start"), or "fail".
    if (!ok || game.kind === "turns") setBusy(false);
  };
  const again = async () => {
    setBusy(true); setError(null);
    if (game.kind === "turns") {
      if (await cmd("again", {})) await cmd("start", {});
      setBusy(false);
    } else {
      await start();
    }
  };
  const invite = () => { if (roomId) void call("room.invite", [{ roomId }]); };
  const toggleFriends = async () => {
    const on = !friendsOpen;
    if (await cmd("friends", { open: on })) setSnap((prev) => (prev ? { ...prev, friends: on } : prev));
  };
  // The host ends the room for everyone, as a story room's host can.
  const closeRoom = async () => {
    const ok = await confirmAction(tt("storyRoom.closeConfirm"), { title: tt("storyRoom.close"), confirmLabel: tt("storyRoom.close"), tone: "destructive" });
    if (ok && (await cmd("close", {}))) leave();
  };
  const togglePublic = async () => {
    const r = await Promise.resolve(call("room.setPublic", [!listed, roomId])) as { ok?: boolean; listed?: boolean; reason?: string } | null;
    if (r?.ok) setListed(r.listed === true);
    else setError(r?.reason === "too-many" ? tt("storyRoom.tooManyRooms") : errorText(r?.reason));
  };

  const coverUrl = absoluteImageUrl(cover);
  const name = (s: Seat) => (s.id === you ? `${s.name} · ${tt("storyRoom.you")}` : s.name);

  // ── Playing: out of the way ──
  if ((stage === "playing" && !open) || (stage === "over" && !over)) {
    return (
      <div className="pointer-events-none absolute left-2 top-2 z-[15] flex" data-game-lobby="playing">
        <div className="pointer-events-auto flex items-center gap-0.5 rounded-full bg-black/55 py-0.5 pl-2.5 pr-0.5 text-[11px] tabular-nums text-white/85 backdrop-blur-sm">
          <button type="button" onClick={() => setOpen(true)} className="flex items-center gap-1.5 pr-1.5" data-game-room-pill="">
            <span className={cn("h-1.5 w-1.5 rounded-full", link === "reconnecting" ? "animate-pulse bg-amber-300" : lost ? "bg-rose-400" : "bg-emerald-400")} />
            {lost ? tt(link === "reconnecting" ? "storyRoom.game.reconnecting" : "storyRoom.game.lost") : code}
            <span className="text-white/55">· {seats.length}</span>
          </button>
          <button type="button" title={tt("storyRoom.inviteFriends")} aria-label={tt("storyRoom.inviteFriends")} onClick={invite} className="flex h-6 w-6 items-center justify-center rounded-full hover:bg-white/15">
            <UserPlus className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  }

  // ── Over: who won, along the bottom (the card's own end screen stays visible) ──
  if (stage === "over" && over && !open) {
    const line = resultLine(over.result, seats, tt);
    const scores = scoresOf(over.result, seats);
    const why = over.reason === "stopped" ? tt("storyRoom.game.stopped")
      : over.reason && over.reason !== "disconnected" ? tt("storyRoom.game.broke")
      : over.reason === "disconnected" ? tt("storyRoom.game.lost") : null;
    return (
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[15] flex justify-center p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]" data-game-lobby="over">
        <div className="pointer-events-auto flex w-full max-w-[26rem] flex-col gap-3 rounded-2xl border border-[#262830] bg-[#17181D]/95 p-4 shadow-2xl backdrop-blur">
          <div className="flex items-baseline justify-between gap-3">
            <h3 className="font-serif text-lg font-black text-[#FFF5D6]">{line ?? tt("storyRoom.game.over")}</h3>
            <span className="text-xs tabular-nums text-white/45">{code}</span>
          </div>
          {why && <p className="-mt-2 text-xs text-white/55">{why}</p>}
          {scores.length > 0 && (
            <ol className="flex flex-col gap-1 text-sm" data-game-scores="">
              {scores.map((r, i) => (
                <li key={`${r.name}-${i}`} className="flex items-center justify-between rounded-lg bg-white/[0.04] px-2.5 py-1.5">
                  <span className="truncate text-foreground">{r.name}</span>
                  <span className="tabular-nums text-[#D8B26B]">{r.score}</span>
                </li>
              ))}
            </ol>
          )}
          {error && <p className="text-xs text-rose-300">{error}</p>}
          <div className="flex gap-2">
            {isHost ? (
              <button type="button" disabled={busy} onClick={() => void again()} data-game-again="" className="flex h-10 flex-1 items-center justify-center gap-2 rounded-xl bg-[#C9A25E] text-sm font-bold text-[#1A1A22] hover:bg-[#D8B26B] disabled:opacity-50">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
                {tt("storyRoom.game.again")}
              </button>
            ) : (
              <p className="flex h-10 flex-1 items-center text-sm text-white/55">{tt("storyRoom.game.waitHost")}</p>
            )}
            <button type="button" onClick={leave} className="flex h-10 items-center justify-center gap-1.5 rounded-xl border border-white/10 px-3 text-sm text-white/75 hover:bg-white/[0.06]">
              <LogOut className="h-4 w-4" />
              {tt("storyRoom.leave")}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── Before a room, and in one ──
  const inRoom = stage === "room" || stage === "playing" || stage === "over";
  return (
    <div className="absolute inset-0 z-[15] flex items-end justify-center bg-black/55 backdrop-blur-[2px] sm:items-center sm:p-4" data-game-lobby={inRoom ? "room" : "pick"}>
      <div className="flex max-h-full w-full flex-col overflow-hidden rounded-t-2xl border border-[#262830] bg-[#17181D] shadow-2xl sm:max-h-[min(90%,40rem)] sm:max-w-[25rem] sm:rounded-2xl">
        <div className="relative shrink-0 overflow-hidden">
          {coverUrl && (
            <>
              <img src={coverUrl} alt="" aria-hidden className="absolute inset-0 h-full w-full object-cover opacity-55" />
              <div className="absolute inset-0 bg-gradient-to-b from-[#17181D]/30 via-[#17181D]/75 to-[#17181D]" />
            </>
          )}
          <div className={cn("relative px-5 pb-4", coverUrl ? "pt-14" : "pt-5")}>
            {open && (
              <button type="button" aria-label={tt("storyRoom.back")} onClick={() => setOpen(false)} className="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-full bg-black/40 text-white/80 hover:bg-black/60">
                <X className="h-4 w-4" />
              </button>
            )}
            <h3 className="pr-10 font-serif text-xl font-black leading-tight text-[#FFF5D6]" style={coverUrl ? { textShadow: "0 2px 12px rgba(0,0,0,0.7)" } : undefined}>{worldName}</h3>
            <p className="mt-1 text-xs tabular-nums text-white/65">
              {inRoom ? `${tt("storyRoom.roomCode")} ${code}` : tt("storyRoom.badge", { seats: seatRange(game) })}
            </p>
            {!inRoom && (
              <button type="button" disabled={busy} onClick={() => void openRoom()} data-room-open="" className="mt-4 flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#C9A25E] px-4 text-sm font-bold text-[#1A1A22] transition-colors hover:bg-[#D8B26B] disabled:opacity-50">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Users className="h-4 w-4" />}
                {tt("storyRoom.openRoom")}
              </button>
            )}
          </div>
        </div>

        {error && <p className="shrink-0 border-t border-[#262830] px-5 py-2 text-xs text-rose-300" data-game-error="">{error}</p>}

        {inRoom && (
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto border-t border-[#262830] px-4 pb-4 pt-3">
            <div className="flex items-center justify-between px-1">
              <h4 className="text-xs font-medium text-muted-foreground">{tt("storyRoom.members")} · {tt("storyRoom.seatCount", { count: seats.length, max: game.maxSeats })}</h4>
              {lost && <span className={cn("text-xs", link === "reconnecting" ? "text-amber-200" : "text-rose-300")}>{tt(link === "reconnecting" ? "storyRoom.game.reconnecting" : "storyRoom.game.lost")}</span>}
            </div>
            <ul className="flex flex-col gap-1.5" data-game-seats="">
              {seats.map((s) => (
                <li key={s.id} className="flex items-center gap-2.5 rounded-xl bg-white/[0.04] px-2.5 py-2" data-game-seat={s.ai ? "ai" : "person"}>
                  {s.ai ? <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#C9A25E]/15 text-[#D8B26B]"><Bot className="h-4 w-4" /></span>
                    : <Portrait src={null} name={s.name} className="h-7 w-7 rounded-lg" monogramClassName="text-xs" />}
                  <span className={cn("min-w-0 flex-1 truncate text-sm", s.online ? "text-foreground" : "text-white/40")}>{name(s)}</span>
                  {s.id === host && <span className="text-[11px] text-[#D8B26B]">{tt("storyRoom.host")}</span>}
                  {isHost && s.ai && stage === "room" && (
                    <button type="button" aria-label={tt("storyRoom.kick")} onClick={() => removeAi(s)} className="flex h-6 w-6 items-center justify-center rounded-full text-white/50 hover:bg-white/10 hover:text-white">
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </li>
              ))}
              {isHost && stage === "room" && game.ai && room && (
                <li>
                  <button type="button" onClick={addAi} data-game-add-ai="" className="flex w-full items-center gap-2.5 rounded-xl border border-dashed border-white/15 px-2.5 py-2 text-sm text-white/65 hover:border-[#C9A25E]/50 hover:text-[#D8B26B]">
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-white/[0.04]"><Plus className="h-4 w-4" /></span>
                    {tt("storyRoom.game.addAi")}
                  </button>
                </li>
              )}
            </ul>

            <button type="button" onClick={invite} data-game-invite="" className="flex h-9 items-center justify-center gap-1.5 rounded-xl border border-white/10 text-sm text-foreground hover:bg-white/[0.06]">
              <UserPlus className="h-4 w-4" />{tt("storyRoom.inviteFriends")}
            </button>
            {isHost && (
              <div className="flex gap-2">
                <button type="button" onClick={() => void toggleFriends()} aria-pressed={friendsOpen} data-game-friends="" className={cn("flex h-9 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-xl border px-2 text-sm", friendsOpen ? "border-[#C9A25E]/60 bg-[#C9A25E]/10 text-[#D8B26B]" : "border-white/10 text-foreground hover:bg-white/[0.06]")}>
                  <UserCheck className="h-4 w-4 shrink-0" /><span className="truncate">{tt("storyRoom.openToFriends")}</span>
                </button>
                <button type="button" onClick={() => void togglePublic()} aria-pressed={listed} data-game-public="" className={cn("flex h-9 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-xl border px-2 text-sm", listed ? "border-[#C9A25E]/60 bg-[#C9A25E]/10 text-[#D8B26B]" : "border-white/10 text-foreground hover:bg-white/[0.06]")}>
                  <Globe className="h-4 w-4 shrink-0" /><span className="truncate">{tt("storyRoom.public")}</span>
                </button>
              </div>
            )}

            <div className="flex gap-2">
              {stage === "room" && (isHost ? (
                <button type="button" disabled={busy || !enough} onClick={() => void start()} data-game-start="" className="flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-[#C9A25E] text-sm font-bold text-[#1A1A22] hover:bg-[#D8B26B] disabled:opacity-45">
                  {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                  {enough ? tt("storyRoom.game.start") : tt("storyRoom.game.needMore", { count: game.minSeats - seats.length })}
                </button>
              ) : (
                <p className="flex h-11 flex-1 items-center text-sm text-white/55">{tt("storyRoom.game.waitHost")}</p>
              ))}
              {stage !== "room" && <p className="flex h-11 flex-1 items-center text-sm text-white/55">{tt("storyRoom.inPlay")}</p>}
              <button type="button" onClick={leave} data-game-leave="" className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-white/10 px-3 text-sm text-white/75 hover:bg-white/[0.06]">
                <LogOut className="h-4 w-4" />{tt("storyRoom.leave")}
              </button>
            </div>
            {isHost && (
              <button type="button" onClick={() => void closeRoom()} data-game-close="" className="self-center px-2 py-1 text-xs text-white/45 transition-colors hover:text-rose-300">
                {tt("storyRoom.close")}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
