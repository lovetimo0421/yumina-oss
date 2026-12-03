import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { TurkeyGlyph, GiftLeaves, GiftVine } from "@/components/thanksgiving-decor";
import { useAuthGuard } from "@/hooks/use-auth-guard";
import { feedback } from "@/lib/feedback";
import { useChatStore } from "@/stores/chat";
import { useUserProfileStore } from "@/stores/user-profile";
import { giftReady, giftVisible, useThanksgivingStore } from "./thanksgiving-store";
import { ReceivedOnly, TurkeyGiving } from "./thanks-section";
import { TurkeyKeepsake } from "./turkey-keepsake";
import "./thanksgiving.css";

// Re-read now and then so the dot lights up soon after your first turn.
const REFRESH_MS = 5 * 60_000;
/** After this the event code stays quiet (no requests) until it is removed. */
const EVENT_OVER_AT = Date.parse("2026-12-10T00:00:00Z");

/** Loads the gift once per account, and keeps it current while the event (or its claim window) lasts. */
export function ThanksgivingBoot() {
  const accountKey = useUserProfileStore((s) => s.profile?.id ?? "guest");
  const load = useThanksgivingStore((s) => s.load);
  const startsAt = useThanksgivingStore((s) => s.state?.startsAt);
  const live = useThanksgivingStore((s) => !!s.state && !s.state.claimed && Date.now() < Date.parse(s.state.claimOpenUntil));
  const over = Date.now() > EVENT_OVER_AT;
  useEffect(() => { if (!over) void load(accountKey); }, [accountKey, load, over]);
  useEffect(() => {
    if (over || !live) return;
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void load(accountKey, true);
    }, REFRESH_MS);
    return () => clearInterval(id);
  }, [live, over, accountKey, load]);
  // The first reply of the event makes the gift collectable: ask again as soon as it lands,
  // so the turkey's dot and popup don't wait for the next poll or a page refresh.
  useEffect(() => {
    if (over) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = useChatStore.subscribe((now, before) => {
      if (!before.isStreaming || now.isStreaming) return;
      const state = useThanksgivingStore.getState().state;
      if (!state?.active || state.guest || state.played) return;
      clearTimeout(timer);
      timer = setTimeout(() => void load(accountKey, true), 1500);
    });
    return () => { unsubscribe(); clearTimeout(timer); };
  }, [over, accountKey, load]);
  // A tab left open before the start shows the turkey the moment the event opens.
  useEffect(() => {
    if (!startsAt) return;
    const wait = Date.parse(startsAt) - Date.now();
    if (wait <= 0 || wait > 86_400_000) return;
    const id = setTimeout(() => void load(accountKey, true), wait + 2_000);
    return () => clearTimeout(id);
  }, [startsAt, accountKey, load]);
  return (
    <>
      <ThanksgivingPopup />
      <TurkeyKeepsake userId={accountKey === "guest" ? null : accountKey} />
    </>
  );
}

/** The top-bar turkey: opens the gift, with a dot when it's ready to collect. */
export function ThanksgivingTopBarEntry() {
  const { t } = useTranslation("common");
  const state = useThanksgivingStore((s) => s.state);
  const load = useThanksgivingStore((s) => s.load);
  const setPopup = useThanksgivingStore((s) => s.setPopup);
  const accountKey = useUserProfileStore((s) => s.profile?.id ?? "guest");
  if (!state || !giftVisible(state)) return null;
  return (
    <button type="button" className="thanksgiving-entry" onClick={() => { setPopup("turkey"); if (!state.claimed) void load(accountKey, true); }} title={t("thanksgiving.gift.title")} aria-label={t("thanksgiving.gift.title")}>
      <TurkeyGlyph className="h-7 w-7" />
      {giftReady(state) && <span className="thanksgiving-entry__dot" aria-hidden />}
    </button>
  );
}

/**
 * The turkey popup, opened by the top-bar turkey or by a turkey notification ("got": straight to the
 * turkeys your cards got, even before the gift is collected or after the event).
 */
