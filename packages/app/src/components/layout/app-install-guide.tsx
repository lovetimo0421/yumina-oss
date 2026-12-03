import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { getLandingRoute } from "@/edition/routes";
import { isIOS } from "@/hooks/use-touch-device";
import { confirmInstalled } from "@/stores/app-install";

function mobileBrowser(ua: string, ios: boolean) {
  if (!ios && !/Android/i.test(ua)) return null;
  if (/MicroMessenger|FBAN|FBAV|Instagram|TikTok|BytedanceWebview|Line\/|; wv\)/i.test(ua)) return "external";
  if (ios) {
    if (/CriOS/i.test(ua)) return "iosChrome";
    return /Version\/.*Safari/i.test(ua) ? "safari" : "external";
  }
  if (/Firefox\//i.test(ua)) return "firefox";
  if (/EdgA|SamsungBrowser|OPR\/|UCBrowser/i.test(ua)) return "external";
  return /Chrome\//i.test(ua) ? "chrome" : "external";
}

export function currentInstallBrowser() {
  return mobileBrowser(navigator.userAgent, isIOS());
}

export function AppInstallGuide({ onClose, restoreFocus }: {
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const { t } = useTranslation();
  const [copyStatus, setCopyStatus] = useState<"copy" | "copied" | "copyManually">("copy");
  const ios = isIOS();
  const browser = currentInstallBrowser();
  const external = browser === "external";
  const browserName = !browser ? "" : external ? (ios ? "Safari" : "Chrome") :
    ({ safari: "Safari", iosChrome: "Chrome", chrome: "Chrome", firefox: "Firefox" } as const)[browser];
  const steps = ({
    safari: ["safariShare", "iosSelect", "iosAdd"],
    iosChrome: ["chromeShare", "iosSelect", "iosAdd"],
    chrome: ["androidMenu", "chromeSelect", "chromeAdd"],
    firefox: ["androidMenu", "firefoxSelect", "firefoxAdd"],
    external: ["copy", "externalOpen", "externalReturn"],
  } as const)[browser ?? "external"];
  const url = new URL(getLandingRoute(), window.location.origin).href;

  async function copyUrl() {
    try {
      await navigator.clipboard.writeText(url);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("copyManually");
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent mobileSheet className="border-white/15 bg-[#252329] text-[#f4eee7]"
        onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus(); }}>
        <DialogDescription className="pr-10 text-sm text-[#e6ce9e]">{browser ? `${ios ? "iOS" : "Android"} · ${browserName}` : t("nav.installApp")}</DialogDescription>
        <DialogTitle>{external ? t("installCard.openIn", { browser: browserName }) : t("installCard.title")}</DialogTitle>
        {browser ? <ol className="list-decimal space-y-3 pl-5 text-sm leading-relaxed marker:font-semibold marker:text-[#e6ce9e]">
          {steps.map(step => <li key={step} className="pl-1">{t(`installCard.${step}`, { browser: browserName, title: t("installCard.title") })}</li>)}
        </ol> : <p>{t("installApp.browserInstructions")}</p>}
        {external ? (
          <div className="grid gap-2">
            <input aria-label="URL" readOnly value={url} onFocus={event => event.target.select()} className="rounded-md bg-white/5 p-2 text-sm" />
            <button type="button" onClick={copyUrl} className="min-h-11 rounded-full border border-white/20">{t(`installCard.${copyStatus}`)}</button>
          </div>
        ) : (
          <>
            {browser && <details className="border-y border-white/15 text-sm text-[#c6bfbd]">
              <summary className="cursor-pointer py-3">{t("installCard.help")}</summary>
              <p className="pb-3">{t(`installCard.${browser}Help`)}</p>
            </details>}
            <button type="button" onClick={() => { confirmInstalled(); onClose(); }} className="min-h-11 rounded-full border border-[#e3c89850] bg-[#d4b4791f] text-[#f0d8a5]">{t("installCard.confirm")}</button>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
