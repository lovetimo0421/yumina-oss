import { Loader2, Pause } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import type { StudioCreditPause } from "../lib/types";

interface CreditPauseCardProps {
  pause: StudioCreditPause;
  resuming: boolean;
  refreshing: boolean;
  error: string | null;
  onTopUp: () => void;
  onResume: () => void;
  onRefresh: () => void;
  /** A stuck pause (the card changed under a paid, unapplied step) cannot be
   *  refreshed into anything. Its one exit is a fresh request from here. */
  onRestart: () => void;
  /** A cheaper model whose next step the balance already covers. Offered only
   *  on a step that has not generated yet, so switching discards nothing. */
  cheaper?: { name: string; stepCredits: number } | null;
  onSwitchModel?: () => void;
}

/** The approved inline recovery card. Budget estimates never imply a debit;
 * saved generations distinguish unpaid results from already settled work. */
export function CreditPauseCard({ pause, resuming, refreshing, error, onTopUp, onResume, onRefresh, onRestart, cheaper, onSwitchModel }: CreditPauseCardProps) {
  const { t, i18n } = useTranslation("editor");
  const format = (value: number) => new Intl.NumberFormat(i18n.language, {
    maximumFractionDigits: value > 0 && value < 0.01 ? 4 : 2,
  }).format(value);
  const generated = pause.phase === "generated";
  const settled = generated && pause.settled === true;
  const stale = pause.reason === "STALE_WORLD";
  const waiting = pause.resumable === false && !pause.billingUnavailable && !stale;
  const budgetUnavailable = !generated && pause.requiredCredits <= 0;
  const blocked = pause.billingUnavailable || budgetUnavailable || stale || waiting;
  const available = pause.availableCredits;
  const knowsBalance = typeof available === "number" && Number.isFinite(available);
  const enough = settled || (knowsBalance && available >= pause.requiredCredits);
  const shortfall = knowsBalance ? Math.max(0, pause.requiredCredits - available) : 0;
  const cost = generated ? pause.cost ?? pause.requiredCredits : pause.requiredCredits;
  const canContinue = !blocked && enough;
  const restarted = pause.reason === "SERVER_RESTART";
  const interrupted = restarted || pause.reason === "GENERATION_FAILED";
  const retryFailed = !!error && canContinue;
  const title = pause.billingUnavailable ? t("studio.aiChat.creditPause.billing")
    : stale || budgetUnavailable || waiting || (!knowsBalance && !settled) ? t("studio.aiChat.creditPause.unavailable")
      : retryFailed ? t("studio.aiChat.creditPause.retryFailed")
      : canContinue && restarted ? t("studio.aiChat.creditPause.restart")
      : canContinue && interrupted ? t("studio.aiChat.creditPause.interrupted")
      : canContinue ? t("studio.aiChat.creditPause.ready")
        : generated ? t("studio.aiChat.creditPause.saved") : t("studio.aiChat.creditPause.paused");
  const detail = resuming ? t("studio.aiChat.creditPause.resumingDetail")
    : pause.billingUnavailable ? t("studio.aiChat.creditPause.billingDetail")
    : stale ? t("studio.aiChat.creditPause.errorStale")
      : waiting ? t("studio.aiChat.creditPause.errorActive")
        : budgetUnavailable ? t("studio.aiChat.creditPause.budgetDetail")
        : !knowsBalance && !settled ? t("studio.aiChat.creditPause.balanceUnknown")
        : retryFailed ? ""
        : generated && !settled ? t(restarted ? "studio.aiChat.creditPause.restartSavedDetail" : "studio.aiChat.creditPause.savedDetail")
        : restarted && !canContinue ? t("studio.aiChat.creditPause.restartBudgetDetail")
        : canContinue && restarted ? t("studio.aiChat.creditPause.restartDetail")
        : canContinue && interrupted ? t("studio.aiChat.creditPause.interruptedDetail")
          : canContinue ? t("studio.aiChat.creditPause.readyDetail") : t("studio.aiChat.creditPause.detail");
  const busy = resuming || refreshing;
  // 167 creators paused on Sonnet and none of them continued; 82% of those
  // pauses held enough for a whole run on a cheaper model.
  const offerCheaper = !!cheaper && !!onSwitchModel && !blocked && !generated && !canContinue
    && knowsBalance && available >= cheaper.stepCredits;
  const buttonClass = "sa-btn";

  return (
    <section
      className="sa-card sa-turn text-[13px] leading-relaxed"
      aria-live="polite"
      aria-label={title}
      data-credit-pause-run={pause.runId}
    >
      <div className="sa-notice-title" role="status">
        {resuming ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Pause className="h-4 w-4" aria-hidden="true" />}
        <span>{resuming ? t("studio.aiChat.creditPause.resuming") : title}</span>
      </div>
      {detail && <p className="sa-notice-body">{detail}</p>}
      <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-1 tabular-nums">
        <div className="flex flex-wrap gap-x-2">
          <dt className="text-[var(--studio-ink-3)]">{t("studio.aiChat.creditPause.available")}</dt>
          <dd className="font-medium text-[var(--studio-ink)]">{knowsBalance ? t("studio.aiChat.creditPause.amount", { amount: format(available) }) : "—"}</dd>
        </div>
        {!pause.billingUnavailable && !budgetUnavailable && (
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-[var(--studio-ink-3)]">{settled ? t("studio.aiChat.creditPause.settled") : generated ? t("studio.aiChat.creditPause.actual") : t("studio.aiChat.creditPause.budget")}</dt>
            <dd className="font-medium text-[var(--studio-ink)]">{t("studio.aiChat.creditPause.amount", { amount: format(cost) })}</dd>
          </div>
        )}
      </dl>
      {!blocked && (
        <p className="mt-1.5 text-[12.5px] text-[var(--studio-ink-3)]">
          {settled ? t("studio.aiChat.creditPause.settledNote")
            : generated ? t("studio.aiChat.creditPause.settleNote", { amount: format(cost) })
              : t(interrupted ? "studio.aiChat.creditPause.retryNote" : "studio.aiChat.creditPause.estimateNote")}
        </p>
      )}
      {offerCheaper && (
        <p className="mt-1.5 text-[12.5px] text-[var(--studio-ink-3)]">
          {t("studio.aiChat.creditPause.cheaperModelNote", { model: cheaper!.name, amount: format(cheaper!.stepCredits) })}
        </p>
      )}
      {error && error !== detail && <p className="mt-2 break-words text-[#e58a84]" role="alert">{error}</p>}
      <div className="mt-3.5 flex flex-wrap items-center gap-2">
        {stale ? (
          <button type="button" onClick={onRestart} disabled={busy} className={cn(buttonClass, "is-main")}>
            {t("studio.aiChat.creditPause.restartHere")}
          </button>
        ) : blocked || (!knowsBalance && !settled) ? (
          <button type="button" onClick={budgetUnavailable && !waiting ? onResume : onRefresh} disabled={busy} className={buttonClass}>
            {refreshing && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
            {budgetUnavailable && !waiting ? t("studio.aiChat.creditPause.retryStep") : t("studio.aiChat.creditPause.refresh")}
          </button>
        ) : (
          <>
            {offerCheaper && (
              <button type="button" onClick={onSwitchModel} disabled={busy} className={cn(buttonClass, "is-main")}>
                {t("studio.aiChat.creditPause.cheaperModel", { model: cheaper!.name })}
              </button>
            )}
            <button type="button" onClick={canContinue ? onResume : onTopUp} disabled={busy} className={cn(buttonClass, offerCheaper ? "" : "is-main")}>
              {resuming && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              {resuming ? t("studio.aiChat.creditPause.resuming")
                : !canContinue ? t("studio.aiChat.creditPause.topUp")
                  : retryFailed ? t("studio.aiChat.creditPause.retryResume") : generated && !settled ? t("studio.aiChat.creditPause.settleResume") : t("studio.aiChat.creditPause.resume")}
            </button>
            {!canContinue && !offerCheaper && <button type="button" disabled className={cn(buttonClass, "is-bare")}>{t("studio.aiChat.creditPause.resume")}</button>}
            {!canContinue && shortfall > 0 && <span className="ml-auto text-[12.5px] tabular-nums text-[var(--studio-ink-2)]">{t("studio.aiChat.creditPause.shortfall", { amount: format(shortfall) })}</span>}
          </>
        )}
      </div>
    </section>
  );
}
