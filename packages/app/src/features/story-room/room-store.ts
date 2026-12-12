import { create } from "zustand";
import { confirmAction } from "@/components/ui/global-confirm-dialog";
import { feedback } from "@/lib/feedback";
import i18n from "@/lib/i18n";
import { RoomApiError, storyRoomApi, TALK_MAX_CHARS, ACTION_MAX_CHARS, type Room, type RoomSnapshot } from "./api";
import { joinErrorFix, platformLobby } from "./room-logic";
import { openStoryRoomInvite } from "./invite-sheet-store";
import { useChatStore } from "@/stores/chat";
import { whenSessionStateSettled } from "@/lib/session-state-queue";

/**
 * The story room on the chat that is open right now, for whoever is in it:
 * the host (who owns the session) or a member (who reads it). The chat view
 * attaches it from the session load (`storyRoomCode`) or the join page; the
 * room controller keeps `snapshot` live from the room channel. The server
 * sends every round to the AI, so nobody's browser has to stay open for it.
 */
interface RoomStoreState {
  room: Room | null;
  role: "host" | "player" | null;
  snapshot: RoomSnapshot | null;
  opening: boolean;
  /** The 前情提要 panel under the room bar. */
  recapOpen: boolean;
  /** The card's screen carries the platform composer and its round strip
   *  (null = not reported yet). A card with its own full screen does not:
   *  the round then shows under the room bar. */
  composer: boolean | null;
  /** The room's live channel has been down a few seconds (it reconnects by itself). */
  offline: boolean;
  setOffline: (offline: boolean) => void;
  openForSession: (sessionId: string, opts?: { invite?: boolean; public?: boolean }) => Promise<void>;
  attach: (snapshot: RoomSnapshot) => void;
  attachByCode: (code: string, sessionId: string) => Promise<void>;
  detach: () => void;
  setSnapshot: (snapshot: RoomSnapshot) => void;
  setRecapOpen: (open: boolean) => void;
}

export const useRoomStore = create<RoomStoreState>()((set, get) => ({
  room: null,
  role: null,
  snapshot: null,
  opening: false,
  recapOpen: false,
  composer: null,
  offline: false,
  setOffline: (offline) => { if (get().offline !== offline) set({ offline }); },

  openForSession: async (sessionId, opts) => {
    const current = get().room;
    if (current?.sessionId === sessionId && current.status === "open") {
      if (opts?.invite !== false) openStoryRoomInvite(current);
      return;
    }
    if (get().opening) return;
    set({ opening: true });
    try {
      let room = await storyRoomApi.create(sessionId);
      // Opened from the card page's 开一个公开房: list it for strangers right away.
      if (opts?.public) room = await storyRoomApi.update(room.code, { isPublic: true }).catch(() => room);
      set({ room, role: "host", snapshot: null });
      if (opts?.invite !== false) openStoryRoomInvite(room);
    } catch (err) {
      reportOpenFailure(err instanceof RoomApiError ? err.code : "");
    } finally {
      set({ opening: false });
    }
  },

  attach: (snapshot) => {
    if (!snapshot.me || snapshot.room.status !== "open") return;
    set({ room: snapshot.room, role: snapshot.me.role, snapshot });
  },

  attachByCode: async (code, sessionId) => {
    if (get().room?.code === code && get().room?.sessionId === sessionId) return;
    try {
      const snap = await storyRoomApi.get(code);
      if (snap.room.sessionId === sessionId) get().attach(snap);
    } catch {
      /* closed meanwhile: the chat simply has no room */
    }
  },

  detach: () => set({ room: null, role: null, snapshot: null, recapOpen: false, composer: null, offline: false }),
  setSnapshot: (snapshot) => set({ snapshot, room: snapshot.room }),
  setRecapOpen: (recapOpen) => set({ recapOpen }),
}));

function reportOpenFailure(code: string) {
  if (code === "multiplayer-off") {
    feedback.error(i18n.t("common:storyRoom.notEnabled"));
    return;
  }
  // Adult cards gate the host too (same codes as join).
  const fix = joinErrorFix(code);
  if (fix.kind === "adult") {
    feedback.error(i18n.t("common:storyRoom.errAdult"), {
      label: i18n.t("common:storyRoom.contentSettings"),
      onClick: () => window.location.assign("/app/settings#content-safety"),
    });
  } else if (fix.kind === "birth-year") {
    feedback.error(i18n.t("common:storyRoom.errBirthYear"), {
      label: i18n.t("common:storyRoom.addBirthYear"),
      onClick: () => window.location.assign("/app/settings"),
    });
  } else {
    feedback.error(i18n.t("common:storyRoom.openFailed"));
  }
}

export type RoomSendOptions = { talk?: boolean; hold?: boolean };

let waitingShownAt = 0;

function openRoomFor(sessionId: string | undefined): Room | null {
  const { room } = useRoomStore.getState();
  if (!sessionId || !room || room.sessionId !== sessionId || room.status !== "open") return null;
  return room;
}

/** Any send from this chat while a room is open on it (the composer, or a
 *  card's own UI calling api.sendMessage) joins the round as the sender's
 *  action instead of going to the AI; `talk` makes it a line for the players
 *  only, `hold` keeps the round's clock from starting. False when there is no
 *  room here, so the caller sends normally. */
