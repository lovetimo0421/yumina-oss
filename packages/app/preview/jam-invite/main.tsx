import { createRoot } from "react-dom/client";
import { YUMINA_JAM_2026 as rules } from "@yumina/shared";
import "../../src/features/jam/jam.css";
import "../../src/features/jam/jam-extra.css";
import "../../src/features/jam/jam-awards.css";
import { JAM_TEXTS, jamFineFacts } from "../../src/features/jam/jam-copy";
import type { JamInviteLive } from "../../src/features/jam/jam-data";
import { InviteBadge, InviteOffer, InviteSummary, SpreadSheet } from "../../src/features/jam/jam-panels";
import { InviteHome, InviteWays, type InviteHomeData } from "../../src/features/jam/jam-invite-home";

// ?old shows the invite offer beside the line it replaced. The default is the redrawn invite page, with sample numbers
// (?new for somebody who has not invited anyone yet).
const query = new URLSearchParams(window.location.search);
const fresh = query.has("new");
// ?w=430: a column that wide, for a phone screenshot from a browser that will not open narrower than 500px
const width = Number(query.get("w")) || null;
// ?lang=zh (or any of the eight) draws the page in that language
const text = JAM_TEXTS[(query.get("lang") ?? "en") as keyof typeof JAM_TEXTS] ?? JAM_TEXTS.en;
const data: InviteHomeData = {
  linkBase: "yumina.io/invite/", code: "MOON42",
  perFriend: { yume: 100, usd: "$1", mushiesBoth: "4,000" },
  // ?claimed: the season's cash for friends is spent
  ways: { usd: "$1", capUsd: "$10", cashOpen: !query.has("claimed"), mushies: "4,000", pool: "$15,718", top: "$1,000", cashDate: "Mar 18" },
  cap: 10, playing: fresh ? 0 : 3,
  earned: fresh ? { yume: "0", usd: "$0.00", mushies: "0" } : { yume: "300", usd: "$3.00", mushies: "14,000" },
  friends: fresh ? [] : [
    { name: "Mina", state: "playing" }, { name: "Jun", state: "playing" }, { name: "Sora", state: "playing" },
    { name: "Rei", state: "joined" }, { name: "Haruka with a long name", state: "joined" },
  ],
  race: { prizes: ["$1,000", "$600", "$400", "$300", "$200"], rank: fresh ? null : 12, gap: fresh ? null : 4 },
  when: { season: "Dec 2 to Mar 14", yume: "7 days after a friend starts playing", mushies: "every Thursday", cash: "on Mar 18" },
};

function Old() {
  const { t, locale } = JAM_TEXTS.en;
  const live: JamInviteLive = {
    pool: 13_218_000, weeks: 15, paid: 0, left: 13_218_000, ticketCap: 1_000, personCap: 100_000,
    week: { weekNo: 1, startsAt: "2026-12-02T00:00:00Z", endsAt: "2026-12-09T00:00:00Z", payAt: "2026-12-10T00:00:00Z", pool: 881_200, tickets: 147, perTicket: 1_000 },
    history: [], fifth: 9, me: { tickets: 5, rank: 12, gap: 4, weekTickets: 5, weekEstimate: 5_000, held: false, history: [] },
  };
  return (
    <div className="jam-page jam-root" style={{ minHeight: "100vh", padding: 32, display: "grid", gap: 36, maxWidth: 860, margin: "0 auto" }}>
      <div className="ivp-card"><p className="pz-also">Plus 13,218,000 mushies over 15 weeks, shared each week by that week's new tickets · Paid on the Thursday after each week ends</p><InviteSummary t={t} locale={locale} live={live} /></div>
      <InviteOffer t={t} locale={locale} rules={rules} live={live} />
    </div>
  );
}

