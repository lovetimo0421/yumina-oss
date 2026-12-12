import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { answerRoomPassword, useRoomPassword } from "./room-panel-store";

/**
 * Mounted once in the app shell, beside the invite sheet. Finding and opening
 * rooms is the card page's 联机 tab; the only thing the platform asks over a
 * card is the password of a room it sent the player to.
 */
export function RoomPanelHost() {
  return <RoomPasswordPrompt />;
}

/** The password of a room the platform sent the player to (room-panel-store askRoomPassword). */
function RoomPasswordPrompt() {
  const { t } = useTranslation("common");
  const ask = useRoomPassword((s) => s.ask);
  return (
    <Dialog open={ask !== null} onOpenChange={(open) => !open && answerRoomPassword(null)}>
      {ask && (
        <DialogContent overlayClassName="z-[10040]" className="z-[10041] gap-4 border-[#262830] bg-[#17181D] sm:max-w-[22rem]" data-room-password="">
          <DialogTitle className="font-serif text-lg font-black text-[#FFF5D6]">{t("storyRoom.passwordRoom")}</DialogTitle>
          <DialogDescription className={cn("text-xs", ask.wrong ? "text-amber-300/90" : "sr-only")}>
            {ask.wrong ? t("storyRoom.passwordWrong") : t("storyRoom.passwordRoom")}
          </DialogDescription>
          <RoomPasswordForm key={ask.id} />
        </DialogContent>
      )}
    </Dialog>
  );
}

/** One question's field: a new question (a wrong try asks again) starts empty. */
function RoomPasswordForm() {
  const { t } = useTranslation("common");
  const [value, setValue] = useState("");
  return (
    <form
      className="flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (value) answerRoomPassword(value);
      }}
    >
      <input
        autoFocus
        type="password"
        value={value}
        maxLength={32}
        onChange={(e) => setValue(e.target.value)}
        aria-label={t("storyRoom.password")}
        placeholder={t("storyRoom.password")}
        autoComplete="off"
        className="h-11 min-w-0 flex-1 rounded-xl border border-white/10 bg-black/25 px-4 text-sm text-foreground outline-none transition-colors placeholder:text-white/30 focus:border-[#C9A25E]/60"
      />
      <button type="submit" disabled={!value} className="h-11 shrink-0 rounded-xl bg-[#C9A25E] px-4 text-sm font-bold text-[#1A1A22] transition-colors hover:bg-[#D8B26B] disabled:opacity-40">
        {t("storyRoom.join")}
      </button>
    </form>
  );
}
