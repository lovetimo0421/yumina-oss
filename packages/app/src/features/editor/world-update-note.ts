import { notifyPublishedWorldUpdate } from "../library/world-update-history-data";

export interface PostWorldUpdateNoteOptions {
  worldId: string;
  title: string;
  content: string;
  isMajor: boolean;
  held: boolean;
  apiBase?: string;
  fetcher?: typeof fetch;
}

export async function postWorldUpdateNote({
  worldId,
  title,
  content,
  isMajor,
  held,
  apiBase = "",
  fetcher = fetch,
}: PostWorldUpdateNoteOptions): Promise<void> {
  const normalizedTitle = title.trim();
  if (!normalizedTitle) throw new Error("Update title is required");

  const url = held
    ? `${apiBase}/api/worlds/${encodeURIComponent(worldId)}/pending/update-note`
    : `${apiBase}/api/worlds/${encodeURIComponent(worldId)}/updates`;
  const response = await fetcher(url, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: normalizedTitle,
      content: content.trim() || undefined,
      isMajor,
    }),
  });

  if (!response.ok) {
    throw new Error(`Update note request failed: ${response.status}`);
  }
  if (!held) notifyPublishedWorldUpdate();
}

/** Take a note the creator no longer wants off their held (unsubmitted) update. */
export async function clearHeldWorldUpdateNote({
  worldId,
  apiBase = "",
  fetcher = fetch,
}: { worldId: string; apiBase?: string; fetcher?: typeof fetch }): Promise<void> {
  const response = await fetcher(`${apiBase}/api/worlds/${encodeURIComponent(worldId)}/pending/update-note`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clear: true }),
  });
  if (!response.ok) throw new Error(`Update note request failed: ${response.status}`);
}

export interface HeldNote { title: string; content: string; isMajor: boolean }

/**
 * Bring the held update's note in line with what the creator left in the box:
 * save a new or changed one, clear one they emptied, leave an untouched one.
 */
export async function syncHeldWorldUpdateNote({
  worldId,
  before,
  after,
  apiBase = "",
  fetcher = fetch,
}: { worldId: string; before: HeldNote; after: HeldNote; apiBase?: string; fetcher?: typeof fetch }): Promise<void> {
  const title = after.title.trim();
  const content = after.content.trim();
  const unchanged = title === before.title.trim() && content === before.content.trim() && after.isMajor === before.isMajor;
  if (unchanged) return;
  if (!title) {
    if (before.title.trim()) await clearHeldWorldUpdateNote({ worldId, apiBase, fetcher });
    return;
  }
  await postWorldUpdateNote({ worldId, title, content, isMajor: after.isMajor, held: true, apiBase, fetcher });
}
