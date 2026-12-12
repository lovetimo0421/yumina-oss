/** Development-only harness: the creator page's real frame (wash, top bar, painting, greeting, tabs) with a sample name. No account or API. */
import { createRoot } from "react-dom/client";
import "../preview.css";
import "@/features/creator/creator-page.css";
import { CREATOR_BACKDROP, CreatorGreeting, CreatorHero, CreatorTabBar, PAGE_COPY } from "@/features/creator/creator-page";

const copy = PAGE_COPY.en;
createRoot(document.getElementById("root")!).render(
  <div className="cp-shell flex w-full flex-col overflow-hidden" style={{ background: "#0e0d11", height: "100dvh" }}>
    <div className="cp-backdrop" aria-hidden="true" style={{ backgroundImage: `url(${JSON.stringify(CREATOR_BACKDROP.soft)})` }} />
    <header className="cp-bar">
      <span className="cp-bar-back">← Back to Yumina</span>
      <span className="cp-bar-mark"><img src="/logo.png" alt="" width={22} height={22} />Creator Dashboard</span>
    </header>
    <main className="min-h-0 flex-1 overflow-y-auto">
      <CreatorHero backdrop={CREATOR_BACKDROP}><CreatorGreeting copy={copy} name="Lovetimo" line={copy.players(56)} /></CreatorHero>
      <div className="cp-tabs-at"><CreatorTabBar copy={copy} tabs={["overview", "works", "club", "earnings"]} tab="works" onTab={() => {}} /></div>
      <div className="cp-page mx-auto w-full max-w-[1100px] px-4 pb-10 pt-6 sm:px-8">
        <div className="cp-chips"><button type="button" aria-pressed="true">All <i>4</i></button><button type="button" aria-pressed="false">English <i>2</i></button><button type="button" aria-pressed="false">한국어 <i>2</i></button></div>
        <div className="cp-card cp-rollup">
          {[["4", "Worlds"], ["962", "Plays"], ["48", "Favorites"], ["508", "Messages"], ["5.00", "Avg rating"]].map(([n, label]) => <div key={label}><b>{n}</b><span>{label}</span></div>)}
        </div>
        <div className="cp-worlds">
          {["Waiting for Godot", "Krew.io", "A Quiet Letter", "Mushroom Tavern"].map((name) => (
            <button key={name} type="button" className="cp-card cp-card-hover cp-world">
              <div className="cp-cover" />
              <div className="cp-world-body"><div className="cp-world-name"><b>{name}</b><span className="cp-lang">EN</span></div><div className="cp-world-stats"><span>181</span><span>9</span><span>508</span></div></div>
            </button>
          ))}
        </div>
      </div>
    </main>
  </div>,
);
