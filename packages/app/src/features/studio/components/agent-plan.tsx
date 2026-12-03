import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, Circle, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import type { StudioPlanStep } from "../lib/types";

/**
 * The checklist the assistant keeps while it works (update_plan), above the
 * status bar: one line with how far it is and the step under way; a press
 * shows every step.
 */
export function AgentPlan({ plan }: { plan: StudioPlanStep[] }) {
  const { t } = useTranslation("editor");
  const [open, setOpen] = useState(false);
  const done = plan.filter((s) => s.status === "completed").length;
  const current = plan.find((s) => s.status === "in_progress") ?? plan.find((s) => s.status === "pending");
  return (
    <div className="mx-auto w-full max-w-[800px] shrink-0 px-5 pb-1 pt-1" data-agent-plan>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex min-h-7 w-full min-w-0 items-center gap-2 text-left text-[13px] text-[var(--studio-ink-2)] transition-colors hover:text-[var(--studio-ink)]"
      >
        <span className="shrink-0 font-medium tabular-nums text-[var(--studio-ink-3)]">{t("studio.aiChat.plan.progress", { done, total: plan.length })}</span>
        {current && <span className="min-w-0 truncate">{current.step}</span>}
        <ChevronDown className={cn("ml-auto h-3.5 w-3.5 shrink-0 text-[var(--studio-ink-3)] transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <ol className="mt-1 max-h-[32vh] space-y-1.5 overflow-y-auto pb-1.5 [scrollbar-width:thin]">
          {plan.map((s, i) => (
            <li key={i} className="flex items-start gap-2 text-[13px] leading-snug">
              {s.status === "completed"
                ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--studio-ink-3)]" />
                : s.status === "in_progress"
                ? <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-[var(--studio-ink)]" />
                : <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--studio-ink-4)]" />}
              <span className={cn(s.status === "completed" ? "text-[var(--studio-ink-3)]" : s.status === "in_progress" ? "text-[var(--studio-ink)]" : "text-[var(--studio-ink-2)]")}>
                {s.step}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
