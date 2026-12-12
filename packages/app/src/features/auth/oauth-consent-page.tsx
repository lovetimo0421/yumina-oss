import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { BadgeCheck, Check, Loader2, X } from "lucide-react";
import { authClient, useSession } from "@/lib/auth-client";
import { isOAuthAuthorizeQuery } from "@/lib/oauth-authorize";
import { AuthLayout } from "./auth-layout";

const apiBase = import.meta.env?.VITE_API_URL || "";

/** What each app scope lets the app do, in the order the page lists them. */
const APP_SCOPE_LINES = [
  ["ai:chat", "aiChat"],
  ["ai:media", "aiMedia"],
  ["wallet:read", "walletRead"],
  ["quests", "quests"],
  ["cards:read", "cardsRead"],
  ["profile", "profile"],
  ["offline_access", "offline"],
] as const;

interface ClientInfo {
  name: string; firstParty: boolean; scopes: string[];
  /** A game someone registered (Settings → Developer); live = Yumina reviewed it. */
  developerApp: boolean; status: string | null;
  /** Why this player can't use the app; "in_development": a game only its developer and testers may sign in to yet. */
  denied: string | null;
}

/**
 * "Let <app> into your Yumina account?" — the consent step of our OAuth
 * authorization server (Better Auth oauthProvider). Two kinds of caller land
 * here:
 *  - an outside AI (Claude, ChatGPT, Codex, Cursor) the creator added by URL,
 *    asking for the card MCP (`cards`), and
 *  - a first-party app (a game mod, the desktop app) asking to chat on the
 *    player's mushies, read their balance or their quests.
 * The page lists exactly what the request's scopes allow. Allowing sends the
 * player back to the app with a code it trades for an access token.
 */
