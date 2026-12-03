import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";

/** Errors our OAuth server sends back with the player, when it can't return them to the app itself. */
const OAUTH_ERRORS = new Set([
  "invalid_redirect", "invalid_client", "invalid_request", "unauthorized_client", "invalid_scope",
  "unsupported_response_type", "server_error", "temporarily_unavailable",
]);

/**
 * A sign-in that went wrong before it could reach the game (a redirect the game never
 * registered, an app that no longer exists) lands the player on the site with
 * `?error=…&error_description=…` and, before this, nothing on screen. Say what happened
 * and who can fix it, then tidy the address.
 */
export function OAuthErrorNotice() {
  const { t } = useTranslation("auth");
  const [detail, setDetail] = useState<string | null>(null);
  const [ours, setOurs] = useState(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const error = params.get("error");
    if (!error || !OAUTH_ERRORS.has(error) || !params.has("error_description")) return;
    setDetail(params.get("error_description") || error);
    setOurs(error === "server_error" || error === "temporarily_unavailable");
    params.delete("error"); params.delete("error_description"); params.delete("state");
    const rest = params.toString();
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${rest ? `?${rest}` : ""}${window.location.hash}`);
  }, []);
  if (!detail) return null;
  return (
    <div role="alert" className="fixed inset-x-4 z-[200] mx-auto flex max-w-[560px] items-start gap-3 rounded-2xl border border-amber-400/30 bg-[#1d1b16]/95 px-4 py-3 text-sm text-[#E6E4DD] shadow-2xl backdrop-blur"
      style={{ top: "calc(env(safe-area-inset-top, 0px) + 16px)" }}>
      <div className="min-w-0 flex-1">
        <div className="font-bold text-amber-200">{t("oauthConsent.landingTitle")}</div>
        <p className="mt-1 leading-relaxed text-[#C9C6BE]">{t(ours ? "oauthConsent.landingOurs" : "oauthConsent.landingBody")}</p>
        <p className="mt-1 break-words font-mono text-[11px] text-[#9A978F]">{detail}</p>
      </div>
      <button type="button" onClick={() => setDetail(null)} aria-label={t("oauthConsent.landingClose")} className="rounded-lg p-1 text-[#9A978F] hover:text-white">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
