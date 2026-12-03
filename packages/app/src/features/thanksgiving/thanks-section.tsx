import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { TurkeyGlyph } from "@/components/turkey-glyph";
import { useBlurSensitive } from "@/hooks/use-blur-sensitive";
import { thumbnailImageUrl } from "@/lib/asset-url";
import { coverShouldBlur } from "@/lib/cover-blur";
import { feedback } from "@/lib/feedback";
import { useThanksgivingStore, type ThanksReceived, type TurkeyCard } from "./thanksgiving-store";
import { TurkeyPosterButton } from "./turkey-poster-dialog";

/**
 * The turkey popup once the gift is collected: one tile per maker whose card
 * you really played, a bar to give them one or more turkeys with a note, and
 * the turkeys your own cards got. Without turkeys to give (gift not collected, or the event over) it is just those.
 */
export function TurkeyGiving({ canGive = true, startTab = "give" }: { canGive?: boolean; startTab?: "give" | "got" }) {
  const { t } = useTranslation("common");
  const thanks = useThanksgivingStore((s) => s.thanks);
  const loadThanks = useThanksgivingStore((s) => s.loadThanks);
  const [picked, setPicked] = useState<string | null>(null);
  const [tab, setTab] = useState<"give" | "got">(startTab);
  useEffect(() => { void loadThanks(); }, [loadThanks]);

  if (!thanks) {
    return <div className="tg-give__loading"><Loader2 className="h-5 w-5 animate-spin" /></div>;
  }
  const card = thanks.cards.find((c) => c.id === picked) ?? null;
  const giving = thanks.open && canGive;
  const showTabs = giving && thanks.receivedTotal > 0;
  const view = giving ? tab : "got";

  return (
    <div className="tg-give">
      <header className="tg-give__head">
        <span className="tg-give__hero" aria-hidden><TurkeyGlyph className="h-full w-full" /></span>
        <div className="tg-give__head-text">
          {giving ? (
            <>
              <h2 className="tg-give__title">{t("thanksgiving.turkey.title")}</h2>
              <p className="tg-give__sub">{t("thanksgiving.turkey.perTurkey", { n: thanks.perTurkey })}</p>
            </>
          ) : (
            <h2 className="tg-give__title">{t("thanksgiving.thanks.received", { count: thanks.receivedTotal })}</h2>
          )}
        </div>
        {giving && (
          <div className="tg-give__pips" aria-label={t("thanksgiving.turkey.left", { n: thanks.left })}>
            {Array.from({ length: thanks.limit }, (_, i) => (
              <TurkeyGlyph key={i} className={i < thanks.left ? "tg-give__pip" : "tg-give__pip is-used"} />
            ))}
            <span className="tg-give__left">{t("thanksgiving.turkey.left", { n: thanks.left })}</span>
          </div>
        )}
      </header>

      {showTabs && (
        <div className="tg-give__tabs" role="tablist">
          <button type="button" role="tab" aria-selected={view === "give"} className="tg-give__tab" onClick={() => setTab("give")}>
            {t("thanksgiving.turkey.tabGive")}
          </button>
          <button type="button" role="tab" aria-selected={view === "got"} className="tg-give__tab" onClick={() => { setTab("got"); setPicked(null); }}>
            {t("thanksgiving.turkey.tabGot", { count: thanks.receivedTotal })}
          </button>
        </div>
      )}

      {view === "give" ? (
        thanks.cards.length === 0 ? (
          <p className="tg-give__empty">{t("thanksgiving.turkey.noCards")}</p>
        ) : (
          <>
            {thanks.left === 0 && <p className="tg-give__empty">{t("thanksgiving.turkey.allGiven", { n: thanks.limit })}</p>}
            <ul className="tg-give__grid">
              {thanks.cards.map((c) => (
                <MakerTile key={c.id} card={c} picked={picked === c.id} disabled={thanks.left === 0}
                  onPick={() => setPicked(picked === c.id ? null : c.id)} />
              ))}
            </ul>
          </>
        )
      ) : (
        <ReceivedNotes />
      )}

      {view === "give" && card && thanks.left > 0 && (
        <Compose key={card.id} card={card} left={thanks.left} perTurkey={thanks.perTurkey} onSent={() => setPicked(null)} />
      )}
    </div>
  );
}

