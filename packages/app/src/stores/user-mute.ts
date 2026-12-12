import { create } from "zustand";
import { isUserMuted } from "@yumina/shared";

interface MuteState {
  userId: string | null;
  isMuted: boolean;
  mutedUntil: string | null;
  /** When this state was last confirmed, by a fetch or by the live channel. */
  checkedAt: number;
  refresh: (userId: string) => Promise<void>;
  /** The live channel stated the current value. */
  apply: (userId: string, data: { isMuted?: boolean; mutedUntil?: string | null }) => void;
  /** The live channel is open: it would have said if anything changed. */
  noteLive: (userId: string) => void;
  clear: () => void;
  expire: () => void;
}

export const useUserMuteStore = create<MuteState>((set, get) => ({
  userId: null, isMuted: false, mutedUntil: null, checkedAt: 0,
  clear: () => set({ userId: null, isMuted: false, mutedUntil: null, checkedAt: 0 }),
  apply: (userId, data) => {
    if (get().userId !== userId) return;
    const mutedUntil = data.mutedUntil ?? null;
    set({ isMuted: isUserMuted({ isMuted: data.isMuted === true, mutedUntil }), mutedUntil, checkedAt: Date.now() });
  },
  noteLive: (userId) => {
    // Only extends a state that was confirmed once; it cannot stand in for the first read.
    if (get().userId === userId && get().checkedAt > 0) set({ checkedAt: Date.now() });
  },
  expire: () => {
    if (get().isMuted && !isUserMuted(get())) set({ isMuted: false });
  },
  refresh: async (userId) => {
    if (get().userId !== userId) set({ userId, isMuted: false, mutedUntil: null, checkedAt: 0 });
    try {
      const response = await fetch(`${import.meta.env?.VITE_API_URL || ""}/api/users/me/mute`, { credentials: "include", cache: "no-store" });
      if (!response.ok) return;
      const { data } = await response.json();
      if (get().userId === userId && data) {
        set({ isMuted: isUserMuted(data), mutedUntil: data.mutedUntil ?? null, checkedAt: Date.now() });
      }
    } catch { /* Preserve the last known state while offline. Server enforces every write. */ }
  },
}));
