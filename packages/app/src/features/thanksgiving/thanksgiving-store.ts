import { create } from "zustand";
import { useThanksgivingDecorStore } from "@/lib/thanksgiving-decor";
import { useCreditStore } from "@/stores/credits";

const API = import.meta.env?.VITE_API_URL || "";

/** Thanksgiving 2026: the event window and the one gift (play a turn, collect it once). */
export interface ThanksgivingState {
  active: boolean;
  startsAt: string;
  endsAt: string;
  claimOpenUntil: string;
  reward: number;
  guest?: true;
  played?: boolean;
  claimed?: boolean;
}

/** The turkey shows while the event runs, and afterwards while an earned gift is still uncollected. */
export function giftVisible(state: ThanksgivingState | null): boolean {
  if (!state) return false;
  if (state.active) return true;
  return !!state.played && !state.claimed && Date.now() < Date.parse(state.claimOpenUntil) && Date.now() >= Date.parse(state.startsAt);
}

export function giftReady(state: ThanksgivingState | null): boolean {
  return !!state && !state.guest && !!state.played && !state.claimed;
}

/** Turkeys: after the gift, five to give the makers of cards you played. Each pays the giver; makers get the thanks. */
export interface ThanksReceived { id: string; from: string; image: string | null; worldId: string; worldName: string; note: string; count: number; at: string }
/** One maker you really played: their card you played most, and how many turkeys you gave them. */
export interface TurkeyCard { id: string; name: string; thumbnailUrl: string | null; blurCover: boolean | null; ageRating: string; maker: string; makerImage: string | null; turns: number; given: number }
export interface ThanksState {
  open: boolean;
  left: number;
  limit: number;
  perTurkey: number;
  cards: TurkeyCard[];
  received: ThanksReceived[];
  receivedMore: string | null;
  receivedTotal: number;
}

/** What the turkey popup shows: the turkey (gift or giving), or straight to the turkeys your cards got. */
export type TurkeyPopup = "turkey" | "got" | null;

interface Store {
  state: ThanksgivingState | null;
  loadedFor: string | null;
  thanks: ThanksState | null;
  popup: TurkeyPopup;
  setPopup: (popup: TurkeyPopup) => void;
  loadingMore: boolean;
  loadMoreReceived: () => Promise<void>;
  /** Only the turkeys that came with a note. */
  receivedNoted: boolean;
  setReceivedNoted: (noted: boolean) => Promise<void>;
  load: (accountKey: string, force?: boolean) => Promise<void>;
  claim: () => Promise<{ ok: true; amount: number } | { ok: false; code: string }>;
  loadThanks: () => Promise<void>;
  sendThanks: (worldId: string, note: string, count: number) => Promise<{ ok: true; reward: number; count: number } | { ok: false; code: string }>;
}

let generation = 0;

