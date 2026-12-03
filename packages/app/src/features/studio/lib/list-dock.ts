import { create } from "zustand";
import { readLocalPref, writeLocalPref } from "./local-pref";

/**
 * 清单 (AERO, 11/23): the board finder's outline, pinned. One way in — the
 * 🔍 finder's 「钉住」 docks the same tree on the left of the board, with its
 * search box on top; the sheet's × puts it back into the finder. Kept per
 * browser. Where the sheet sits is the dock's to remember (yumina-dock3:).
 */

const PREF_KEY = "yumina-list-dock";

export const parseListPinned = (raw: string | null): boolean => raw === "pinned";

type ListDockState = {
  pinned: boolean;
  /** What the board has selected, for the list to mark. */
  selectedId: string | null;
  setPinned: (pinned: boolean) => void;
  setSelectedId: (id: string | null) => void;
};

export const useListDockStore = create<ListDockState>((set, get) => ({
  pinned: parseListPinned(readLocalPref(PREF_KEY)),
  selectedId: null,
  setPinned: (pinned) => {
    set({ pinned });
    writeLocalPref(PREF_KEY, pinned ? "pinned" : "");
  },
  setSelectedId: (selectedId) => { if (get().selectedId !== selectedId) set({ selectedId }); },
}));
