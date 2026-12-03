import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, FileText, Play } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * What the assistant says while doing a whole piece of work. These sit inside
 * its ordinary reply: a line to act on, not a card of its own; the work itself
 * shows on the canvas.
 */

const primary = "sa-btn is-main";

/** A line the creator acts on, under the assistant's reply: what it is on the
 *  left, the one thing to do on the right. */
function ActionLine({ children, actions, kind }: { children: ReactNode; actions?: ReactNode; kind: string }) {
  return (
    <div className="sa-card mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 !py-2.5 !pl-4 !pr-2.5" data-agent-job={kind}>
      <div className="min-w-0 flex-1 text-[13px] leading-relaxed text-[var(--studio-ink-2)] tabular-nums">{children}</div>
      {actions && <div className="flex items-center gap-1">{actions}</div>}
    </div>
  );
}

/** Only for a big job: what it will do, the time and the cost, then it
 *  starts. The plan used to hide behind 「看看计划」; when the reply above it
 *  had no words, a newcomer saw only 「9 分钟 · 开始」 and sat waiting. */
export function JobAsk({ plan, minutes, mushies, mushiesRange, firstFree, interactive, onStart }: {
  plan: string[];
  minutes: number;
  /** null when the creator's own key pays. */
  mushies: number | null;
  /** Where half of past jobs landed around the estimate; shown when present. */
  mushiesRange?: [number, number];
  /** The creator's first light live character: free. */
  firstFree?: boolean;
  /** Only the newest proposal, not yet started, has buttons. */
  interactive: boolean;
  onStart: () => void;
}) {
  const { t } = useTranslation("editor");
  return (
    <>
      {plan.length > 0 && (
        <ol className="mt-2.5 list-decimal space-y-1 pl-5 text-[14px] leading-relaxed text-[var(--studio-ink-2)] marker:text-[var(--studio-ink-4)]">
          {plan.map((line, i) => <li key={i}>{line}</li>)}
        </ol>
      )}
      <ActionLine
        kind="ask"
        actions={interactive && (
          <button type="button" onClick={onStart} className={primary}>
            <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />{t("studio.job.start")}
          </button>
        )}
      >
        {mushies === null ? t("studio.job.askByKey", { minutes })
          : firstFree ? t("studio.job.askFirstFree", { minutes })
          : mushies === 0 ? t("studio.job.askFree")
          : mushiesRange ? t("studio.job.askRange", { minutes, low: mushiesRange[0], high: mushiesRange[1] })
            : t("studio.job.ask", { minutes, mushies })}
      </ActionLine>
    </>
  );
}

/** The advisor saved the creative brief; building from it is one press away. */
export function BriefReady({ onBuild }: { onBuild: () => void }) {
  const { t } = useTranslation("editor");
  return (
    <ActionLine
      kind="brief"
      actions={(
        <button type="button" onClick={onBuild} className={primary}>
          {t("studio.aiChat.mode.buildFromBrief")}<ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
    >
      <span className="inline-flex items-center gap-1.5"><FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{t("studio.aiChat.mode.briefSaved")}</span>
    </ActionLine>
  );
}

const DIGEST_PHASES = ["read", "merge", "check", "save"] as const;

/** While a book is being read into a reference: the four steps, the current
 *  one with its count. The run takes tens of minutes, so this is what the
 *  creator watches instead of a bare spinner. */
export function DigestProgress({ phase, source, done, total }: {
  phase: (typeof DIGEST_PHASES)[number];
  source: string;
  done: number;
  total: number;
}) {
  const { t } = useTranslation("editor");
  const at = DIGEST_PHASES.indexOf(phase);
  const share = total > 0 ? Math.min(1, done / total) : 0;
  return (
    <div className="mt-1.5 flex flex-col gap-2 text-xs" data-agent-job="digest">
      <p className="text-muted-foreground">{t("studio.job.digestIntro", { source })}</p>
      <ol className="space-y-1">
        {DIGEST_PHASES.map((p, i) => (
          <li key={p} className={cn("flex items-center gap-2", i > at && "text-muted-foreground/60", i < at && "text-muted-foreground")}>
            <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", i < at ? "bg-primary/60" : i === at ? "bg-primary animate-pulse" : "bg-muted-foreground/30")} />
            <span className={cn(i === at && "font-medium text-foreground")}>{t(`studio.job.digestStep.${p}` as never)}</span>
            {i === at && total > 0 && p !== "save" && <span className="tabular-nums text-muted-foreground">{done}/{total}</span>}
          </li>
        ))}
      </ol>
      {at < 3 && (
        <div className="h-1 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-primary transition-[width] duration-500" style={{ width: `${Math.round(share * 100)}%` }} />
        </div>
      )}
    </div>
  );
}

export const RIG_STAGES = ["start", "draw", "finish", "turn", "fit"] as const;

/** While a picture becomes a live character (about half an hour): split into parts, the expressions and mouth
 *  shapes drawn, put together, the head turns drawn by the video model, every layer fitted to them. */
export function RigProgress({ stage, done, total, intro, lite }: { stage: (typeof RIG_STAGES)[number]; done: number; total: number; intro?: string;
  /** the light character: no head turns or fit */
  lite?: boolean }) {
  const { t } = useTranslation("editor");
  const stages = lite ? RIG_STAGES.slice(0, 3) : RIG_STAGES;
  const at = stages.indexOf(stage);
  const share = (Math.max(0, at) + ((stage === "draw" || stage === "turn") && total > 0 ? done / total : 0)) / stages.length;
  return (
    <div className="mt-1.5 flex flex-col gap-2 text-xs" data-agent-job="rig">
      <p className="text-muted-foreground">{intro ?? t("studio.job.rigIntro")}</p>
      <ol className="space-y-1">
        {stages.map((s, i) => (
          <li key={s} className={cn("flex items-center gap-2", i > at && "text-muted-foreground/60", i < at && "text-muted-foreground")}>
            <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", i < at ? "bg-primary/60" : i === at ? "bg-primary animate-pulse" : "bg-muted-foreground/30")} />
            <span className={cn(i === at && "font-medium text-foreground")}>{t(`studio.job.rigStep.${s}` as never)}</span>
            {i === at && (s === "draw" || s === "turn") && total > 0 && <span className="tabular-nums text-muted-foreground">{done}/{total}</span>}
          </li>
        ))}
      </ol>
      <div className="h-1 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary transition-[width] duration-500" style={{ width: `${Math.round(share * 100)}%` }} />
      </div>
    </div>
  );
}
