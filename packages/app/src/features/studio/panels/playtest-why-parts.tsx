import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { LocateFixed } from "lucide-react";
import type { Condition, GameState, Variable } from "@yumina/engine";
import { cn } from "@/lib/utils";
import { formatConditionLabel } from "@/features/editor/lib/lore-ui-bindings";
import { readPath, type ChangedRow, type RuleRow } from "../lib/turn-explain";
import { STUDIO_LOCATE_EVENT } from "../lib/studio-back";

/** The playtest column's small parts, shared by its tabs. */

export const show = (value: unknown) => {
  if (typeof value === "boolean") return value ? "✓" : "✗";
  const text = typeof value === "string" ? value : JSON.stringify(value) ?? "—";
  return text.length > 40 ? `${text.slice(0, 40)}…` : text;
};

export type Tone = "ai" | "judge" | "rule" | "fix" | "warn" | "plain" | "lore";
const toneClass: Record<Tone, string> = {
  ai: "border-amber-500/40 text-amber-300",
  judge: "border-sky-400/40 text-sky-300",
  rule: "border-violet-400/40 text-violet-300",
  fix: "border-emerald-400/40 text-emerald-300",
  warn: "border-red-400/45 text-red-300",
  plain: "border-border text-muted-foreground",
  lore: "border-teal-400/40 text-teal-300",
};
export function Tag({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={cn("shrink-0 rounded border px-1 text-[10.5px] leading-[17px]", toneClass[tone])}>{children}</span>;
}
export function Why({ tone, tag, children }: { tone: Tone; tag: ReactNode; children?: ReactNode }) {
  return <div className="flex items-start gap-1.5 text-[11.5px] leading-relaxed text-foreground/80"><Tag tone={tone}>{tag}</Tag>{children && <span className="min-w-0">{children}</span>}</div>;
}
export function Item({ children, dim }: { children: ReactNode; dim?: boolean }) {
  return <div className={cn("flex flex-col gap-1 rounded-lg border border-border/70 bg-card/70 px-2.5 py-2", dim && "opacity-70")}>{children}</div>;
}
export function Group({ title, children }: { title: string; children: ReactNode }) {
  return <section className="flex flex-col gap-1.5"><h5 className="text-[11px] tracking-wider text-muted-foreground">{title}</h5>{children}</section>;
}

export function Delta({ delta }: { delta: number | null }) {
  if (delta === null || delta === 0) return null;
  return <span className={cn("shrink-0 font-semibold", delta > 0 ? "text-emerald-300" : "text-red-300")}>{delta > 0 ? `+${delta}` : delta}</span>;
}

export function ChangeLine({ change, label, tag }: { change: ChangedRow; label: ReactNode; tag?: ReactNode }) {
  return (
    <div className="flex items-baseline gap-1.5 text-[11.5px] tabular-nums">
      <span className="max-w-[45%] shrink-0 truncate text-sky-300">{label}</span>
      <span className="min-w-0 truncate text-muted-foreground">{show(change.oldValue)} → <span className="text-foreground">{show(change.newValue)}</span></span>
      <span className="ml-auto flex shrink-0 items-baseline gap-1.5"><Delta delta={change.delta} />{tag}</span>
    </div>
  );
}

/** From the playtest's notes to the thing on the board. */
export function locateOnCanvas(objId: string) {
  // The desktop stage answers: the playtest is a sheet beside the board, so
  // the board shows the thing and the test runs on (blueprint-stage).
  const asked = new CustomEvent(STUDIO_LOCATE_EVENT, { detail: { objId }, cancelable: true });
  window.dispatchEvent(asked);
  if (asked.defaultPrevented) return;
  // Nobody did (the phone editor, where the test is the whole screen): end
  // it and find the thing on the board.
  // Loaded on use: the store reads the app's env, which these parts do not need.
  void import("@/stores/studio").then(({ useStudioStore }) => {
    const studio = useStudioStore.getState();
    studio.setStagePage("blueprint");
    studio.setMode("edit");
    window.setTimeout(() => window.dispatchEvent(new CustomEvent("yumina:studio-canvas-focus", { detail: { objId } })), 250);
  });
}

export function LocateButton({ objId, disabled }: { objId: string; disabled?: boolean }) {
  const { t } = useTranslation("editor");
  const label = t("studio.why.values.locate", { defaultValue: "在画布上找到它" });
  return (
    <button type="button" data-playtest-locate={objId} disabled={disabled} title={label} aria-label={label}
      onClick={(e) => { e.stopPropagation(); locateOnCanvas(objId); }}
      className="shrink-0 rounded p-0.5 text-muted-foreground/70 hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-30">
      <LocateFixed className="h-3.5 w-3.5" />
    </button>
  );
}

/** "好感 ≥ 80（现在 16）" */
export function ConditionNow({ condition, variables, state }: { condition: Condition; variables: Variable[]; state: GameState | null }) {
  const { t } = useTranslation("editor");
  const c = formatConditionLabel(condition, variables);
  if (!state) return <>{c}</>;
  return <>{t("studio.why.condNow", { c, now: show(readPath(state, condition.variableId) ?? "—"), defaultValue: "{{c}}（现在 {{now}}）" })}</>;
}

/** Every behavior on one result: fired, or what kept it back. */
export function RuleRows({ rules, variables, state, objIdOf, locked }: {
  rules: RuleRow[];
  variables: Variable[];
  state: GameState | null;
  objIdOf: (ruleId: string) => string;
  locked?: boolean;
}) {
  const { t } = useTranslation("editor");
  const [all, setAll] = useState(false);
  const shown = all ? rules : rules.slice(0, 6);
  const variableName = (id: string) => variables.find((v) => v.id === id)?.name ?? id;

  const ruleWhy = (row: RuleRow) => {
    const s = row.status;
    switch (s.kind) {
      case "fired": return <Why tone="rule" tag={t("studio.why.rule.fired", { defaultValue: "触发了" })} />;
      case "unmet": return null;
      case "stopped": return <Why tone="plain" tag={t("studio.why.rule.notFired", { defaultValue: "没触发" })}>{t("studio.why.rule.stopped", { defaultValue: "停止条件成立了" })}</Why>;
      case "cooldown": return <Why tone="plain" tag={t("studio.why.rule.cooldownTag", { defaultValue: "冷却中" })}>{t("studio.why.rule.cooldown", { n: s.turnsLeft, defaultValue: "还要等 {{n}} 回合" })}</Why>;
      case "maxed": return <Why tone="plain" tag={t("studio.why.rule.maxedTag", { defaultValue: "用完了" })}>{t("studio.why.rule.maxed", { n: s.count, defaultValue: "已经触发过 {{n}} 次" })}</Why>;
      case "inactive": return <Why tone="plain" tag={t("studio.why.rule.notFired", { defaultValue: "没触发" })}>{t("studio.why.rule.inactive", { defaultValue: "它所在的情境现在没开" })}</Why>;
      case "chance": return <Why tone="plain" tag={t("studio.why.rule.chanceTag", { defaultValue: "没抽中" })}>{t("studio.why.rule.chance", { p: s.percent, defaultValue: "条件满足了，{{p}}% 的概率这次没中" })}</Why>;
      case "timing": {
        const tr = s.trigger;
        const text = tr.kind === "every-n" ? t("studio.why.rule.everyN", { n: tr.n, next: tr.next, defaultValue: "每 {{n}} 回合一次，下次在第 {{next}} 回合" })
          : tr.kind === "crossing" ? t("studio.why.rule.crossing", { defaultValue: "只在越过那条线的那一下触发" })
          : tr.kind === "player-words" ? t("studio.why.rule.playerWords", { defaultValue: "要等玩家说到关键词" })
          : tr.kind === "ai-words" ? t("studio.why.rule.aiWords", { defaultValue: "要等 AI 写到关键词" })
          : tr.kind === "action" ? t("studio.why.rule.action", { defaultValue: "要等玩家点按钮" })
          : tr.kind === "every-turn" ? t("studio.why.rule.nextTurn", { defaultValue: "条件现在满足了，下回合会触发" })
          : t("studio.why.rule.timing", { defaultValue: "触发时机还没到" });
        return <Why tone="plain" tag={t("studio.why.rule.notFired", { defaultValue: "没触发" })}>{text}</Why>;
      }
      default: return null;
    }
  };

  return <>
    {shown.map((row) => <Item key={row.id} dim={row.status.kind !== "fired" && !row.progress && row.failing.length === 0}>
      <div className="flex items-center gap-1.5 text-xs">
        <span className="min-w-0 truncate text-violet-300">{row.name}</span>
        {row.status.kind === "unmet" && <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">{t("studio.why.rule.notFired", { defaultValue: "没触发" })}</span>}
        <span className={cn(row.status.kind !== "unmet" && "ml-auto")}><LocateButton objId={objIdOf(row.id)} disabled={locked} /></span>
      </div>
      {row.progress && <>
        <div className="h-1.5 overflow-hidden rounded bg-muted"><i className="block h-full bg-violet-400"
          style={{ width: `${Math.max(2, Math.min(100, row.progress.target === 0 ? 0 : (row.progress.current / row.progress.target) * 100))}%` }} /></div>
        <div className="flex justify-between text-[11px] tabular-nums text-muted-foreground">
          <span>{t("studio.why.rule.now", { name: variableName(row.progress.variableId.split(".")[0]!), c: row.progress.current, target: row.progress.target, defaultValue: "{{name}} 现在 {{c}} / 要到 {{target}}" })}</span>
          <span>{t("studio.why.rule.left", { n: Math.abs(row.progress.remaining), defaultValue: "还差 {{n}}" })}</span>
        </div>
        {row.progress.eta !== null && <p className="text-[11px] text-muted-foreground">{t("studio.why.rule.eta", { n: row.progress.eta, defaultValue: "照最近的速度，大约还要 {{n}} 回合" })}</p>}
      </>}
      {row.status.kind === "unmet" && (() => {
        // The bar already says how far its own number is.
        const failing = row.progress ? row.failing.filter((c) => c.variableId !== row.progress!.variableId) : row.failing;
        if (failing.length > 0) return failing.map((c, i) => <Why key={i} tone="plain" tag={t("studio.why.lore.tag.condition", { defaultValue: "条件" })}>
          <ConditionNow condition={c} variables={variables} state={state} /></Why>);
        return !row.progress && <Why tone="plain" tag={t("studio.why.rule.notFired", { defaultValue: "没触发" })}>{t("studio.why.rule.unmet", { defaultValue: "条件还没满足" })}</Why>;
      })()}
      {row.status.kind !== "unmet" && ruleWhy(row)}
    </Item>)}
    {rules.length > shown.length && <button type="button" onClick={() => setAll(true)} className="self-start text-[11px] text-muted-foreground hover:text-foreground">
      {t("studio.why.rulesMore", { n: rules.length - shown.length, defaultValue: "还有 {{n}} 条 ›" })}</button>}
  </>;
}
