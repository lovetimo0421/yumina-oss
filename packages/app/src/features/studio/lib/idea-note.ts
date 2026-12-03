import type { GraphLayout } from "@yumina/engine";

/**
 * The idea note: the sticky note a new card opens with, beside the card on
 * the canvas. An ordinary yellow note with a template written on it, one
 * label a line (the game, what the player does each turn, what brings them
 * back), for the creator to write after. Nothing has to be filled in, and it
 * is not a second assistant: no button, no chips. The assistant reads it like
 * every other note, as the creator's idea for the card; labels still waiting
 * for words are left out on the way (server sticky-notes.ts ideaNoteWords).
 * Owner, 11/23: 「这不应该是另外一个assistant，这个应该只是一个ai能看得到的有模版的stickynote」.
 */

type Note = NonNullable<GraphLayout["notes"]>[number];

export const IDEA_TEMPLATE_LINES = 3;

/** The template's text: one label a line. `first` is an idea already
 *  written on the create page, which goes after the first label. */
export function ideaTemplate(labels: readonly string[], first?: string | null): string {
  const idea = first?.trim();
  return labels.map((label, i) => (i === 0 && idea ? `${label}${/:$/.test(label) ? " " : ""}${idea}` : label)).join("\n");
}

/** A fresh idea note, stuck beside the card. */
export function makeIdeaNote(labels: readonly string[], first?: string | null): Note {
  return {
    id: `idea-${Date.now().toString(36)}`,
    kind: "idea",
    // Beside the card's frame, to its right; the board moves it clear of blocks.
    targets: ["frame:card"],
    x: 28,
    y: 0,
    w: 300,
    h: 96,
    text: ideaTemplate(labels, first),
  };
}

export const isIdeaNote = (n: { kind?: string }) => n.kind === "idea";

const FRESH_KEY = "yumina:studio-fresh-card";

/** A card made just now, on its way to the Studio: it gets the idea note. */
export function markFreshCard(worldId: string): void {
  try { sessionStorage.setItem(FRESH_KEY, JSON.stringify({ worldId, at: Date.now() })); } catch { /* private mode: no note, the card still opens */ }
}

const FRESH_DRAFT_KEY = "yumina:studio-fresh-draft";

/** A card made just now that stays in the List editor first (the creator's last view was the list): it
 *  has no saved id yet, so it is marked by its draft, and still gets the idea note on its first visit to
 *  the canvas, if that comes soon. Without it, the note only ever met cards that opened on the canvas. */
export function markFreshDraft(draftId: string): void {
  try { sessionStorage.setItem(FRESH_DRAFT_KEY, JSON.stringify({ draftId, at: Date.now() })); } catch { /* private mode */ }
}

export function takeFreshDraft(draftId: string): boolean {
  try {
    const raw = sessionStorage.getItem(FRESH_DRAFT_KEY);
    if (!raw) return false;
    const value = JSON.parse(raw) as { draftId?: string; at?: number };
    if (value.draftId !== draftId) return false;
    sessionStorage.removeItem(FRESH_DRAFT_KEY);
    return typeof value.at === "number" && Date.now() - value.at < 10 * 60_000;
  } catch { return false; }
}

/** Whether this card was made just now (once: taking it clears the mark). */
export function takeFreshCard(worldId: string): boolean {
  try {
    const raw = sessionStorage.getItem(FRESH_KEY);
    if (!raw) return false;
    const value = JSON.parse(raw) as { worldId?: string; at?: number };
    if (value.worldId !== worldId) return false;
    sessionStorage.removeItem(FRESH_KEY);
    return typeof value.at === "number" && Date.now() - value.at < 5 * 60_000;
  } catch { return false; }
}
