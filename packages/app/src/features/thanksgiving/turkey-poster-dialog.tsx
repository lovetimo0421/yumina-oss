import { useEffect, useMemo, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Download, ImageIcon, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { GiftLeaves, GiftVine } from "@/components/thanksgiving-decor";
import { TurkeyGlyph } from "@/components/turkey-glyph";
import { thumbnailImageUrl } from "@/lib/asset-url";
import { coverShouldBlur } from "@/lib/cover-blur";
import { getCreatorHubUrl, isCreatorHost } from "@/lib/creator-hub-url";
import { feedback } from "@/lib/feedback";
import { fetchNotedTurkeys, fetchThanksSummary, type NotesPage, type ThanksSummary } from "./thanks-api";
import { POSTER_NOTES, defaultPosterNotes, renderTurkeyPoster, type TurkeyPosterData } from "./turkey-poster";
import "./thanksgiving.css";

const FILE_NAME = "yumina-thanksgiving-2026.png";

/** Opens the keepsake poster. Sits wherever a maker looks at the turkeys their cards got. */
export function TurkeyPosterButton() {
  const { t } = useTranslation("common");
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="tg-poster-button" onClick={() => setOpen(true)}>
        <ImageIcon className="h-4 w-4" aria-hidden />{t("thanksgiving.poster.title")}
      </button>
      <TurkeyPosterDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

/**
 * A maker's Thanksgiving keepsake: a poster of the turkeys their cards got, to save.
 * With notes, the maker picks which (up to three) go on it. `ended` is the one time it opens by
 * itself after the event, and says where to find it again.
 */
export function TurkeyPosterDialog({ open, onOpenChange, ended = false }: { open: boolean; onOpenChange: (open: boolean) => void; ended?: boolean }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && <PosterContent ended={ended} />}
    </Dialog>
  );
}

