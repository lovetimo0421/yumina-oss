import { useRef, useState } from "react";
import { ChevronRight, X } from "lucide-react";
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
    <section aria-label={t("installCard.title")} className={cn("relative rounded-[14px] border border-white/15 py-1.5 pl-[13px] pr-11 text-[#f6f1e9] md:hidden", className)}
      style={{ background: "linear-gradient(100deg,rgba(28,25,31,.94),rgba(34,29,34,.75) 46%,rgba(34,29,34,.06))" }}>
      <button type="button" ref={launchButton} onClick={openInstall}
        className="flex min-h-[54px] w-full items-center gap-2.5 rounded-lg text-left text-xl leading-snug font-semibold">
        <img src="/apple-touch-icon.png" alt="" width={36} height={36} className="shrink-0 rounded-[9px] ring-1 ring-white/10" />
        <span>{t("installCard.title")}</span>
        <ChevronRight size={16} aria-hidden className="ml-auto shrink-0 text-[#e3c898]" />
      </button>
      <button type="button" onClick={dismissInstallCard} aria-label={t("installCard.dismiss")}
        className="absolute top-0 right-0 grid size-11 place-items-center rounded-xl text-[#c1b8b5] hover:bg-white/5">
        <X size={16} aria-hidden />
      </button>
      {guideOpen && <AppInstallGuide onClose={() => setGuideOpen(false)} restoreFocus={() => launchButton.current?.focus()} />}
    </section>
  );
}