function MakerTile({ card, picked, disabled, onPick }: { card: TurkeyCard; picked: boolean; disabled: boolean; onPick: () => void }) {
  const { t } = useTranslation("common");
  const blurSensitive = useBlurSensitive();
  const [broken, setBroken] = useState(false);
  return (
    <li>
      <button type="button" className={`tg-tile${picked ? " is-picked" : ""}${card.given > 0 ? " is-given" : ""}`}
        aria-pressed={picked} disabled={disabled} onClick={onPick} title={card.name}>
        <span className="tg-tile__cover">
          {card.thumbnailUrl
            ? <img src={thumbnailImageUrl(card.thumbnailUrl, 480)} alt="" loading="lazy" decoding="async"
                className={blurSensitive && coverShouldBlur(card) ? "is-blurred" : undefined} />
            : <span className="tg-tile__initial">{card.name.slice(0, 1)}</span>}
          {card.given > 0 && (
            <span className="tg-tile__done"><TurkeyGlyph className="h-4 w-4" />{t("thanksgiving.turkey.given", { count: card.given })}</span>
          )}
          {picked && <span className="tg-tile__badge" aria-hidden><TurkeyGlyph className="h-full w-full" /></span>}
        </span>
        <span className="tg-tile__meta">
          <span className="tg-tile__avatar">
            {card.makerImage && !broken
              ? <img src={card.makerImage} alt="" onError={() => setBroken(true)} />
              : <span>{(card.maker || "?").slice(0, 1)}</span>}
          </span>
          <span className="tg-tile__text">
            <span className="tg-tile__maker">{card.maker}</span>
            <span className="tg-tile__card">{card.name}</span>
          </span>
        </span>
      </button>
    </li>
  );
}

function Compose({ card, left, perTurkey, onSent }: { card: TurkeyCard; left: number; perTurkey: number; onSent: () => void }) {
  const { t } = useTranslation("common");
  const sendThanks = useThanksgivingStore((s) => s.sendThanks);
  const [note, setNote] = useState("");
  const [count, setCount] = useState(1);
  const [busy, setBusy] = useState(false);
  const n = Math.min(count, left);
  const send = async () => {
    if (busy) return;
    setBusy(true);
    const r = await sendThanks(card.id, note.trim(), n);
    setBusy(false);
    if (r.ok) {
      feedback.notice(t("thanksgiving.turkey.sent", { count: r.count, n: r.reward }));
      onSent();
    } else {
      feedback.error(t("thanksgiving.failed"));
    }
  };
  return (
    <div className="tg-give__bar">
      <span className="tg-give__to">{t("thanksgiving.turkey.to", { name: card.maker })}</span>
      <div className="tg-give__count" role="radiogroup" aria-label={t("thanksgiving.turkey.howMany")}>
        <TurkeyGlyph className="tg-give__count-icon" />
        {Array.from({ length: left }, (_, i) => i + 1).map((k) => (
          <button key={k} type="button" role="radio" aria-checked={n === k} className={n === k ? "is-on" : undefined} onClick={() => setCount(k)}>
            {k}
          </button>
        ))}
      </div>
      <input
        value={note}
        onChange={(e) => setNote(e.target.value.slice(0, 140))}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void send(); }}
        maxLength={140}
        autoFocus
        placeholder={t("thanksgiving.turkey.placeholder", { name: card.name })}
      />
      <button type="button" className="thanksgiving-gift__claim tg-give__send" disabled={busy} onClick={() => void send()}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <TurkeyGlyph className="h-5 w-5" />}
        {t("thanksgiving.turkey.send", { count: n, n: n * perTurkey })}
      </button>
    </div>
  );
}

