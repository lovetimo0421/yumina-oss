import { useState } from "react";
import { useChatStore } from "@/stores/chat";
import { useUiStore } from "@/stores/ui";
import { useTranslation } from "react-i18next";
import { ExternalLink, MessageSquare, Phone } from "lucide-react";
import { create } from "zustand";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { COUNTRY_NAMES, HOTLINES, browserCountry, findAHelplineUrl, type Hotline } from "./care-hotlines";

/** Opened from the help card. Host page only: the card's buttons live here, not in the
 *  card's sandbox, so a card's own code can neither hide the card nor quiet the check. */
export const useCareHotlines = create<{ open: boolean; setOpen: (open: boolean) => void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

/** Whether "just the story" was pressed for this conversation in the last 24 hours (kept on this device). */
const muteKey = (sessionId: string) => `yumina:care-muted:${sessionId}`;
export function careMutedHere(sessionId: string): boolean {
  try {
    return Number(localStorage.getItem(muteKey(sessionId)) ?? 0) > Date.now();
  } catch {
    return false;
  }
}
export function rememberCareMute(sessionId: string): void {
  try {
    localStorage.setItem(muteKey(sessionId), String(Date.now() + 24 * 60 * 60 * 1000));
  } catch { /* private mode: the server still stops checking */ }
}

/** A warm cup with a little heart and steam: someone making you tea, not an alarm. */
function Tea() {
  return (
    <svg className="care-cup" viewBox="0 0 44 44" aria-hidden="true">
      <circle cx="22" cy="22" r="20" fill="var(--care-chip)" />
      <path className="care-steam" d="M18 9c-1.6 1.7 1.6 3.3 0 5" stroke="var(--care-soft)" strokeWidth="1.6" strokeLinecap="round" fill="none" />
      <path className="care-steam" d="M24 9c-1.6 1.7 1.6 3.3 0 5" stroke="var(--care-soft)" strokeWidth="1.6" strokeLinecap="round" fill="none" />
      <path d="M11.5 17h19v8.5a8 8 0 0 1-8 8h-3a8 8 0 0 1-8-8Z" fill="var(--care-accent)" />
      <path d="M30.5 19.5h1.8a3.4 3.4 0 0 1 0 6.8h-2.4" stroke="var(--care-accent)" strokeWidth="2.2" fill="none" />
      <path d="M21 28.2l-3-2.9a1.9 1.9 0 0 1 3-2.3 1.9 1.9 0 0 1 3 2.3Z" fill="var(--care-accent-ink)" opacity=".75" />
    </svg>
  );
}

function Line({ line }: { line: Hotline }) {
  const { t } = useTranslation("chat");
  return (
    <div className="care-line">
      <div className="care-line-name">{line.name}</div>
      {line.note && <div className="care-line-note">{line.note}</div>}
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <a href={`tel:${line.tel}`} className="care-call">
          <Phone className="h-4 w-4" aria-hidden="true" />
          {line.number}
        </a>
        {line.sms && (
          <a href={`sms:${line.tel}`} className="care-chip">
            <MessageSquare className="h-4 w-4" aria-hidden="true" />
            {t("care.text")}
          </a>
        )}
        {line.url && (
          <a href={line.url} target="_blank" rel="noopener noreferrer" className="care-chip">
            <ExternalLink className="h-4 w-4" aria-hidden="true" />
            {new URL(line.url).host}
          </a>
        )}
      </div>
    </div>
  );
}

export function CareHotlinesDialog() {
  const { t } = useTranslation("chat");
  const { open, setOpen } = useCareHotlines();
  const [country, setCountry] = useState<string | null>(() => browserCountry());
  // The player's own reading mode (Settings, reading appearance): the card and its sheet follow it.
  const mode = useUiStore((s) => s.playColorMode);
  const lines = country ? HOTLINES[country] : undefined;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        mobileSheet
        className="care-ui care-dialog gap-3 sm:max-w-md"
        data-care-mode={mode}
        // Land on the sheet itself, not the country picker: no ring flashing on a control nobody chose.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement | null)?.focus();
        }}
      >
        <div className="flex items-center gap-3 pr-8">
          <Tea />
          <div className="min-w-0">
            <DialogTitle className="care-title">{t("care.title")}</DialogTitle>
            <DialogDescription className="care-body">{t("care.subtitle")}</DialogDescription>
          </div>
        </div>
        <div className="flex flex-col gap-2.5">
          {lines?.map((line) => <Line key={line.tel} line={line} />)}
          <a href={findAHelplineUrl(lines ? null : country)} target="_blank" rel="noopener noreferrer" className="care-chip justify-center">
            <ExternalLink className="h-4 w-4" aria-hidden="true" />
            {lines ? t("care.otherCountry") : t("care.findLine")}
          </a>
          <label className="care-quiet-text flex items-center justify-between gap-2">
            {t("care.notHere")}
            <select value={country ?? ""} onChange={(e) => setCountry(e.target.value || null)} className="care-select">
              <option value="">{t("care.elsewhere")}</option>
              {Object.keys(HOTLINES).map((cc) => <option key={cc} value={cc}>{COUNTRY_NAMES[cc] ?? cc}</option>)}
            </select>
          </label>
          <p className="care-quiet-text">{t("care.emergency")}</p>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Open the hotline list (a real click on the card) and count it for the yearly report. */
