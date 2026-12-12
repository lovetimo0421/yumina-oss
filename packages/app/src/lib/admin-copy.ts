const apiBase = import.meta.env.VITE_API_URL || "";

/**
 * An admin's copy of any card into their own projects, from the manage sheet or the inspect page, whatever its
 * state or its author's copy setting (routes/worlds.ts, /duplicate?admin=1). Returns the copy's id.
 */
export async function adminCopyWorld(worldId: string): Promise<string> {
  const res = await fetch(`${apiBase}/api/worlds/${encodeURIComponent(worldId)}/duplicate?admin=1`, {
    method: "POST",
    credentials: "include",
  });
  if (!res.ok) throw new Error(String(res.status));
  const body = (await res.json()) as { data?: { id?: string } };
  if (!body.data?.id) throw new Error("no copy");
  return body.data.id;
}

/**
 * Copies and opens the copy in the admin's editor in a new tab. The tab is opened on the click itself, before the
 * copy is made, so the browser does not take it for a pop-up; it is closed again if the copy fails.
 */
export async function adminCopyAndOpen(worldId: string): Promise<void> {
  const tab = window.open("about:blank", "_blank");
  if (tab) tab.opener = null;
  try {
    const id = await adminCopyWorld(worldId);
    const url = `/app/worlds/${id}/edit`;
    if (tab) tab.location.href = url;
    else window.location.href = url;
  } catch (error) {
    tab?.close();
    throw error;
  }
}
