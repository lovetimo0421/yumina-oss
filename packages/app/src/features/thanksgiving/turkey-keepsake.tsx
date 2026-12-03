import { useEffect, useState } from "react";
import { useThanksgivingDecorStore } from "@/lib/thanksgiving-decor";
import { fetchThanksSummary, markKeepsakeSeen } from "./thanks-api";
import { useThanksgivingStore } from "./thanksgiving-store";
import { TurkeyPosterDialog } from "./turkey-poster-dialog";

/** The same date the server stops at (lib/thanksgiving.ts KEEPSAKE_UNTIL): after it nothing here asks or opens. */
const KEEPSAKE_UNTIL = Date.parse("2027-01-01T00:00:00Z");
/** A moment after the page settles, so the poster does not race the page's own first paint. */
const OPEN_DELAY_MS = 1500;

const key = (userId: string) => `yumina:thanksgiving-2026:keepsake:${userId}`;
/** This browser already has its answer for this account, so it does not ask again on every page. */
function settled(userId: string): boolean {
  try { return localStorage.getItem(key(userId)) === "1"; } catch { return false; }
}
function settle(userId: string) {
  try { localStorage.setItem(key(userId), "1"); } catch { /* private window: it asks again next time */ }
}

/**
 * After Thanksgiving 2026 ends, a maker whose cards got turkeys sees their keepsake poster once,
 * on whichever page they open first (the main site or the creator hub), with a line saying it
 * stays in the creator hub. The server remembers it opened, so it is once per account, not per
 * device. It opens only as a page loads, never in the middle of what someone is doing.
 */
export function TurkeyKeepsake({ userId }: { userId: string | null }) {
  const endsAt = useThanksgivingDecorStore((s) => s.window.endsAt);
  const [openFor, setOpenFor] = useState<string | null>(null);

  // The creator hub has no event boot of its own: learn the real end of the event there too.
  useEffect(() => {
    if (!userId || Date.now() >= KEEPSAKE_UNTIL || settled(userId)) return;
    void useThanksgivingStore.getState().load(userId);
  }, [userId]);

  useEffect(() => {
    if (!userId) return;
    const now = Date.now();
    if (now < endsAt || now >= KEEPSAKE_UNTIL || settled(userId)) return;
    let live = true;
    const timer = setTimeout(async () => {
      const summary = await fetchThanksSummary();
      if (!live || !summary || !summary.over) return;
      if (!summary.keepsakeDue) { settle(userId); return; }
      // Another popup is already open: leave it alone and try on the next page load.
      // (Open ones only: the closed phone menu is a dialog that is always in the page.)
      if (document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')) return;
      settle(userId);
      setOpenFor(userId);
      void markKeepsakeSeen();
    }, OPEN_DELAY_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [userId, endsAt]);

  return (
    <TurkeyPosterDialog ended open={!!userId && openFor === userId} onOpenChange={(next) => { if (!next) setOpenFor(null); }} />
  );
}
