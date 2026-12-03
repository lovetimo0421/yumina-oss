import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { captureHubEvent } from "@/lib/analytics";

export function RecoveryNotice({ recovering, runId }: { recovering: boolean; runId: string | null }) {
  const { t } = useTranslation("editor");
  const [notice, setNotice] = useState<"reconnecting" | "reconnected" | null>(null);
  const showedInterruption = useRef(false);
  const latestRun = useRef(runId);
  latestRun.current = runId;

  useEffect(() => {
    if (recovering) {
      showedInterruption.current = true;
      setNotice("reconnecting");
      captureHubEvent("studio_recovery_notice", { run_id: latestRun.current, state: "reconnecting" });
      return;
    }
    if (!showedInterruption.current) return;
    showedInterruption.current = false;
    setNotice("reconnected");
    captureHubEvent("studio_recovery_notice", { run_id: latestRun.current, state: "reconnected" });
    const timer = setTimeout(() => setNotice(null), 3_000);
    return () => clearTimeout(timer);
  }, [recovering]);

  return notice && (
    <span className="inline-flex items-center gap-1 text-[12px] text-[var(--studio-ink-3)]">
      {notice === "reconnecting" && (
        <svg aria-hidden="true" viewBox="0 0 24 20" className="h-3.5 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M2 7a13 13 0 0 1 16 0M5 10.5a8 8 0 0 1 10 0M8 14a3.5 3.5 0 0 1 4 0M21 6v6" />
          <g fill="currentColor" stroke="none">
            <circle cx="10" cy="17" r="1.2" />
            <circle cx="21" cy="16" r="1.2" />
          </g>
        </svg>
      )}
      {t(`studio.aiChat.${notice}`)}
    </span>
  );
}