/** ?rules: the Top Inviter section of the written rules, as the fine-print page lists it. The line this change adds is marked. */
function Rules() {
  const section = text.t.fine(jamFineFacts(rules, text.locale)).find((each) => each.key === "invite")!;
  const added = String(rules.awards.invite.friendYume);
  return (
    <div style={{ minHeight: "100vh", padding: "clamp(20px, 4vw, 48px)", background: "#0c0b11", color: "#fff5d6", font: '16px/1.6 Inter, -apple-system, "PingFang SC", system-ui, sans-serif' }}>
      <div style={{ maxWidth: 820, margin: "0 auto" }}>
        <p style={{ margin: 0, fontSize: 13.5, fontWeight: 700, color: "rgba(232,226,210,.6)" }}>Yumina Jam · Rules</p>
        <h1 style={{ margin: "8px 0 22px", fontSize: 34, fontWeight: 800, letterSpacing: "-0.02em" }}>{section.title}</h1>
        <ol style={{ margin: 0, padding: 0, listStyle: "none", display: "grid", gap: 10 }}>
          {section.lines.map((line, i) => {
            const fresh = line.includes(`${added} Yume`);
            return (
              <li key={i} style={{ display: "grid", gridTemplateColumns: "28px minmax(0, 1fr)", gap: 12, padding: "14px 18px", borderRadius: 16, background: fresh ? "rgba(240,207,142,.1)" : "rgba(255,255,255,.035)", boxShadow: `inset 0 0 0 1px ${fresh ? "rgba(240,207,142,.5)" : "rgba(255,255,255,.06)"}` }}>
                <b style={{ color: "rgba(232,226,210,.5)", fontVariantNumeric: "tabular-nums" }}>{i + 1}</b>
                <span>{fresh && <em style={{ fontStyle: "normal", fontWeight: 800, color: "#f0cf8e" }}>New · </em>}{line}</span>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}

/** ?ways: the same three things, as the prizes page shows them (cards) and as the Post & invite sheet does (lines). */
function Ways() {
  const label = { margin: "0 0 12px", font: "700 13px Inter, system-ui", color: "rgba(232,226,210,.6)" } as const;
  return (
    <div className="jam-page jam-root" style={{ minHeight: "100vh", padding: "clamp(20px, 4vw, 40px)", background: "#0c0b11" }}>
      <div style={{ maxWidth: 980, margin: "0 auto", display: "grid", gap: 44 }}>
        <section>
          <p style={label}>On the jam's main page: the badge on the way into inviting</p>
          <div className="acts" style={{ display: "flex", gap: 26, alignItems: "center" }}>
            <button className="go">{text.t.how}</button>
            <button className="quiet">{text.t.spread}<InviteBadge t={text.t} live={{ friendYume: { per: 100, cap: 10, left: 600_000 } } as never} /></button>
          </div>
        </section>
        <section>
          <p style={label}>On the prizes page, under Top Inviter</p>
          <InviteWays copy={text.t.inv.home} ways={data.ways} />
        </section>
        <section style={{ maxWidth: 400 }}>
          <p style={label}>In the Post &amp; invite sheet</p>
          <div className="ivp-card"><InviteWays copy={text.t.inv.home} ways={data.ways} variant="lines" heading={false} /></div>
        </section>
      </div>
    </div>
  );
}

/** ?sheet: the jam's own Post & invite sheet over its night painting, with a signed-in player's sample data. */
function Sheet() {
  const sample = {
    info: { stage: "warmup" }, mine: { posts: [] }, inviteCode: "YHNA3XHK", addPost: async () => null, removePost: async () => null,
    invites: { pool: 13_218_000, weeks: 15, paid: 0, left: 13_218_000, ticketCap: 1_000, personCap: 100_000, history: [], fifth: 9,
      week: { weekNo: 1, startsAt: "2026-12-02T00:00:00Z", endsAt: "2026-12-09T00:00:00Z", payAt: "2026-12-10T00:00:00Z", pool: 881_200, tickets: 212, perTicket: 1_000 },
      friendYume: query.has("classic") ? null : { per: 100, cap: 10, left: query.has("claimed") ? 0 : 598_500 } },
  };
  return (
    <div className="jam-page jam-root" style={{ position: "relative", minHeight: "100vh", background: "#17131f url(/jam-preview/art/ground.webp) center / cover" }}>
      <div className="stage" style={{ position: "relative", width: 448, height: 900, background: "#17131f url(/jam-preview/art/ground.webp) center / cover" }}>
        <SpreadSheet t={text.t} locale={text.locale} data={sample as never} rules={rules} navigate={() => undefined} signedIn onInvites={() => undefined} onClose={() => undefined} />
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  query.has("sheet") ? <Sheet /> :
  query.has("ways") ? <Ways /> :
  query.has("rules") ? <Rules /> :
  query.has("old") ? <Old /> : <div style={{ minHeight: "100vh", padding: width ? 20 : "clamp(20px, 3vw, 36px)", background: "#0c0b11", width: width ?? undefined, margin: "0 auto", boxSizing: "border-box" }}>
      {/* sizes that follow the window follow the column instead */}
      {width && <style>{`.ivh-hero h1 { font-size: ${Math.min(60, Math.max(44, width * 0.124))}px !important; }`}</style>}<InviteHome copy={{ ...text.t.inv.home, copy: text.t.copyLink, copied: text.t.copied, share: text.t.share, friends: text.t.inv.friends, none: text.t.inv.friendsNone }} data={data} onSignIn={query.has("out") ? () => undefined : undefined} /></div>,
);
