/** Whether the Discover filter shelf was left open, kept in this browser so it stays how it was left. */
const KEY = "yumina:discover-filters-open";

export function readFiltersOpen(): boolean {
  try { return window.localStorage.getItem(KEY) === "1"; } catch { return false; }
}

export function writeFiltersOpen(open: boolean): void {
  try { window.localStorage.setItem(KEY, open ? "1" : "0"); } catch { /* private mode: it just will not be remembered */ }
}