function ThanksgivingPopup() {
  const { t } = useTranslation("common");
  const { isAuthenticated, requireAuth } = useAuthGuard();
  const state = useThanksgivingStore((s) => s.state);
  const claim = useThanksgivingStore((s) => s.claim);
  const popup = useThanksgivingStore((s) => s.popup);
  const setPopup = useThanksgivingStore((s) => s.setPopup);
  const [busy, setBusy] = useState(false);
  if (!popup) return null;
  const ready = giftReady(state);
  const member = isAuthenticated && !state?.guest;
  // Once the gift is collected, the turkey opens the turkey giving instead.
  const giving = member && !!state?.claimed && !!state?.active;
  const wide = giving || (member && popup === "got");
  // The turkeys your cards got don't need the event: a turkey notification still opens them
  // after EVENT_OVER_AT, when the gift's own state is no longer loaded.
  if (!state && !wide) return null;
  const reward = state?.reward ?? 0;
  const status = !member ? t("thanksgiving.gift.signIn", { n: reward })
    : state?.claimed ? t("thanksgiving.gift.claimed", { n: reward })
      : state?.played ? t("thanksgiving.gift.ready", { n: reward })
        : t("thanksgiving.gift.playFirst", { n: reward });

  const onClaim = async () => {
    if (!isAuthenticated) { requireAuth("collect the Thanksgiving gift"); return; }
    setBusy(true);
    const r = await claim();
    setBusy(false);
    if (r.ok) feedback.notice(t("thanksgiving.gift.got", { n: r.amount }));
    else if (r.code !== "already" && r.code !== "GIFT_PLAY_FIRST") feedback.error(t("thanksgiving.failed"));
  };

  return (
    <Dialog open onOpenChange={(next) => { if (!next) setPopup(null); }}>
      <DialogContent
        className={wide
          ? "thanksgiving-gift thanksgiving-gift--wide max-h-[88vh] w-[calc(100%-1.5rem)] max-w-[780px] overflow-y-auto p-0"
          : "thanksgiving-gift max-h-[88vh] max-w-[360px] overflow-y-auto p-0"}
        overlayClassName="thanksgiving-gift-overlay">
        <GiftLeaves />
        <GiftVine />
        <span className="thanksgiving-gift__glow" aria-hidden />
        {wide ? (
          <>
            <DialogTitle className="sr-only">{t("thanksgiving.turkey.title")}</DialogTitle>
            <DialogDescription className="sr-only">{t("thanksgiving.turkey.perTurkey", { n: 20 })}</DialogDescription>
            <TurkeyGiving canGive={giving} startTab={popup === "got" ? "got" : "give"} />
          </>
        ) : (
        <>
        <img src="/thanksgiving/mushies/toast.webp" alt="" className="thanksgiving-gift__mushie" decoding="async" draggable={false} />
        <DialogTitle className="thanksgiving-gift__title">{t("thanksgiving.gift.title")}</DialogTitle>
        <DialogDescription className="thanksgiving-gift__line">{status}</DialogDescription>
        {ready && (
          <button type="button" className="thanksgiving-gift__claim" disabled={busy} onClick={() => void onClaim()}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}{t("thanksgiving.gift.claim", { n: reward })}
          </button>
        )}
        {!member && (
          <button type="button" className="thanksgiving-gift__claim" onClick={() => { setPopup(null); requireAuth("collect the Thanksgiving gift"); }}>
            {t("thanksgiving.gift.signInButton")}
          </button>
        )}
        {member && <ReceivedOnly />}
        </>
        )}
      </DialogContent>
    </Dialog>
  );
}

// The canteen's pickups are gone this year; their places in the pages render nothing.
export function ThanksgivingExtra(_props: { spot: string; size?: number; className?: string }) { return null; }
export function CanvasThanksgivingExtra(_props: { anchors: readonly unknown[] }) { return null; }