function PosterContent({ ended }: { ended: boolean }) {
  const { t, i18n } = useTranslation("common");
  const [summary, setSummary] = useState<ThanksSummary | null>(null);
  const [page, setPage] = useState<NotesPage>({ items: [], more: null });
  const [picked, setPicked] = useState<string[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [image, setImage] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const shown = useRef<string | null>(null);

  useEffect(() => {
    let live = true;
    void Promise.all([fetchThanksSummary(), fetchNotedTurkeys()]).then(([s, p]) => {
      if (!live) return;
      if (!s) { setFailed(true); return; }
      setSummary(s);
      if (p) {
        setPage(p);
        setPicked(defaultPosterNotes(p.items).map((n) => n.id));
      }
    });
    return () => { live = false; };
  }, []);

  const data = useMemo<TurkeyPosterData | null>(() => {
    if (!summary) return null;
    const handle = summary.maker.username ? `@${summary.maker.username}` : null;
    const name = summary.maker.name || handle || "";
    return {
      brand: t("thanksgiving.poster.brand"),
      name,
      // A maker whose name is their handle is named once.
      handle: handle && handle.slice(1).toLowerCase() !== name.toLowerCase() ? handle : null,
      avatar: summary.maker.image ? thumbnailImageUrl(summary.maker.image, 320) ?? summary.maker.image : null,
      lead: t("thanksgiving.poster.lead"),
      turkeys: summary.turkeys.toLocaleString(i18n.language),
      unit: t("thanksgiving.poster.unit", { count: summary.turkeys }),
      players: summary.players > 0 ? t("thanksgiving.poster.players", { count: summary.players }) : "",
      notes: picked.flatMap((id) => {
        const note = page.items.find((n) => n.id === id);
        return note ? [{ text: note.note, from: t("thanksgiving.poster.from", { world: note.worldName }) }] : [];
      }),
      // A cover the site would blur stays off a picture made to be posted.
      cards: summary.cards.map((c) => ({
        name: c.name,
        cover: c.thumbnailUrl && !coverShouldBlur(c) ? thumbnailImageUrl(c.thumbnailUrl, 600) ?? null : null,
        count: `×${c.turkeys}`,
      })),
      caption: t("thanksgiving.poster.caption"),
      link: handle ? `yumina.io/${handle}` : "yumina.io",
      art: "/thanksgiving/mushies/toast.webp",
    };
  }, [summary, page.items, picked, t, i18n.language]);

  // Redraw on every change; the picture on screen stays until the next one is ready.
  useEffect(() => {
    if (!data) return;
    let live = true;
    renderTurkeyPoster(data).then((blob) => {
      if (!live) return;
      const src = URL.createObjectURL(blob);
      if (shown.current) URL.revokeObjectURL(shown.current);
      shown.current = src;
      setImage(src);
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [data]);
  useEffect(() => () => { if (shown.current) URL.revokeObjectURL(shown.current); }, []);
  useEffect(() => { if (failed) feedback.error(t("thanksgiving.poster.failed")); }, [failed, t]);

  const toggle = (id: string) => setPicked((cur) => (
    cur.includes(id) ? cur.filter((x) => x !== id) : cur.length >= POSTER_NOTES ? cur : [...cur, id]
  ));
  const more = async () => {
    if (!page.more || loadingMore) return;
    setLoadingMore(true);
    const next = await fetchNotedTurkeys(page.more);
    setLoadingMore(false);
    if (!next) return;
    setPage((cur) => {
      const seen = new Set(cur.items.map((n) => n.id));
      return { items: [...cur.items, ...next.items.filter((n) => !seen.has(n.id))], more: next.more };
    });
  };
  const download = () => {
    if (!image) return;
    const a = document.createElement("a");
    a.href = image;
    a.download = FILE_NAME;
    a.click();
  };

  const choosing = page.items.length > 0;
  // The same warm glass as the turkey popup, with the poster lying on it like a print.
  return (
    <DialogContent aria-describedby={undefined}
      className={`thanksgiving-gift thanksgiving-gift--wide tg-poster max-h-[92vh] w-[calc(100%-1.5rem)] ${choosing ? "max-w-[820px]" : "max-w-[460px]"} overflow-y-auto p-0`}
      overlayClassName="thanksgiving-gift-overlay">
      <GiftLeaves />
      <GiftVine />
      <span className="thanksgiving-gift__glow" aria-hidden />
      <div className="tg-give">
        <header className="tg-give__head">
          <span className="tg-give__hero" aria-hidden><TurkeyGlyph className="h-full w-full" /></span>
          <div className="tg-give__head-text">
            <DialogTitle className="tg-give__title">{t("thanksgiving.poster.title")}</DialogTitle>
            {ended && (
              <p className="tg-give__sub tg-poster__ended" data-turkey-poster-ended>
                <Trans t={t} i18nKey="thanksgiving.poster.ended" components={{
                  hub: isCreatorHost() ? <span /> : <a href={getCreatorHubUrl()} target="_blank" rel="noreferrer" />,
                }} />
              </p>
            )}
          </div>
        </header>
        <div className={choosing ? "tg-poster__cols" : "tg-poster__cols tg-poster__cols--one"}>
          <div className="tg-poster__print">
            {image
              ? <img src={image} alt="" data-turkey-poster />
              : <span className="tg-poster__wait">{failed ? t("thanksgiving.poster.failed") : <Loader2 className="h-5 w-5 animate-spin" />}</span>}
          </div>
          <div className="tg-poster__side">
            {choosing && (
              <div className="tg-poster__pick">
                <div className="tg-poster__pick-head">
                  <span>{t("thanksgiving.poster.pick")}</span>
                  <span className="tabular-nums">{picked.length}/{POSTER_NOTES}</span>
                </div>
                <ul className="tg-poster__notes">
                  {page.items.map((n) => {
                    const on = picked.includes(n.id);
                    return (
                      <li key={n.id}>
                        {/* On the poster a note is a slip of paper with a turkey on its corner; so is a picked one here. */}
                        <button type="button" aria-pressed={on} disabled={!on && picked.length >= POSTER_NOTES} onClick={() => toggle(n.id)}
                          className={on ? "tg-poster__note is-on" : "tg-poster__note"}>
                          <span className="tg-poster__note-text">{n.note}</span>
                          <span className="tg-poster__note-card">{n.worldName}</span>
                          {on && <TurkeyGlyph className="tg-poster__note-stamp" />}
                        </button>
                      </li>
                    );
                  })}
                  {page.more && (
                    <li>
                      <button type="button" className="tg-thanks__more" disabled={loadingMore} onClick={() => void more()}>
                        {loadingMore ? <Loader2 className="h-4 w-4 animate-spin" /> : t("thanksgiving.thanks.more")}
                      </button>
                    </li>
                  )}
                </ul>
              </div>
            )}
            <button type="button" className="thanksgiving-gift__claim tg-poster__save" disabled={!image} onClick={download}>
              <Download className="h-4 w-4" />{t("thanksgiving.poster.save")}
            </button>
          </div>
        </div>
      </div>
    </DialogContent>
  );
}
