/** Development-only harness: the creator page's Club tab as the club guide's screenshot shows it (a sample creator, a sample club). No account or API. */
import { createRoot } from "react-dom/client";
import { Eye, ArrowLeft } from "lucide-react";
import "../preview.css";
import "@/features/creator/creator-page.css";
import "@/features/creator/creator-earnings.css";
import "@/features/creator/club.css";
import "@/features/creator/club-desk.css";
import { CREATOR_BACKDROP, CreatorGreeting, CreatorHero, CreatorTabBar, PAGE_COPY } from "@/features/creator/creator-page";
import { DESK_COPY } from "@/features/creator/club-desk-copy";
import { GUIDE_COPY } from "@/features/creator/club-guide";
import { DeskNav } from "@/features/creator/club-desk";

type Lang = "en" | "zh" | "es" | "ja" | "ko" | "id" | "ru";
const lang = (new URLSearchParams(location.search).get("lang") ?? "en") as Lang;
// the screenshot was taken in the morning
Date.prototype.getHours = () => 9;
const page = PAGE_COPY[lang], desk = DESK_COPY[lang], guide = GUIDE_COPY[lang];
// the top bar's words, from the app's own locale files; the sample club's name as the guide's screenshots have it
const creatorWords = import.meta.glob<{ default: { shell: { backToYumina: string; creatorDashboard: string } } }>("../../src/locales/*/creator.json", { eager: true });
const commonWords = import.meta.glob<{ default: { nav: { mods: string } } }>("../../src/locales/*/common.json", { eager: true });
const shell = creatorWords[`../../src/locales/${lang}/creator.json`]!.default.shell;
const CLUB: Record<Lang, string> = { en: "Lighthouse Club", zh: "灯塔社", es: "Club del Faro", ja: "灯台クラブ", ko: "등대 클럽", id: "Klub Mercusuar", ru: "Клуб Маяка" };
const bar = { back: shell.backToYumina, mark: shell.creatorDashboard, mods: commonWords[`../../src/locales/${lang}/common.json`]?.default.nav?.mods || commonWords["../../src/locales/en/common.json"]!.default.nav.mods, club: CLUB[lang] };

// drawn once its pictures are in, so a screenshot never catches it half loaded
await Promise.all([CREATOR_BACKDROP.hero, CREATOR_BACKDROP.soft, "/economy/creator-hills-v1.jpg", "/logo.png"].map((src) => { const image = new Image(); image.src = src; return image.decode().catch(() => {}); }));

createRoot(document.getElementById("root")!).render(
  <div className="cp-shell flex w-full flex-col overflow-hidden" style={{ background: "#0e0d11", height: "100dvh" }}>
    <div className="cp-backdrop" aria-hidden="true" style={{ backgroundImage: `url(${JSON.stringify(CREATOR_BACKDROP.soft)})` }} />
    <header className="cp-bar">
      <span className="cp-bar-back"><ArrowLeft className="h-3.5 w-3.5" /><span>{bar.back}</span></span>
      <span className="cp-bar-mark"><img src="/logo.png" alt="" width={22} height={22} />{bar.mark}</span>
      <div className="ml-auto flex items-center gap-2"><span className="cp-bar-link">{bar.mods}</span></div>
    </header>
    <main className="min-h-0 flex-1 overflow-y-auto">
      <CreatorHero backdrop={CREATOR_BACKDROP}><CreatorGreeting copy={page} name="Mika" line={page.published(1)} /></CreatorHero>
      <div className="cp-tabs-at"><CreatorTabBar copy={page} tabs={["overview", "works", "club", "earnings"]} tab="club" onTab={() => {}} /></div>
      <div className="cp-page mx-auto w-full max-w-[1100px] px-4 pb-10 pt-6 sm:px-8">
        <section className="earn-pool club-guide" aria-label={guide.yours}>
          <div className="earn-band earn-band--low">
            <img src="/economy/creator-hills-v1.jpg" alt="" decoding="async" />
            <div><h2>{guide.yours}</h2><p className="club-guide-name">{bar.club}</p></div>
            <div className="club-desk-band-acts">
              <button type="button" className="club-desk-ghost"><Eye size={15} />{desk.preview}</button>
              <button type="button" className="earn-primary">{guide.share}</button>
            </div>
          </div>
          <DeskNav words={desk} tab="overview" onTab={() => {}} />
          <div style={{ height: 420 }} />
        </section>
      </div>
    </main>
  </div>,
);
void document.fonts.ready.then(() => { document.title = "ready"; });
