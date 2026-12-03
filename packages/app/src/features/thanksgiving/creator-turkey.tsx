import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { GiftLeaves, GiftVine } from "@/components/thanksgiving-decor";
import { TurkeyGlyph } from "@/components/turkey-glyph";
import { MoreNotes, ReceivedNote } from "./thanks-section";
import { fetchNotedTurkeys, fetchThanksSummary, type NotesPage } from "./thanks-api";
import { TurkeyPosterButton, TurkeyPosterDialog } from "./turkey-poster-dialog";
import "./thanksgiving.css";

/**
 * The creator hub's turkey. Thanksgiving 2026 ended, but what players gave a maker is theirs to
 * keep: the turkey stays here and opens the notes players wrote (only turkeys that came with
 * words are listed), with a poster of it all to save. A maker whose turkeys came without words
 * goes straight to the poster; one who got no turkeys sees no turkey at all.
 */
export function CreatorTurkeyNotes({ userId }: { userId: string | null }) {
  const { t } = useTranslation("common");
  // Kept with the account they belong to, so another account's list or open popup never shows.
  const [loaded, setLoaded] = useState<{ userId: string; turkeys: number; page: NotesPage } | null>(null);
  const [openFor, setOpenFor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const mine = userId && loaded?.userId === userId ? loaded : null;
  const notes = mine?.page ?? null;
  const open = !!userId && openFor === userId;

  useEffect(() => {
    if (!userId) return;
    let live = true;
    void Promise.all([fetchThanksSummary(), fetchNotedTurkeys()]).then(([summary, page]) => {
      if (live && summary) setLoaded({ userId, turkeys: summary.turkeys, page: page ?? { items: [], more: null } });
    });
    return () => { live = false; };
  }, [userId]);

  const after = notes?.more ?? null;
  const loadMore = useCallback(async () => {
    if (!userId || !after || loading) return;
    setLoading(true);
    const page = await fetchNotedTurkeys(after);
    setLoading(false);
    if (!page) return;
    setLoaded((now) => {
      if (!now || now.userId !== userId || now.page.more !== after) return now;
      const seen = new Set(now.page.items.map((n) => n.id));
      return { ...now, page: { items: [...now.page.items, ...page.items.filter((n) => !seen.has(n.id))], more: page.more } };
    });
  }, [userId, after, loading]);

  if (!mine || !notes || mine.turkeys === 0) return null;
  const noted = notes.items.length > 0;
  const title = noted ? t("thanksgiving.thanks.notesTitle") : t("thanksgiving.poster.title");
  // One note sits in a popup its own width; more fill the wide two-column one.
  const single = notes.items.length === 1 && !notes.more;
  const setOpen = (next: boolean) => setOpenFor(next ? userId : null);

  return (
    <>
      <button type="button" className="thanksgiving-entry" onClick={() => setOpen(true)} title={title} aria-label={title}>
        <TurkeyGlyph className="h-6 w-6" />
      </button>
      {!noted ? <TurkeyPosterDialog open={open} onOpenChange={setOpen} /> : (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent
            aria-describedby={undefined}
            className={`thanksgiving-gift thanksgiving-gift--wide max-h-[88vh] w-[calc(100%-1.5rem)] ${single ? "max-w-[460px]" : "max-w-[780px]"} overflow-y-auto p-0`}
            overlayClassName="thanksgiving-gift-overlay">
            <GiftLeaves />
            <GiftVine />
            <span className="thanksgiving-gift__glow" aria-hidden />
            <div className="tg-give">
              <header className="tg-give__head">
                <span className="tg-give__hero" aria-hidden><TurkeyGlyph className="h-full w-full" /></span>
                <div className="tg-give__head-text tg-give__head-text--snug">
                  <DialogTitle className="tg-give__title">{title}</DialogTitle>
                </div>
                <TurkeyPosterButton />
              </header>
              <section className="tg-thanks">
                <ul className="tg-thanks__notes">
                  {notes.items.map((n) => <ReceivedNote key={n.id} note={n} />)}
                </ul>
                {notes.more && <MoreNotes key={notes.more} onMore={() => void loadMore()} loading={loading} />}
              </section>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
