import type { LucideIcon } from "lucide-react";

/**
 * What the board hands the phone shell so its sheets can reach the board's own
 * tools. On a wide screen these stand on the board (the dock, the corner, the
 * bar); a phone has no room for them over the blocks, so the ＋ sheet and the
 * ⋯ sheet call the same handlers from the thumb's end of the screen.
 */
export type PhoneBoardTools = {
  /** A guest or an inspector: nothing can be added. */
  readOnly: boolean;
  /** The card is running: the desktop dock is not drawn then either. */
  live: boolean;
  addNote: () => void;
  addArea: () => void;
  addPictures: (files: File[]) => void;
  addScenario: () => void;
  addAi: () => void;
  addIdeas: () => void;
  /** The dock's Make: made on the spot and left on the board. */
  make: (what: "picture" | "music" | "sfx") => void;
  /** Generate straight into a place on the card (the Add list's Generate). */
  generateFor: Array<{ key: string; label: string; run: () => void }>;
  /** See the whole card. */
  fit: () => void;
  /** Put the cursor in the board's search box. */
  search: () => void;
  /** The board's View menu, one line each. */
  view: Array<{ key: string; label: string; icon: LucideIcon; on?: boolean; run: () => void }>;
};