function openHotlines(sessionId: string) {
  useCareHotlines.getState().setOpen(true);
  void fetch(`/api/sessions/${encodeURIComponent(sessionId)}/care/hotlines-opened`, { method: "POST", credentials: "include" }).catch(() => {});
}

/** The same kaomoji in every language: it is the friend's face, not a word. */
const KAOMOJI = "(っ´ω`)っ";

/**
 * The help card (server lib/care-check.ts): over the top of the play area when
 * the latest reply answers a player message that read as a real-life risk.
 * It goes away with the next reply, or for 24 hours with "just the story".
 */
export function CareCard({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation("chat");
  const level = useChatStore((state) => {
    // Only the player's own live conversation (not a replay, a shared view or a preview).
    if (state.isStreaming || state.readOnly || state.session?.id !== sessionId) return null;
    const last = state.messages[state.messages.length - 1];
    if (!last || last.role !== "assistant") return null;
    const care = last.swipes?.[last.activeSwipeIndex ?? 0]?.care;
    return care === "concern" || care === "crisis" ? care : null;
  });
  const mode = useUiStore((s) => s.playColorMode);
  const [muted, setMuted] = useState(() => careMutedHere(sessionId));
  const [leaving, setLeaving] = useState(false);
  if (!level || muted) return null;
  const justTheStory = () => {
    rememberCareMute(sessionId);
    void fetch(`/api/sessions/${encodeURIComponent(sessionId)}/care/mute`, { method: "POST", credentials: "include" }).catch(() => {});
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      setMuted(true);
      return;
    }
    setLeaving(true);
    window.setTimeout(() => setMuted(true), 220);
  };
  return (
    <div className="pointer-events-none absolute inset-x-0 top-3 z-40 flex justify-center px-3 sm:px-4">
      <div
        role="note"
        data-care={level}
        data-care-mode={mode}
        data-leaving={leaving || undefined}
        className="care-ui care-card pointer-events-auto w-full max-w-md"
      >
        <div className="flex items-start gap-3">
          <Tea />
          <div className="min-w-0 flex-1">
            <p className="care-title">
              {t("care.cardTitle")}
              <span className="care-kao" aria-hidden="true">{KAOMOJI}</span>
            </p>
            <p className="care-body">{t("care.card")}</p>
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <button type="button" onClick={() => openHotlines(sessionId)} className="care-btn care-btn-main">
                {t("care.seeHotlines")}
              </button>
              <button type="button" onClick={justTheStory} className="care-btn care-btn-quiet">
                {t("care.justStory")}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