export function OAuthConsentPage() {
  const { t } = useTranslation("auth");
  const { data: session } = useSession();
  const [client, setClient] = useState<ClientInfo | null>(null);
  // Scan to sign in: the code on the game's screen, so the player can tell it's their own game asking.
  const [linkCode, setLinkCode] = useState<string | null>(null);
  const [busy, setBusy] = useState<"allow" | "deny" | null>(null);
  const [error, setError] = useState("");
  const query = typeof window === "undefined" ? new URLSearchParams() : new URLSearchParams(window.location.search);
  const valid = typeof window !== "undefined" && isOAuthAuthorizeQuery(window.location.search);

  useEffect(() => {
    const clientId = new URLSearchParams(window.location.search).get("client_id");
    if (!clientId) return;
    void fetch(`${apiBase}/api/connected-apps/clients/${encodeURIComponent(clientId)}`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { data?: { name?: string; firstParty?: boolean; scopes?: string[]; developerApp?: boolean; status?: string | null; denied?: string | null } } | null) => {
        if (body?.data) {
          setClient({
            name: body.data.name?.trim() || "", firstParty: body.data.firstParty === true, scopes: body.data.scopes ?? [],
            developerApp: body.data.developerApp === true, status: body.data.status ?? null, denied: body.data.denied ?? null,
          });
        }
      })
      .catch(() => {});
    const params = new URLSearchParams(window.location.search);
    let relay = false;
    try {
      const redirect = new URL(params.get("redirect_uri") ?? "");
      relay = redirect.origin === window.location.origin && redirect.pathname === "/api/apps/link/callback";
    } catch { /* not a URL */ }
    const state = params.get("state");
    if (relay && state) {
      void fetch(`${apiBase}/api/apps/link/code?state=${encodeURIComponent(state)}`, { credentials: "include" })
        .then((r) => (r.ok ? r.json() : null))
        .then((body: { user_code?: string } | null) => { if (body?.user_code) setLinkCode(body.user_code); })
        .catch(() => {});
    }
  }, []);

  const decide = async (accept: boolean) => {
    setBusy(accept ? "allow" : "deny");
    setError("");
    const result = await authClient.oauth2.consent({ accept });
    const next = result.data as { url?: string; redirect_uri?: string; redirect?: boolean } | null;
    const url = next?.url ?? next?.redirect_uri;
    if (url) {
      // better-auth's client redirect plugin already navigates when the reply says
      // `redirect: true`. A second assignment cancels that request mid-flight and
      // sends the code again, which breaks one-shot loopback listeners (desktop
      // apps, MCP clients): the first request is aborted, the second finds the
      // port closed.
      if (!next?.redirect) window.location.href = url;
      return;
    }
    setBusy(null);
    setError(t("oauthConsent.failed"));
  };

  const name = client?.name || t("oauthConsent.unknownApp");
  // A first-party app, or a developer's game Yumina reviewed and opened to everyone.
  const reviewedGame = client?.developerApp === true && client.status === "live";
  const trusted = client?.firstParty === true || reviewedGame;
  const who = session?.user?.name || session?.user?.email || "";
  // No `scope` in the request means the client's registered scopes.
  const requested = (query.get("scope") ?? "").split(" ").filter(Boolean);
  const scopes = new Set(requested.length ? requested : client?.scopes ?? []);
  const forCards = scopes.has("cards");
  // An outside AI on the card MCP keeps its card-specific list.
  const appLines = forCards ? [] : APP_SCOPE_LINES.filter(([scope]) => scopes.has(scope));
  // Any program can register under any name, so say where "Allow" sends you.
  const returnsTo = (() => {
    try {
      const redirect = new URL(query.get("redirect_uri") ?? "");
      // Scan to sign in: Yumina's own relay hands the code to the game that showed the QR code.
      if (redirect.origin === window.location.origin && redirect.pathname === "/api/apps/link/callback") return t("oauthConsent.returnsQr");
      const host = redirect.hostname;
      return host === "127.0.0.1" || host === "localhost" || host === "[::1]" ? t("oauthConsent.returnsLocal") : host;
    } catch {
      return "";
    }
  })();

  const canLine = (key: string, label: string) => (
    <li key={key} className="flex gap-2 text-[13px] leading-snug text-[#C9C6BE]">
      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gold" />
      <span>{label}</span>
    </li>
  );
  const cannotLine = (key: string, label: string) => (
    <li key={key} className="flex gap-2 text-[13px] leading-snug text-[#9A978F]">
      <X className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#6E6B65]" />
      <span>{label}</span>
    </li>
  );

  return (
    <AuthLayout>
      <div className="mb-4 text-center sm:mb-6">
        <h1 className="text-[1.5rem] font-black tracking-tight text-[#E6E4DD] sm:text-[1.75rem]">
          {t("oauthConsent.title", { app: name })}
        </h1>
        {who && <p className="mt-1.5 text-[12px] text-[#9A978F]">{t("oauthConsent.signedInAs", { name: who })}</p>}
      </div>

      <div className="rounded-[1.2rem] border border-white/[0.08] bg-[#212124]/80 p-4 shadow-2xl shadow-black/40 backdrop-blur-xl max-md:bg-[#212124]/95 max-md:backdrop-blur-none sm:rounded-[1.35rem] sm:p-5">
        {!valid ? (
          <p className="text-center text-[13px] leading-relaxed text-[#C9C6BE]">{t("oauthConsent.invalid")}</p>
        ) : client?.developerApp && client.denied === "in_development" ? (
          // Allowing would only fail later in the game: say why now, and send the game a plain "no".
          <>
            <p className="text-[13px] leading-relaxed text-[#C9C6BE]">{t("oauthConsent.notTester", { app: name })}</p>
            <button
              type="button"
              onClick={() => void decide(false)}
              disabled={busy !== null}
              className="mt-5 w-full rounded-xl border border-white/[0.08] bg-[#1A1A1C] px-4 py-2.5 text-[13px] font-semibold text-[#E6E4DD] transition-all hover:border-white/[0.15] hover:bg-white/[0.06] disabled:opacity-50"
            >
              {busy === "deny" ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : t("oauthConsent.backToGame")}
            </button>
          </>
        ) : (
          <>
            {trusted && (
              <div className="mb-3.5 flex items-center gap-1.5 text-[12px] font-semibold text-emerald-300/90">
                <BadgeCheck className="h-3.5 w-3.5" />
                {client?.firstParty ? t("oauthConsent.verified") : t("oauthConsent.reviewedGame")}
              </div>
            )}
            <p className="text-[13px] font-semibold text-[#E6E4DD]">{t("oauthConsent.canHeading", { app: name })}</p>
            <ul className="mt-2.5 space-y-2">
              {forCards && (["see", "edit", "create", "spend"] as const).map((key) => canLine(`cards-${key}`, t(`oauthConsent.can.${key}`)))}
              {appLines.map(([scope, key]) => canLine(scope, t(`oauthConsent.appCan.${key}`)))}
            </ul>
            <p className="mt-3.5 text-[13px] font-semibold text-[#E6E4DD]">{t("oauthConsent.cannotHeading")}</p>
            <ul className="mt-2.5 space-y-2">
              {forCards
                ? (["publish"] as const).map((key) => cannotLine(key, t(`oauthConsent.cannot.${key}`)))
                : (["account", "money", "content"] as const).map((key) => cannotLine(key, t(`oauthConsent.appCannot.${key}`)))}
            </ul>

            {!trusted && (
              <div className="mt-4 rounded-xl border border-amber-500/20 bg-amber-500/[0.06] px-3 py-2.5 text-[12px] leading-relaxed text-[#D8C9A8]">
                {client?.developerApp ? t(client.denied ? "oauthConsent.devGame" : "oauthConsent.devGameTeam", { app: name }) : t("oauthConsent.unverified", { app: name })}
                {returnsTo && <div className="mt-1 text-[#9A978F]">{t("oauthConsent.returnsTo", { place: returnsTo })}</div>}
              </div>
            )}
            {trusted && returnsTo && (
              <p className="mt-4 text-[12px] text-[#9A978F]">{t("oauthConsent.returnsTo", { place: returnsTo })}</p>
            )}

            {linkCode && (
              <div className="mt-4 rounded-xl border border-white/[0.1] bg-white/[0.04] px-3 py-2.5 text-[12px] leading-relaxed text-[#C9C6BE]">
                {t("oauthConsent.linkCode")}
                <div className="mt-1 font-mono text-[20px] font-bold tracking-[0.12em] text-[#E6E4DD]">{linkCode}</div>
                <div className="mt-1 text-[#9A978F]">{t("oauthConsent.linkCodeWarn")}</div>
              </div>
            )}

            {error && <p className="mt-3 text-[12px] text-red-400">{error}</p>}

            <div className="mt-5 flex gap-2.5">
              <button
                type="button"
                onClick={() => void decide(false)}
                disabled={busy !== null}
                className="flex-1 rounded-xl border border-white/[0.08] bg-[#1A1A1C] px-4 py-2.5 text-[13px] font-semibold text-[#E6E4DD] transition-all hover:border-white/[0.15] hover:bg-white/[0.06] active:scale-[0.98] disabled:opacity-50"
              >
                {busy === "deny" ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : t("oauthConsent.deny")}
              </button>
              <button
                type="button"
                onClick={() => void decide(true)}
                disabled={busy !== null}
                className="flex-1 rounded-xl bg-gold px-4 py-2.5 text-[13px] font-bold text-[#181818] shadow-[0_0_20px_rgba(201,162,94,0.15)] transition-all hover:bg-[#F0C24A] active:scale-[0.98] disabled:opacity-50"
              >
                {busy === "allow" ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : t("oauthConsent.allow")}
              </button>
            </div>
            <p className="mt-3 text-center text-[11px] leading-relaxed text-[#6E6B65]">
              {forCards ? t("oauthConsent.revokeHint") : t("oauthConsent.revokeHintApp")}
            </p>
          </>
        )}
      </div>
    </AuthLayout>
  );
}