export const useThanksgivingStore = create<Store>((set, get) => ({
  state: null,
  loadedFor: null,
  thanks: null,
  popup: null,
  setPopup: (popup) => set({ popup }),
  loadingMore: false,
  receivedNoted: false,
  setReceivedNoted: async (noted) => {
    if (get().receivedNoted === noted) return;
    set({ receivedNoted: noted, loadingMore: true });
    try {
      const res = await fetch(`${API}/api/thanksgiving/thanks/received${noted ? "?noted=1" : ""}`, { credentials: "include" });
      if (!res.ok) return;
      const body = await res.json() as { data: { items: ThanksReceived[]; more: string | null } };
      set((s) => (s.thanks && s.receivedNoted === noted
        ? { thanks: { ...s.thanks, received: body.data.items, receivedMore: body.data.more } } : s));
    } catch {
      // Offline: the list stays as it was.
    } finally {
      set({ loadingMore: false });
    }
  },
  loadMoreReceived: async () => {
    const after = get().thanks?.receivedMore;
    const noted = get().receivedNoted;
    if (!after || get().loadingMore) return;
    set({ loadingMore: true });
    try {
      const res = await fetch(`${API}/api/thanksgiving/thanks/received?after=${encodeURIComponent(after)}${noted ? "&noted=1" : ""}`, { credentials: "include" });
      if (!res.ok) return;
      const body = await res.json() as { data: { items: ThanksReceived[]; more: string | null } };
      set((s) => {
        if (!s.thanks || s.thanks.receivedMore !== after || s.receivedNoted !== noted) return s;
        const seen = new Set(s.thanks.received.map((r) => r.id));
        const items = body.data.items.filter((r) => !seen.has(r.id));
        return { thanks: { ...s.thanks, received: [...s.thanks.received, ...items], receivedMore: body.data.more } };
      });
    } catch {
      // Offline: the list stops here; scrolling again retries.
    } finally {
      set({ loadingMore: false });
    }
  },
  load: async (accountKey, force = false) => {
    if (!force && get().loadedFor === accountKey && get().state) return;
    const mine = ++generation;
    try {
      const res = await fetch(`${API}/api/thanksgiving`, { credentials: "include" });
      if (!res.ok) return;
      const body = await res.json() as { data: ThanksgivingState };
      if (mine !== generation) return;
      useThanksgivingDecorStore.getState().setWindow(body.data.startsAt, body.data.endsAt);
      set({ state: body.data, loadedFor: accountKey, ...(get().loadedFor === accountKey ? {} : { thanks: null }) });
    } catch {
      // Offline: no gift; decorations fall back to the built-in dates.
    }
  },
  claim: async () => {
    generation++;
    try {
      const res = await fetch(`${API}/api/thanksgiving/gift/claim`, { method: "POST", credentials: "include" });
      const json = await res.json().catch(() => ({})) as { data?: { kind: string; amount?: number }; code?: string };
      const kind = json.data?.kind;
      if (kind === "claimed" || kind === "already") {
        set((s) => s.state ? { state: { ...s.state, claimed: true } } : s);
        void useCreditStore.getState().fetchCredits(0);
        return kind === "claimed" ? { ok: true, amount: json.data!.amount ?? 0 } : { ok: false, code: "already" };
      }
      if (json.code === "GIFT_PLAY_FIRST") set((s) => s.state ? { state: { ...s.state, played: false } } : s);
      return { ok: false, code: json.code ?? "NETWORK" };
    } catch {
      return { ok: false, code: "NETWORK" };
    }
  },
  loadThanks: async () => {
    try {
      const res = await fetch(`${API}/api/thanksgiving/thanks`, { credentials: "include" });
      if (!res.ok) return;
      const body = await res.json() as { data: ThanksState };
      set({ thanks: body.data, receivedNoted: false });
    } catch {
      // Offline: the thanks section stays hidden.
    }
  },
  sendThanks: async (worldId, note, count) => {
    try {
      const res = await fetch(`${API}/api/thanksgiving/thanks`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ worldId, note, count }),
      });
      const json = await res.json().catch(() => ({})) as { data?: { kind: string; reward?: number; count?: number }; code?: string };
      if (json.data?.kind === "sent") {
        const sent = json.data.count ?? count;
        set((s) => s.thanks ? {
          thanks: {
            ...s.thanks,
            left: Math.max(0, s.thanks.left - sent),
            cards: s.thanks.cards.map((c) => (c.id === worldId ? { ...c, given: c.given + sent } : c)),
          },
        } : s);
        if ((json.data.reward ?? 0) > 0) void useCreditStore.getState().fetchCredits(0);
        return { ok: true, reward: json.data.reward ?? 0, count: sent };
      }
      if (json.code === "THANKS_LIMIT") set((s) => (s.thanks ? { thanks: { ...s.thanks, left: 0 } } : s));
      return { ok: false, code: json.code ?? "NETWORK" };
    } catch {
      return { ok: false, code: "NETWORK" };
    }
  },
}));
