import { useRef, useState } from "react";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { AppInstallGuide, currentInstallBrowser } from "./app-install-guide";
import { cn } from "@/lib/utils";
import { dismissInstallCard, requestAppInstall, useAppInstall } from "@/stores/app-install";

export function MobileInstallCard({ className }: { className?: string }) {
  const { t } = useTranslation();
  const { installed, dismissed } = useAppInstall();
  const [guideOpen, setGuideOpen] = useState(false);
  const launchButton = useRef<HTMLButtonElement>(null);
  if (!currentInstallBrowser() || installed || dismissed) return null;

  async function openInstall() {
    if (await requestAppInstall() === "manual") {
      setGuideOpen(true);
    }
  }

  return (
    <section aria-label={t("installCard.title")} className={cn("relative flex items-center rounded-2xl bg-white/[0.06] text-[#f6f1e9] backdrop-blur-md md:hidden", className)}>
      {/* One quiet row: the mark, the sentence, and a way to put it away. The whole row opens the steps. */}
      <button type="button" ref={launchButton} onClick={openInstall}
        className="flex min-h-[52px] min-w-0 flex-1 items-center gap-3 rounded-2xl py-2 pl-4 pr-1 text-left text-[15px] font-semibold leading-snug">
        <img src="/logo.png" alt="" width={26} height={26} className="h-[26px] w-[26px] shrink-0 object-contain" />
        <span className="min-w-0">{t("installCard.title")}</span>
      </button>
      <button type="button" onClick={dismissInstallCard} aria-label={t("installCard.dismiss")}
        className="grid size-11 shrink-0 place-items-center rounded-2xl text-white/40 transition-colors hover:text-white/70">
        <X size={15} aria-hidden />
      </button>
      {guideOpen && <AppInstallGuide onClose={() => setGuideOpen(false)} restoreFocus={() => launchButton.current?.focus()} />}
    </section>
  );
}
