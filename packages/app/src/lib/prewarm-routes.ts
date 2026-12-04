/**
 * Fetches the code of pages the visitor is likely to open next, once the first page has settled and the
 * browser is idle. A tap on the menu then changes the page at once instead of waiting for a download,
 * which on a slow connection is the difference between an instant switch and seconds of empty screen.
 *
 * It stays out of the way: nothing starts before the page has loaded, each chunk is fetched one after
 * another, and nothing is fetched for someone who asked to save data or is on a 2G-class connection.
 */
type Loader = () => Promise<unknown>;

export function prewarmWhenIdle(loaders: readonly Loader[]): void {
  if (typeof window === "undefined") return;
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (connection?.saveData || connection?.effectiveType === "slow-2g" || connection?.effectiveType === "2g") return;

  const run = async () => {
    for (const load of loaders) {
      await new Promise<void>((resolve) => {
        const idle = (window as Window & { requestIdleCallback?: (cb: () => void, o: { timeout: number }) => void }).requestIdleCallback;
        if (idle) idle(() => resolve(), { timeout: 3000 });
        else window.setTimeout(resolve, 300);
      });
      // A failed fetch here is not an error: the page fetches its code again when it is opened.
      await load().catch(() => {});
    }
  };
  const start = () => window.setTimeout(() => void run(), 2500);
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true });
}
