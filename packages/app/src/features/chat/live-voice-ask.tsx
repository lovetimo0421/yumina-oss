import { useTranslation } from "react-i18next";
import { UserRound } from "lucide-react";
import { displayCharacterName, liveCharacters, type WorldEntry } from "@yumina/engine";
import { TTS_LIVE_ASKED_PREF, isTtsOptedIn, isValidTtsVoice } from "@yumina/shared";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { resolveImageUrl } from "@/lib/asset-url";

export interface LiveVoiceSubject { name: string; portrait: string | null }

/**
 * Who the one-time "hear her?" ask is about: the first live character on the card that has a voice of her own, while
 * the player's readout is off and they were never asked. Null otherwise.
 */
export function liveVoiceAskSubject(
  entries: ReadonlyArray<WorldEntry> | undefined,
  preferences: Record<string, unknown> | null | undefined,
): LiveVoiceSubject | null {
  const prefs = preferences ?? {};
  if (isTtsOptedIn(prefs) || prefs[TTS_LIVE_ASKED_PREF] === true) return null;
  const her = liveCharacters(entries ? [...entries] : []).find((e) => typeof e.voice === "string" && isValidTtsVoice(e.voice));
  if (!her) return null;
  const name = displayCharacterName(her.name);
  return name ? { name, portrait: resolveImageUrl(her.portrait) ?? null } : null;
}

/** Asked once on a card whose live character has a voice: her face, one line on what it costs, 不用 / 听. */
export function LiveVoiceAskDialog({ subject, open, onAnswer, onDismiss }: {
  subject: LiveVoiceSubject | null;
  open: boolean;
  onAnswer: (listen: boolean) => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation("chat");
  if (!subject) return null;
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onDismiss(); }}>
      <DialogContent className="max-w-xs">
        <div className="flex flex-col items-center gap-3 pt-1 text-center">
          <div className="flex h-16 w-16 items-center justify-center overflow-hidden rounded-full border border-border bg-card">
            {subject.portrait
              ? <img src={subject.portrait} alt="" draggable={false} className="h-full w-full object-cover object-top" />
              : <UserRound aria-hidden="true" className="h-6 w-6 text-muted-foreground" />}
          </div>
          <DialogHeader>
            <DialogTitle className="text-center text-lg">{t("tts.liveAsk.title", { name: subject.name })}</DialogTitle>
            <DialogDescription className="text-center text-xs text-muted-foreground">{t("tts.liveAsk.body")}</DialogDescription>
          </DialogHeader>
        </div>
        <div className="mt-1 grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => onAnswer(false)}
            className="min-h-11 rounded-xl border border-white/10 bg-white/[0.03] px-3 text-sm font-medium text-foreground/75 transition-colors hover:border-white/25 hover:bg-white/[0.07] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            {t("tts.liveAsk.no")}
          </button>
          <button
            type="button"
            onClick={() => onAnswer(true)}
            className="min-h-11 rounded-xl border border-gold/40 bg-gold/10 px-3 text-sm font-medium text-gold transition-colors hover:border-gold/70 hover:bg-gold/20 active:bg-gold/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            {t("tts.liveAsk.yes")}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
