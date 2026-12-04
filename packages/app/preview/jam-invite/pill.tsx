import { createRoot } from "react-dom/client";
import { ChevronDown, Gift } from "lucide-react";
import "./pill.css";
import { JamInviteTagView } from "../../src/features/jam/jam-invite-tag";

// The profile sidebar's "Invite Friends" card, with the same classes, before and after the jam's pill. ?zh for Chinese.
const zh = new URLSearchParams(window.location.search).has("zh");
function Card({ pill }: { pill: boolean }) {
  return (
    <div style={{ width: 320 }}>
      <p style={{ margin: "0 0 10px", font: "600 13px system-ui", color: "rgba(255,255,255,.55)" }}>{pill ? "After" : "Before"}</p>
      <div className="profile-window-glass profile-window-glass--soft rounded-2xl p-5" style={{ background: "rgba(255,255,255,.04)", border: "1px solid rgba(255,255,255,.08)" }}>
        <div className="flex w-full items-center gap-3 text-left">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gold/10 text-gold"><Gift className="h-4 w-4" /></div>
          <div className="min-w-0 flex-1"><h3 className="text-sm font-bold text-main">{zh ? "邀请好友" : "Invite Friends"}</h3></div>
          <ChevronDown className="h-4 w-4 shrink-0 text-sub" />
        </div>
        {pill && <JamInviteTagView label={zh ? "邀请好友，瓜分 $15,718" : "Invite to share $15,718"} />}
        <div className="mt-5 flex h-11 items-center rounded-xl bg-white/[0.05] px-3 text-xs text-sub">yumina.io/invite/YHNA3XHK</div>
      </div>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <div style={{ display: "flex", gap: 32, padding: 32 }}><Card pill={false} /><Card pill /></div>,
);