export function routeSendToRoom(sessionId: string | undefined, text: string, opts?: RoomSendOptions): boolean {
  const room = openRoomFor(sessionId);
  if (!room) return false;
  const trimmed = text.trim();
  if (!trimmed) return true;
  // A card's button often sets variables and sends in the same click (a character
  // sheet, then "I am ..."): land those writes first, or the round can reach the
  // AI before them.
  const post = whenSessionStateSettled().catch(() => {}).then(() => opts?.talk
    ? storyRoomApi.postTalk(room.code, trimmed.slice(0, TALK_MAX_CHARS))
    : storyRoomApi.postAction(room.code, trimmed.slice(0, ACTION_MAX_CHARS), { hold: opts?.hold === true }));
  // Alone below the card's minimum, the round waits for a friend (with one in, it goes once everyone
  // acted): say so, or a card's own button looks like it did nothing.
  if (!opts?.talk) post.then(() => {
    const snap = useRoomStore.getState().snapshot;
    const members = snap?.members.length ?? 0;
    if (!snap || snap.room.code !== room.code || members > 1 || members >= snap.room.minSeats) return;
    if (Date.now() - waitingShownAt < 15_000) return;
    waitingShownAt = Date.now();
    feedback.notice(i18n.t("common:storyRoom.waitingAlone"));
  }, () => {});
  post.catch(async (err) => {
    const code = err instanceof RoomApiError ? err.code : "";
    // The host switched to splitting the cost: agree once, then the action goes.
    if (code === "split-consent-required") {
      const ok = await confirmAction(i18n.t("common:storyRoom.splitAsk"), {
        title: i18n.t("common:storyRoom.costSplit"),
        confirmLabel: i18n.t("common:storyRoom.splitAgree"),
      });
      if (!ok) return;
      try {
        await storyRoomApi.acceptSplit(room.code);
        routeSendToRoom(sessionId, text, opts);
      } catch {
        feedback.error(i18n.t("common:storyRoom.actionFailed"));
      }
      return;
    }
    feedback.error(
      i18n.t(
        code === "muted" ? "common:storyRoom.mutedPlaceholder"
          : code === "rate-limited" ? "common:storyRoom.tooFast"
            : code === "split-no-credits" ? "common:storyRoom.splitNoCredits"
              : "common:storyRoom.actionFailed",
      ),
    );
  });
  return true;
}

// ── A room asked for from outside the chat ─────────────────────────────
// Studio's 开房间 starts play and the chat that opens next opens a room.
// The request expires so a cancelled picker never opens anything on some
// later chat.

const REQUEST_TTL_MS = 3 * 60_000;
let roomRequestAt = 0;
let roomRequestPublic = false;

/** `public`: the room opens as a public room (公开房间). */
export function requestRoomOnNextPlay(opts?: { public?: boolean }): void {
  roomRequestAt = Date.now();
  roomRequestPublic = opts?.public === true;
}

/** Whether the pending request asked for a public room; read before takeRoomRequest clears it. */
export function roomRequestIsPublic(): boolean {
  return roomRequestPublic;
}

/** Whether a room was asked for on this play (false: none, or too old). */
export function takeRoomRequest(now = Date.now()): boolean {
  const fresh = roomRequestAt > 0 && now - roomRequestAt < REQUEST_TTL_MS;
  roomRequestAt = 0;
  if (!fresh) roomRequestPublic = false;
  return fresh;
}

/** 联机 in the chat's own menu: only the room this chat is in. Finding and
 *  joining other rooms is the card page's 联机 tab. A story chat opens its
 *  room (or shows its invite sheet when one is open); a custom game shows the
 *  platform's room over the card (game-lobby). */
export function openRoomEntry(sessionId: string): void {
  const session = useChatStore.getState().session;
  const lobby = session?.id === sessionId ? platformLobby(session.world ?? null) : null;
  if (lobby === "game") window.dispatchEvent(new Event("yumina:game-lobby-open"));
  else if (lobby === "story") void useRoomStore.getState().openForSession(sessionId, { invite: true });
}

/** 让 AI 接: the server sends the gathered round now. */
export async function sendRoomNow(sessionId: string | undefined): Promise<void> {
  const room = openRoomFor(sessionId);
  if (!room) return;
  try {
    await storyRoomApi.sendNow(room.code);
  } catch (err) {
    const code = err instanceof RoomApiError ? err.code : "";
    if (code === "nothing-to-send" || code === "busy" || code === "already-claimed") return;
    feedback.error(i18n.t(code === "waiting-for-players" ? "common:storyRoom.waitingForPlayers" : "common:storyRoom.sendFailed"));
  }
}

/** 人不够也开始: the host stops waiting for the card's minimum; rounds then go as they would with everyone here. */
export async function startRoomAnyway(sessionId: string | undefined): Promise<void> {
  const room = openRoomFor(sessionId);
  if (!room) return;
  try {
    await storyRoomApi.start(room.code);
  } catch {
    feedback.error(i18n.t("common:storyRoom.updateFailed"));
  }
}

/** The round stopped at the spending limit: the host raises it one step and the round goes. */
export async function raiseRoomCapAndSend(sessionId: string | undefined, to: number | null): Promise<void> {
  const room = openRoomFor(sessionId);
  if (!room) return;
  try {
    await storyRoomApi.update(room.code, { spendCap: to });
  } catch {
    feedback.error(i18n.t("common:storyRoom.updateFailed"));
    return;
  }
  await sendRoomNow(sessionId);
}

// "正在写": at most one signal every few seconds while someone types.
const TYPING_EVERY_MS = 3_000;
let lastTypingAt = 0;

export function sendRoomTyping(sessionId: string | undefined, now = Date.now()): void {
  const room = openRoomFor(sessionId);
  if (!room || now - lastTypingAt < TYPING_EVERY_MS) return;
  lastTypingAt = now;
  storyRoomApi.typing(room.code).catch(() => {});
}