/** The turkeys this player's own cards got, each with its note, newest first; scrolling down loads more. */
export function ReceivedNotes({ title = false }: { title?: boolean }) {
  const { t } = useTranslation("common");
  const thanks = useThanksgivingStore((s) => s.thanks);
  const noted = useThanksgivingStore((s) => s.receivedNoted);
  const setNoted = useThanksgivingStore((s) => s.setReceivedNoted);
  if (!thanks || thanks.receivedTotal === 0) return null;
  return (
    <section className="tg-thanks">
      {title && <h3 className="tg-thanks__title">{t("thanksgiving.thanks.received", { count: thanks.receivedTotal })}</h3>}
      <div className="tg-thanks__bar">
        <div className="tg-thanks__filter" role="radiogroup">
          <button type="button" role="radio" aria-checked={!noted} className={noted ? undefined : "is-on"} onClick={() => void setNoted(false)}>
            {t("thanksgiving.thanks.filterAll")}
          </button>
          <button type="button" role="radio" aria-checked={noted} className={noted ? "is-on" : undefined} onClick={() => void setNoted(true)}>
            {t("thanksgiving.thanks.filterNoted")}
          </button>
        </div>
        <TurkeyPosterButton />
      </div>
      {noted && thanks.received.length === 0 && !thanks.receivedMore && <p className="tg-give__empty">{t("thanksgiving.thanks.noNotes")}</p>}
      <ul className="tg-thanks__notes">
        {thanks.received.map((r) => <ReceivedNote key={r.id} note={r} />)}
      </ul>
      {thanks.receivedMore && <MoreReceived key={thanks.receivedMore} />}
    </section>
  );
}

function MoreReceived() {
  const loadMore = useThanksgivingStore((s) => s.loadMoreReceived);
  const loading = useThanksgivingStore((s) => s.loadingMore);
  return <MoreNotes onMore={() => void loadMore()} loading={loading} />;
}

/** The end of the loaded list: loads the next page as it scrolls into view, or on a click. */
export function MoreNotes({ onMore, loading }: { onMore: () => void; loading: boolean }) {
  const { t } = useTranslation("common");
  const ref = useRef<HTMLButtonElement>(null);
  // The observer is set up once per page of the list; it always calls the newest loader.
  const more = useRef(onMore);
  useEffect(() => { more.current = onMore; });
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) more.current();
    }, { rootMargin: "240px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <button ref={ref} type="button" className="tg-thanks__more" disabled={loading} onClick={onMore}>
      {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : t("thanksgiving.thanks.more")}
    </button>
  );
}

/** Before the gift is collected the popup is the gift; a maker still sees the turkeys they got. */
export function ReceivedOnly() {
  const loadThanks = useThanksgivingStore((s) => s.loadThanks);
  useEffect(() => { void loadThanks(); }, [loadThanks]);
  return <ReceivedNotes title />;
}

export function ReceivedNote({ note }: { note: ThanksReceived }) {
  const { t } = useTranslation("common");
  const [broken, setBroken] = useState(false);
  return (
    <li className="tg-thanks__note">
      <span className="tg-thanks__avatar">
        {note.image && !broken ? <img src={note.image} alt="" onError={() => setBroken(true)} /> : <span>{note.from.slice(0, 1)}</span>}
      </span>
      <span className="tg-thanks__note-body">
        <span className="tg-thanks__note-head">
          {t("thanksgiving.thanks.noteHead", { name: note.from, world: note.worldName })}
          <span className="tg-thanks__count"><TurkeyGlyph className="h-4 w-4" />×{note.count}</span>
        </span>
        <span className={note.note ? "tg-thanks__note-text" : "tg-thanks__note-text is-empty"}>
          {note.note || t("thanksgiving.thanks.noNote")}
        </span>
      </span>
    </li>
  );
}
