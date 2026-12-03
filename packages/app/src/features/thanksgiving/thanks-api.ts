import type { ThanksReceived } from "./thanksgiving-store";

const API = import.meta.env?.VITE_API_URL || "";

/** A page of the turkeys a maker's cards got that came with a note, newest first. */
export interface NotesPage { items: ThanksReceived[]; more: string | null }

/** What a maker's keepsake poster is drawn from. Not tied to the event window. */
export interface ThanksSummary {
  maker: { name: string; username: string | null; image: string | null };
  turkeys: number;
  players: number;
  notes: number;
  cards: { id: string; name: string; thumbnailUrl: string | null; blurCover: boolean | null; ageRating: string | null; turkeys: number }[];
  /** The event has ended. */
  over: boolean;
  /** The event is over and this maker has turkeys but has not been shown the poster yet. */
  keepsakeDue: boolean;
}

export async function fetchNotedTurkeys(after?: string): Promise<NotesPage | null> {
  try {
    const cursor = after ? `&after=${encodeURIComponent(after)}` : "";
    const res = await fetch(`${API}/api/thanksgiving/thanks/received?noted=1${cursor}`, { credentials: "include" });
    if (!res.ok) return null;
    const body = await res.json() as { data?: NotesPage };
    return body.data && Array.isArray(body.data.items) ? body.data : null;
  } catch {
    return null;
  }
}

export async function fetchThanksSummary(): Promise<ThanksSummary | null> {
  try {
    const res = await fetch(`${API}/api/thanksgiving/thanks/summary`, { credentials: "include" });
    if (!res.ok) return null;
    const body = await res.json() as { data?: ThanksSummary };
    return body.data && typeof body.data.turkeys === "number" && Array.isArray(body.data.cards) ? body.data : null;
  } catch {
    return null;
  }
}

/** The poster opened by itself for this maker; the server keeps it from opening again elsewhere. */
export async function markKeepsakeSeen(): Promise<void> {
  try {
    await fetch(`${API}/api/thanksgiving/thanks/keepsake/seen`, { method: "POST", credentials: "include" });
  } catch {
    // Offline: it may open once more on another device.
  }
}
