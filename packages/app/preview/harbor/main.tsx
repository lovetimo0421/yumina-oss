import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { levelFromXp, levelNeeds, LEVEL_REWARDS } from "@yumina/shared";
import { HarborHome, type HarborQuest } from "../../src/features/quests/economy/harbor-home";
import { HARBOR_COPY } from "../../src/features/quests/economy/harbor-copy";
import { LEVEL_COPY } from "../../src/features/quests/economy/level-mark";
import type { EcoLang } from "../../src/features/quests/economy/economy-lang";

// The harbor with sample numbers. ?level=17 sets the level, ?waiting=3 leaves that many rewards unclaimed (the
// highest reached), ?open=level opens the level card, ?lang=zh draws another language.
const query = new URLSearchParams(window.location.search);
const lang = (query.get("lang") ?? "en") as EcoLang;
const startLevel = Number(query.get("level") ?? 17);
const quest = (key: string, title: string, at: number, of: number, reward: number, xp: number, ready = false): HarborQuest => ({
  key, title, hint: "", share: Math.min(1, at / of), count: `${Math.min(at, of)} / ${of}`, reward, rewardText: String(reward), xp, ready, done: false, claiming: false,
});

function Demo() {
  const [xp] = useState(levelNeeds(startLevel) + Math.round((levelNeeds(startLevel + 1) - levelNeeds(startLevel)) * 0.4));
  const level = levelFromXp(xp);
  const [waiting, setWaiting] = useState(() => (() => { const reached = LEVEL_REWARDS.filter((reward) => reward.level <= level.level); const n = Number(query.get("waiting") ?? 1); return n > 0 ? reached.slice(-n) : []; })());
  useEffect(() => { if (query.get("open") === "level") window.setTimeout(() => document.querySelector<HTMLButtonElement>(".eco-thing--level")?.click(), 400); }, []);
  const format = (n: number) => n.toLocaleString(lang === "ru" ? "ru" : "en");
  return (
    <div className="app-shell-root" style={{ position: "relative", height: "100%", overflow: "hidden" }}>
      <div style={{ position: "absolute", inset: 0, display: "flex", zIndex: 10 }}>
        <HarborHome
          copy={HARBOR_COPY[lang] ?? HARBOR_COPY.en} titles={(LEVEL_COPY[lang] ?? LEVEL_COPY.en).titles} format={format} level={level}
          mushies={format(44_120)} plan="Gold" planLine="20,000 a month" piles={[]} yume={format(1_250)}
          quests={{ day: [quest("a", "Play 3 turns", 2, 3, 30, 1), quest("b", "Heart a world", 0, 1, 30, 1)], week: [quest("w", "Play on 5 days this week", 2, 5, 210, 15)] }}
          claimsDisabled={false} onCollect={() => undefined} onOpen={() => undefined}
          rewards={waiting}
          onClaimReward={async (n) => { await new Promise((done) => setTimeout(done, 500)); setWaiting((list) => list.filter((each) => each.level !== n)); return true; }}
          onClaimAll={async () => { await new Promise((done) => setTimeout(done, 500)); setWaiting([]); return true; }}
        />
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Demo />);
