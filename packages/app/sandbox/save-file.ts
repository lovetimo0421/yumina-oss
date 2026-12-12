/**
 * The sandbox half of `api.saveFile(name, data)` (the host half and its rules:
 * src/features/chat/card-save-file.ts).
 *
 * The host can't open a `blob:` URL the card made (another origin, and the
 * sandbox has connect-src 'none'), so the sandbox remembers which Blob each of
 * its object URLs stands for and sends the Blob itself. Re-drawing the picture
 * instead would re-encode it and lose whatever the card embedded in the file.
 */

const blobsByUrl = new Map<string, Blob>();
let installed = false;

/** Install before card code runs (sandbox/main.tsx). */
export function installBlobUrlRegistry(): void {
  if (installed || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return;
  installed = true;
  const create = URL.createObjectURL.bind(URL);
  const revoke = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (obj: Blob | MediaSource) => {
    const url = create(obj);
    if (typeof Blob !== "undefined" && obj instanceof Blob) blobsByUrl.set(url, obj);
    return url;
  };
  URL.revokeObjectURL = (url: string) => {
    blobsByUrl.delete(url);
    revoke(url);
  };
}

export type SaveFileData = Blob | string;
type Call = <T>(method: string, args: unknown[], timeoutMs?: number) => Promise<T>;

/** Ask the host to save the file. Sends right away: the host checks the tap when the call arrives. */
export function saveFileThroughHost(name: string, data: SaveFileData, call: Call): Promise<{ saved: boolean }> {
  let payload: unknown = data;
  if (typeof data === "string" && data.startsWith("blob:")) {
    const blob = blobsByUrl.get(data);
    if (!blob) return Promise.reject(new Error("file not found: that blob: URL was revoked or not made by this card"));
    payload = blob;
  }
  // The share sheet stays open as long as the player likes.
  return call<{ saved: boolean }>("saveFile", [name, payload], 10 * 60_000);
}
