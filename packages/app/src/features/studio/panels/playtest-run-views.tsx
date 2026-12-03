import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { GameState, Variable, WorldDefinition } from "@yumina/engine";
import { cn } from "@/lib/utils";
import type { RuntimeRecord } from "../lib/runtime-records";
import { shortWhyOfSource, type RuleRow } from "../lib/turn-explain";
import type { FiredRow, LogRow } from "../lib/playtest-session";
import type { LoreExplanation, LoreSentReason, LoreUnsentReason } from "../lib/lore-explain";
import { ChangeLine, ConditionNow, Delta, Group, Item, LocateButton, RuleRows, show, Tag, Why, type Tone } from "./playtest-why-parts";

/** The playtest column's tabs past 这回合: the lore one turn sent, the values
 *  as they stand, the behaviors, and the run's log. */

const listClass = "flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-3 pb-4 pt-2.5";
const rootOf = (id: string) => id.split(/[.[]/)[0]!;
const Empty = ({ children }: { children: ReactNode }) => <p className="px-3 py-3 text-xs leading-relaxed text-muted-foreground">{children}</p>;

export const behaviorObjId = (world: WorldDefinition, id: string) =>
  (world.rules ?? []).some((r) => r.id === id) && !(world.reactions ?? []).some((r) => r.id === id) ? `rule:${id}` : `reaction:${id}`;

/** Which lore reached the AI on one turn, and why; which did not, and why. */
export function LoreView({ world, lore, state, hasTurns, locked }: {
  world: WorldDefinition;
  lore: LoreExplanation | null;
  /** The state the turn started from, to say what a condition compared. */
  state: GameState | null;
  hasTurns: boolean;
  locked?: boolean;
}) {
  const { t } = useTranslation("editor");
  const [allUnsent, setAllUnsent] = useState(false);
  if (!(world.entries ?? []).some((e) => e.role !== "greeting")) return <Empty>{t("studio.why.lore.none", { defaultValue: "还没有设定，在画布上加一条" })}</Empty>;
  if (!hasTurns) return <Empty>{t("studio.why.lore.empty", { defaultValue: "发一句话，看哪些设定发给了 AI" })}</Empty>;
  if (!lore) return <Empty>{t("studio.why.oldServer", { defaultValue: "这次没有返回来源信息。" })}</Empty>;
  const entryName = (id: string) => world.entries.find((e) => e.id === id)?.name || id;
  const bookName = (id: string) => world.worldbooks?.find((b) => b.id === id)?.name || id;
  const tag = (key: string) => t(`studio.why.lore.tag.${key}` as "studio.why.lore.tag.always");

  const sentWhy = (r: LoreSentReason): { tone: Tone; tag: string; text?: ReactNode } => {
    switch (r.kind) {
      case "always": return { tone: "lore", tag: tag("always") };
      case "switched-on": return { tone: "rule", tag: tag("switchedOn") };
      case "slot": return { tone: "lore", tag: tag("slot"), text: t("studio.why.lore.slotOn", { defaultValue: "界面上的开关开着" }) };
      case "keyword": return { tone: "lore", tag: tag("keyword"), text: r.via
        ? t("studio.why.lore.via", { k: r.keyword, via: entryName(r.via), defaultValue: "「{{via}}」里有「{{k}}」" })
        : t("studio.why.lore.said", { k: r.keyword, defaultValue: "说到了「{{k}}」" }) };
      case "condition": return { tone: "lore", tag: tag("condition"), text: r.conditions.map((c, i) => <span key={i} className="block"><ConditionNow condition={c} variables={world.variables} state={state} /></span>) };
      case "link": return { tone: "lore", tag: tag("link"), text: t("studio.why.lore.with", { name: entryName(r.to), defaultValue: "跟着「{{name}}」一起发" }) };
      default: return { tone: "lore", tag: tag("matched") };
    }
  };
  const unsentWhy = (r: LoreUnsentReason): { tone: Tone; tag: string; text?: ReactNode } => {
    switch (r.kind) {
      case "off": return { tone: "plain", tag: tag("off") };
      case "player-only": return { tone: "plain", tag: tag("playerOnly") };
      case "situation": return { tone: "plain", tag: tag("situation"), text: r.open
        ? t("studio.why.lore.own", { name: bookName(r.worldbookId), defaultValue: "留给「{{name}}」的 AI 自己用" })
        : t("studio.why.lore.closed", { name: bookName(r.worldbookId), defaultValue: "「{{name}}」没开" }) };
      case "slot-off": return { tone: "plain", tag: tag("slot"), text: t("studio.why.lore.slotOff", { defaultValue: "界面上的开关关着" }) };
      case "standby": return { tone: "plain", tag: tag("standby"), text: t("studio.why.lore.standby", { defaultValue: "等行为打开它" }) };
      case "depends": return { tone: "warn", tag: tag("link"), text: t("studio.why.lore.waits", { name: entryName(r.to), defaultValue: "要等「{{name}}」先发" }) };
      case "condition": return { tone: "plain", tag: tag("condition"), text: r.failing.map((c, i) => <span key={i} className="block"><ConditionNow condition={c} variables={world.variables} state={state} /></span>) };
      case "no-keyword": return { tone: "plain", tag: tag("keyword"), text: t("studio.why.lore.nobody", { k: r.keywords.slice(0, 4).join("、") + (r.keywords.length > 4 ? "…" : ""), defaultValue: "没人说到：{{k}}" }) };
      case "secondary": return { tone: "warn", tag: tag("keyword"), text: t("studio.why.lore.second", { k: r.keyword, defaultValue: "说到了「{{k}}」，但第二组关键词没对上" }) };
      case "budget": return { tone: "warn", tag: tag("budget"), text: t("studio.why.lore.budget", { defaultValue: "对上了，但设定预算用完了" }) };
    }
  };
  const row = (id: string, name: string, why: { tone: Tone; tag: string; text?: ReactNode }, dim?: boolean, before?: string) => (
    <Item key={id} dim={dim}>
      <div className="flex items-center gap-1.5 text-xs">
        <span className="min-w-0 flex-1 truncate text-teal-200">{name}</span>
        <LocateButton objId={`entry:${id}`} disabled={locked} />
      </div>
      <Why tone={why.tone} tag={why.tag}>{why.text}</Why>
      {before && <Why tone="lore" tag={tag("link")}>{t("studio.why.lore.before", { name: entryName(before), defaultValue: "放在「{{name}}」前面" })}</Why>}
    </Item>
  );
  const unsent = allUnsent ? lore.unsent : lore.unsent.slice(0, 8);
  return (
    <div data-playtest-lore className={cn(listClass, "gap-3.5")}>
      <Group title={t("studio.why.lore.sent", { n: lore.sent.length, defaultValue: "发了 · {{n}}" })}>
        {lore.sent.map((r) => row(r.id, r.name, sentWhy(r.reason), false, r.before))}
      </Group>
      {lore.unsent.length > 0 && <Group title={t("studio.why.lore.unsent", { n: lore.unsent.length, defaultValue: "没发 · {{n}}" })}>
        {unsent.map((r) => row(r.id, r.name, unsentWhy(r.reason), r.reason.kind === "off" || r.reason.kind === "player-only"))}
        {lore.unsent.length > unsent.length && <button type="button" onClick={() => setAllUnsent(true)} className="self-start text-[11px] text-muted-foreground hover:text-foreground">
          {t("studio.why.rulesMore", { n: lore.unsent.length - unsent.length, defaultValue: "还有 {{n}} 条 ›" })}</button>}
      </Group>}
    </div>
  );
}

/** Every value the card keeps, as it stands now. What the last result moved
 *  lights up for a moment and keeps its +/−. A row opens to how it moved this
 *  test, and to setting it — for this test only, the card is never written. */
export function ValuesView({ variables, values, latest, log, locked, onSet }: {
  variables: Variable[];
  values: Record<string, unknown>;
  latest: RuntimeRecord | null;
  log: LogRow[];
  /** No setting while a reply is being written or the assistant plays. */
  locked?: boolean;
  /** Sets a value in the running test session only. */
  onSet?: (id: string, value: unknown) => void;
}) {
  const { t } = useTranslation("editor");
  const [fresh, setFresh] = useState<Set<string>>(() => new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  useEffect(() => {
    if (!latest || latest.changes.length === 0) { setFresh(new Set()); return; }
    setFresh(new Set(latest.changes.map((c) => rootOf(c.variableId))));
    const timer = window.setTimeout(() => setFresh(new Set()), 2400);
    return () => window.clearTimeout(timer);
  }, [latest]);
  const deltas = useMemo(() => {
    const out = new Map<string, number>();
    for (const c of latest?.changes ?? []) {
      if (typeof c.oldValue === "number" && typeof c.newValue === "number" && c.variableId === rootOf(c.variableId)) out.set(c.variableId, (out.get(c.variableId) ?? 0) + c.newValue - c.oldValue);
    }
    return out;
  }, [latest]);
  const shown = variables.filter((v) => !v.internal);
  if (shown.length === 0) return <Empty>{t("studio.why.noVars", { defaultValue: "还没有数值，在画布上加一个" })}</Empty>;
  return (
    <div data-playtest-values className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-4 pt-2">
      {shown.map((v) => {
        const value = v.id in values ? values[v.id] : v.defaultValue;
        const full = typeof value === "string" ? value : JSON.stringify(value) ?? "";
        const isOpen = openId === v.id;
        return (
          <div key={v.id} className={cn("rounded-md", isOpen && "border border-border/70 bg-card/70")}>
            <button type="button" data-fresh={fresh.has(v.id) || undefined} aria-expanded={isOpen} onClick={() => setOpenId(isOpen ? null : v.id)}
              className={cn("flex w-full items-baseline gap-2 rounded-md px-2 py-1.5 text-left text-xs tabular-nums transition-colors duration-1000 hover:bg-muted/40",
                fresh.has(v.id) ? "bg-emerald-400/15" : "bg-transparent")}>
              <span className="min-w-0 flex-1 truncate text-sky-300" title={v.name}>{v.name}</span>
              <span className="max-w-[55%] truncate text-foreground" title={full}>{Array.isArray(value) ? t("studio.entity.itemCount", { count: value.length }) : show(value)}</span>
              <Delta delta={deltas.get(v.id) ?? null} />
            </button>
            {isOpen && <ValueDetail variable={v} value={value} log={log} locked={locked} onSet={onSet} />}
          </div>
        );
      })}
    </div>
  );
}

function ValueDetail({ variable, value, log, locked, onSet }: { variable: Variable; value: unknown; log: LogRow[]; locked?: boolean; onSet?: (id: string, value: unknown) => void }) {
  const { t } = useTranslation("editor");
  const text = (v: unknown) => typeof v === "string" ? v : JSON.stringify(v) ?? "";
  const [draft, setDraft] = useState(() => text(value));
  useEffect(() => { setDraft(text(value)); }, [value]);
  const parsed = ((): { ok: true; value: unknown } | { ok: false } => {
    if (variable.type === "number") { const n = Number(draft); return draft.trim() !== "" && Number.isFinite(n) ? { ok: true, value: n } : { ok: false }; }
    if (variable.type === "string") return { ok: true, value: draft };
    try {
      const next: unknown = JSON.parse(draft);
      return next !== null && typeof next === "object" ? { ok: true, value: next } : { ok: false };
    } catch { return { ok: false }; }
  })();
  const set = (next: unknown) => onSet?.(variable.id, next);
  const busy = locked || !onSet;
  const moves = log.flatMap((row) => row.changes.filter((c) => c.rootId === variable.id).map((c, i) => ({ key: `${row.recordId}:${i}`, turn: row.turn, change: c })));
  return (
    <div className="flex flex-col gap-2 px-2 pb-2 pt-1">
      <div className="flex items-center gap-1.5">
        {variable.type === "boolean"
          ? ([true, false] as const).map((b) => <button key={String(b)} type="button" disabled={busy || value === b} onClick={() => set(b)}
            className={cn("rounded-md border px-2.5 py-1 text-xs", value === b ? "border-sky-400/50 bg-sky-400/10 text-sky-200" : "border-border text-muted-foreground hover:text-foreground", "disabled:cursor-default")}>
            {b ? "✓" : "✗"}</button>)
          : <form className="flex min-w-0 flex-1 items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); if (parsed.ok && !busy) set(parsed.value); }}>
            <input value={draft} onChange={(e) => setDraft(e.target.value)} disabled={busy} inputMode={variable.type === "number" ? "decimal" : undefined}
              aria-label={variable.name} data-playtest-value-input={variable.id}
              className={cn("min-w-0 flex-1 rounded-md border bg-background/60 px-2 py-1 text-xs tabular-nums outline-none focus:border-sky-400/60",
                parsed.ok ? "border-border" : "border-red-400/60")} />
            <button type="submit" disabled={busy || !parsed.ok || draft === text(value)}
              className="shrink-0 rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-foreground disabled:opacity-40">
              {t("studio.why.values.set", { defaultValue: "改" })}</button>
          </form>}
        <span className={cn(variable.type === "boolean" && "ml-auto")}><LocateButton objId={`var:${variable.id}`} disabled={locked} /></span>
      </div>
      {moves.length === 0
        ? <p className="text-[11px] text-muted-foreground">{t("studio.why.values.still", { defaultValue: "这次试玩里还没变过" })}</p>
        : <div className="flex flex-col gap-0.5">
          {moves.slice(0, 8).map((m) => {
            const why = shortWhyOfSource(m.change.source);
            return <ChangeLine key={m.key} change={m.change}
              label={<span className="text-muted-foreground">{t("studio.why.turnN", { n: m.turn, defaultValue: "第 {{n}} 回合" })}</span>}
              tag={why && <Tag tone={why.tone}>{t(`studio.why.${why.key}` as "studio.why.src.ai")}</Tag>} />;
          })}
        </div>}
    </div>
  );
}

/** The behaviors on the turn being read — fired, or what kept each back —
 *  then every firing this test, newest first, with what it moved. */
export function FiredView({ world, rows, turnRules, state, hasTurns, variableName, onPick, locked }: {
  world: WorldDefinition;
  rows: FiredRow[];
  turnRules: RuleRow[];
  state: GameState | null;
  hasTurns: boolean;
  variableName: (id: string) => string;
  onPick: (recordId: string) => void;
  locked?: boolean;
}) {
  const { t } = useTranslation("editor");
  const listRef = useRef<HTMLDivElement | null>(null);
  const ruleName = (id: string) => world.reactions?.find((r) => r.id === id)?.name ?? world.rules?.find((r) => r.id === id)?.name ?? id;
  if ((world.reactions ?? []).length === 0 && (world.rules ?? []).length === 0) return <Empty>{t("studio.why.firedNone", { defaultValue: "还没有行为，在画布上加一个" })}</Empty>;
  if (!hasTurns) return <Empty>{t("studio.why.firedEmpty", { defaultValue: "发一句话，看哪些行为会触发" })}</Empty>;
  return (
    <div ref={listRef} data-playtest-fired className={cn(listClass, "gap-3.5")}>
      {turnRules.length > 0 && <Group title={t("studio.why.rules", { defaultValue: "行为" })}>
        <RuleRows rules={turnRules} variables={world.variables} state={state} objIdOf={(id) => behaviorObjId(world, id)} locked={locked} />
      </Group>}
      {rows.length > 0 && <Group title={t("studio.why.firedSession", { n: rows.length, defaultValue: "这次试玩触发过 · {{n}}" })}>
        {rows.map((row) => <Item key={row.key}>
          <div className="flex items-center gap-1.5 text-xs">
            <span className="min-w-0 truncate text-violet-300">{ruleName(row.ruleId)}</span>
            <button type="button" onClick={() => { onPick(row.recordId); listRef.current?.scrollTo({ top: 0 }); }}
              className="ml-auto shrink-0 rounded px-1 text-[11px] tabular-nums text-muted-foreground hover:bg-muted hover:text-foreground">
              {t("studio.why.turnN", { n: row.turn, defaultValue: "第 {{n}} 回合" })} ›</button>
            <LocateButton objId={behaviorObjId(world, row.ruleId)} disabled={locked} />
          </div>
          {row.changes.length > 0
            ? row.changes.map((c, i) => <ChangeLine key={`${c.rootId}${c.subPath}:${i}`} change={c} label={`${variableName(c.rootId)}${c.subPath}`} />)
            : <span className="text-[11.5px] text-muted-foreground">{t("studio.why.firedNoChange", { defaultValue: "没改数值" })}</span>}
        </Item>)}
      </Group>}
    </div>
  );
}

/** One entry per result: what changed, and who changed it. */
export function LogView({ rows, variableName, onPick }: {
  rows: LogRow[];
  variableName: (id: string) => string;
  onPick: (recordId: string) => void;
}) {
  const { t } = useTranslation("editor");
  if (rows.length === 0) return <Empty>{t("studio.why.logEmpty", { defaultValue: "发一句话，这里按回合记下变化" })}</Empty>;
  return (
    <div data-playtest-log className={listClass}>
      {rows.map((row) => <button key={row.recordId} type="button" onClick={() => onPick(row.recordId)}
        className="flex flex-col gap-1 border-b border-border/50 px-1 pb-2 pt-1 text-left last:border-b-0 hover:bg-muted/30">
        <div className="flex items-baseline gap-1.5 text-[11px] text-muted-foreground">
          <span className="tabular-nums">{t("studio.why.turnN", { n: row.turn, defaultValue: "第 {{n}} 回合" })}</span>
          {row.kind === "action" && <Tag tone="rule">{t("studio.why.actionShort", { defaultValue: "按钮" })}</Tag>}
          {row.speaker && <Tag tone="ai">{row.speaker}</Tag>}
        </div>
        {row.changes.length > 0
          ? row.changes.map((c, i) => {
            const why = shortWhyOfSource(c.source);
            return <ChangeLine key={`${c.rootId}${c.subPath}:${i}`} change={c} label={`${variableName(c.rootId)}${c.subPath}`}
              tag={why && <Tag tone={why.tone}>{t(`studio.why.${why.key}` as "studio.why.src.ai")}</Tag>} />;
          })
          : <span className="text-[11.5px] text-muted-foreground">{t("studio.why.nothing", { defaultValue: "这回合没有数变化。" })}</span>}
      </button>)}
    </div>
  );
}
