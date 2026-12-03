import { create } from "zustand";

/**
 * Thanksgiving dress-up for the app shell (the mushie goes autumn, the logo
 * gets a maple leaf, a few leaves drift down once per visit). Cards' own
 * screens are never touched — those belong to their creators.
 *
 * The window defaults to the event's days (Thu Nov 26 00:00 US Eastern to
 * Mon Nov 30 15:00 US Pacific). The hosted event endpoint reports the server's
 * window, so a testing deploy that moves the event moves the decorations too.
 */
const DEFAULT_WINDOW = { startsAt: Date.parse("2026-11-26T05:00:00Z"), endsAt: Date.parse("2026-11-30T23:00:00Z") };
const OFF_KEY = "yumina:thanksgiving-decor-off";

function readOff(): boolean {
  try { return localStorage.getItem(OFF_KEY) === "1"; } catch { return false; }
}

interface ThanksgivingDecorState {
  window: { startsAt: number; endsAt: number };
  off: boolean;
  setWindow: (startsAt: string, endsAt: string) => void;
  setOff: (off: boolean) => void;
}

export const useThanksgivingDecorStore = create<ThanksgivingDecorState>((set) => ({
  window: DEFAULT_WINDOW,
  off: typeof window === "undefined" ? false : readOff(),
  setWindow: (startsAt, endsAt) => {
    const s = Date.parse(startsAt);
    const e = Date.parse(endsAt);
    if (Number.isFinite(s) && Number.isFinite(e)) set({ window: { startsAt: s, endsAt: e } });
  },
  setOff: (off) => {
    try { if (off) localStorage.setItem(OFF_KEY, "1"); else localStorage.removeItem(OFF_KEY); } catch { /* private mode */ }
    set({ off });
  },
}));

/** Whether the Thanksgiving season is on, regardless of the viewer's toggle. */
export function useThanksgivingSeason(): boolean {
  const w = useThanksgivingDecorStore((s) => s.window);
  const now = Date.now();
  return now >= w.startsAt && now < w.endsAt;
}

/** Whether to draw the decorations: in season and not switched off in Settings. */
export function useThanksgivingDecor(): boolean {
  const season = useThanksgivingSeason();
  const off = useThanksgivingDecorStore((s) => s.off);
  return season && !off;
}
