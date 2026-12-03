import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bot, ChevronLeft, ChevronRight, X } from "lucide-react";
import { computeActiveWorldbookIds, CONTINUITY_KEEP, CONTINUITY_NONE, CONTINUITY_PLAYLIST, UNPLACED_WORLDBOOK_ID, type Variable } from "@yumina/engine";
import { cn } from "@/lib/utils";
import { DESK_SHEET, DESK_SHEET_HEAD } from "../player-desk";
import { useChatStore } from "@/stores/chat";
import { useEditorStore } from "@/stores/editor";
import { useStudioStore } from "@/stores/studio";
import type { PromptSegmentKind, RuntimeRecord } from "../lib/runtime-records";
import { changeHint, explainTurn, type ChangeSource, type HeldReason } from "../lib/turn-explain";
import { sessionDigest } from "../lib/playtest-session";
import { explainLore, scannedTexts, stateBefore } from "../lib/lore-explain";
import { Group, Item, show, Tag, Why } from "./playtest-why-parts";
import { FiredView, LogView, LoreView, ValuesView } from "./playtest-run-views";

const OPEN_KEY = "yumina-playtest-why-open";
const TAB_KEY = "yumina-playtest-why-tab";
/** 这回合 and 设定 read one result; the other three follow the whole run. */
const TABS = ["turn", "lore", "values", "fired", "log"] as const;
type Tab = (typeof TABS)[number];
const readTab = (): Tab => {
  try { const v = localStorage.getItem(TAB_KEY); return (TABS as readonly string[]).includes(v ?? "") ? v as Tab : "turn"; } catch { return "turn"; }
};
const pct = (p: number) => Math.round(p * 100);
export const readWhyOpen = () => { try { return localStorage.getItem(OPEN_KEY) !== "0"; } catch { return true; } };

/** One colour per part of the prompt, in the order the server assembles it. */
const SEGMENT: Record<PromptSegmentKind, { dot: string; label: string }> = {
  lore: { dot: "bg-teal-400", label: "设定 · 每回合都发" },
  persona: { dot: "bg-cyan-300", label: "玩家人设" },
  platform: { dot: "bg-zinc-500", label: "平台指令" },
  examples: { dot: "bg-sky-300", label: "示例对话" },
  "lore-triggered": { dot: "bg-teal-200", label: "设定 · 这回合说到了" },
  memory: { dot: "bg-violet-300", label: "记忆摘要" },
  inputs: { dot: "bg-fuchsia-300", label: "别的情境交过来的" },
  history: { dot: "bg-violet-500", label: "最近的对话" },
  pending: { dot: "bg-rose-300", label: "行为塞进来的" },
  state: { dot: "bg-amber-400", label: "数值和上回合的变化" },
  scene: { dot: "bg-orange-400", label: "现场" },
  post: { dot: "bg-orange-300", label: "回复前最后的提示" },
};

/**
 * Every AI call of this playtest on one time axis, a lane per speaker:
 * solid where it spoke or changed something, hollow where it was woken and
 * chose silence. Once a card has a clock, "turn 3" stops being enough — this
 * is what happened when, and who stayed quiet. Click a dot to read that call.
 */
function Timeline({ turns, silences, picked, onPick, variableName }: {
  turns: RuntimeRecord[];
  silences: Array<{ at: string; speakerId: string; speakerName: string }>;
  picked: string | null;
  onPick: (id: string) => void;
  variableName: (id: string) => string;
}) {
  const { t } = useTranslation("editor");
  type Dot = { at: number; solid: boolean; id?: string; tip: string };
  const lanes = new Map<string, Dot[]>();
  const add = (lane: string, dot: Dot) => { const l = lanes.get(lane) ?? []; l.push(dot); lanes.set(lane, l); };
  const you = t("studio.why.timeline.you", { defaultValue: "你" });
  const card = t("studio.why.seen.card", { defaultValue: "旁白" });
  const judge = t("studio.why.timeline.judge", { defaultValue: "精准追踪" });
  for (const r of turns) {
    const at = Date.parse(r.at);
    const changed = r.changes.length;
    if (r.kind === "action") { add(t("studio.why.actionShort", { defaultValue: "按钮" }), { at, solid: true, id: r.id, tip: "" }); continue; }
    if (r.kind === "quiet") { add(r.quietSpeaker?.name ?? "?", { at, solid: true, id: r.id, tip: changed ? r.changes.map((c) => variableName(c.variableId)).join("、") : "" }); continue; }
    if (r.kind === "turn") add(you, { at, solid: true, id: r.id, tip: "" });
    add(r.prompt?.speaker?.name ?? card, { at, solid: true, id: r.id, tip: "" });
    const asked = r.trace?.asked ?? [];
    if (asked.length > 0) add(judge, { at, solid: asked.some((q) => q.applied), id: r.id, tip: "" });
  }
  for (const s of silences) add(s.speakerName || "?", { at: Date.parse(s.at), solid: false, tip: t("studio.why.timeline.silent", { defaultValue: "叫醒了，没出声" }) });
  const all = [...lanes.values()].flat();
  if (all.length < 2) return null;
  const t0 = Math.min(...all.map((d) => d.at));
  const t1 = Math.max(...all.map((d) => d.at), t0 + 1000);
  const x = (at: number) => 4 + ((at - t0) / (t1 - t0)) * 92;
  const span = Math.round((t1 - t0) / 1000);
  const order = [you, card, ...[...lanes.keys()].filter((k) => k !== you && k !== card && k !== judge), judge].filter((k) => lanes.has(k));
  return (
    <div className="border-b border-border px-3 pb-2 pt-2" data-playtest-timeline>
      <div className="flex flex-col gap-1">
        {order.map((lane) => <div key={lane} className="flex items-center gap-2">
          <span className="w-14 shrink-0 truncate text-[10.5px] text-muted-foreground" title={lane}>{lane}</span>
          <div className="relative h-3.5 flex-1 border-b border-dashed border-border/70">
            {lanes.get(lane)!.map((d, i) => <button key={i} type="button" disabled={!d.id} title={d.tip || undefined}
              onClick={() => d.id && onPick(d.id)}
              className={cn("absolute top-0.5 h-2.5 w-2.5 -translate-x-1/2 rounded-full",
                d.solid ? "bg-amber-400" : "border border-muted-foreground/70 bg-transparent",
                d.id && d.id === picked && "ring-2 ring-foreground/80 ring-offset-1 ring-offset-background")}
              style={{ left: `${x(d.at)}%` }} />)}
          </div>
        </div>)}
      </div>
      <div className="mt-1 flex justify-between pl-16 text-[10px] tabular-nums text-muted-foreground">
        <span>0:00</span><span>{Math.floor(span / 60)}:{String(span % 60).padStart(2, "0")}</span>
      </div>
    </div>
  );
}

/** The playtest's "what happened this turn" column: who moved each value, what
 *  held the others, how far each behavior still is from firing. */
export const writeWhyOpen = (open: boolean) => { try { localStorage.setItem(OPEN_KEY, open ? "1" : "0"); } catch { /* per-viewer convenience only */ } };

export function PlaytestRuntimeLog({ sessionId, overlay = false, desk }: {
  sessionId: string; overlay?: boolean;
  /** On the Player interface page: a sheet of glass beside the screen, opened and closed from the page's bar. */
  desk?: { open: boolean; onOpenChange: (open: boolean) => void };
}) {
  const { t } = useTranslation("editor");
  const records = useChatStore((s) => s.runtimeRecords);
  const silences = useChatStore((s) => s.quietSilences);
  const messages = useChatStore((s) => s.messages);
  const world = useEditorStore((s) => s.worldDraft);
  // Over the card (narrow screens) it only opens when asked.
  const [ownOpen, setOpen] = useState(() => !overlay && readWhyOpen());
  const open = desk ? desk.open : ownOpen;
  const [picked, setPicked] = useState<string | null>(null);
  const [allHeld, setAllHeld] = useState(false);
  const [tab, setTabState] = useState<Tab>(readTab);
  const gameState = useChatStore((s) => s.gameState);
  const streaming = useChatStore((s) => s.isStreaming);
  // While the assistant plays, the creator's hands stay off the session.
  const aiPlaying = useStudioStore((s) => !!s.aiPlaytest && !s.aiPlaytest.done);

  const turns = useMemo(() => records.filter((r) => r.sessionId === sessionId && r.kind !== "restore"), [records, sessionId]);
  const latest = turns[turns.length - 1] ?? null;
  // A new result always takes the column back to the newest turn.
  useEffect(() => { setPicked(null); setAllHeld(false); }, [latest?.id]);
  const current = turns.find((r) => r.id === picked) ?? latest;
  const index = current ? turns.indexOf(current) : -1;
  const explained = useMemo(
    () => current ? explainTurn(world, current, turns.slice(0, index)) : null,
    [world, current, turns, index],
  );

  /** Where the player is: the situations open after this turn, and which of
   *  them this turn opened or closed. Without it the only way to tell that
   *  「后仓」 had opened was the settings' character count going up by 31. */
  const places = useMemo(() => {
    const books = (world.worldbooks ?? []).filter((b) => b.activation?.mode !== "always" && b.id !== UNPLACED_WORLDBOOK_ID);
    if (!current?.state || books.length === 0) return null;
    const now = computeActiveWorldbookIds(books, current.state);
    // The first turn compares with the start of the run: what the turn did
    // not switch (a condition already true, an opening's situation) was
    // already there; a door a word opens starts shut.
    const start = { ...current.state, ruleState: { ...current.state.ruleState, toggledWorldbooks: {} } } as typeof current.state;
    const before = index > 0
      ? (turns[index - 1]?.state ? computeActiveWorldbookIds(books, turns[index - 1]!.state!) : null)
      : computeActiveWorldbookIds(books, start);
    return {
      open: books.filter((b) => now.has(b.id)).map((b) => ({ id: b.id, name: b.name, ai: !!b.station, entered: !!before && !before.has(b.id) })),
      left: before ? books.filter((b) => before.has(b.id) && !now.has(b.id)).map((b) => ({ id: b.id, name: b.name, ai: !!b.station })) : [],
    };
  }, [world.worldbooks, current, turns, index]);

  const digest = useMemo(() => sessionDigest(turns), [turns]);
  /** The state the turn being read started from: what its lore matched on. */
  const before = useMemo(() => index >= 0 ? stateBefore(turns, index) : null, [turns, index]);
  const lore = useMemo(() => {
    if (!current?.injectedEntryIds || !before) return null;
    const texts = scannedTexts(messages, current.messageId, world.settings?.lorebookScanDepth ?? 2);
    return explainLore(world, current.injectedEntryIds, before, texts, current.entryLinkTrace ?? null);
  }, [world, current, before, messages]);
  const turnNumber = current ? current.turnCount ?? index + 1 : null;
  const setTab = (next: Tab) => {
    setTabState(next);
    try { localStorage.setItem(TAB_KEY, next); } catch { /* per-viewer convenience only */ }
  };
  /** From the run's lists back to that result, explained. */
  const jump = (recordId: string) => { setPicked(recordId); setTab("turn"); };

  const toggle = (next: boolean) => {
    if (desk) { desk.onOpenChange(next); return; }
    setOpen(next);
    if (overlay) return;
    writeWhyOpen(next);
  };
  const variable = (id: string) => world.variables.find((v) => v.id === id);
  const ruleName = (id: string) => world.reactions?.find((r) => r.id === id)?.name ?? world.rules?.find((r) => r.id === id)?.name ?? id;

  if (!open && desk) return null;
  if (!open) {
    const moved = latest?.changes.length ?? 0;
    return (
      <button type="button" onClick={() => toggle(true)} data-playtest-why="rail"
        aria-label={t("studio.why.open", { defaultValue: "展开这回合发生了什么" })}
        className="flex w-10 shrink-0 flex-col items-center gap-3 border-l border-border bg-card/40 pt-3 text-muted-foreground hover:text-foreground">
        <ChevronLeft className="h-4 w-4" />
        <span className="text-[11.5px] tracking-[.2em] [writing-mode:vertical-rl]">{t("studio.why.title", { defaultValue: "这回合" })}</span>
        {moved > 0 && <span className="w-7 rounded-full bg-emerald-500/15 py-0.5 text-center text-[10.5px] text-emerald-300 tabular-nums">{moved}</span>}
      </button>
    );
  }

  const varButton = (rootId: string, suffix = "") => {
    const v = variable(rootId);
    return <span className={cn("truncate", v ? "text-sky-300" : "text-muted-foreground")}>{v?.name ?? rootId}{suffix}</span>;
  };
  const hintLine = (v: Variable | undefined) => {
    const hint = changeHint(v);
    return hint
      ? t("studio.why.yourHint", { hint, defaultValue: "你写的：{{hint}}" })
      : <span className="text-amber-300">{t("studio.why.noHint", { defaultValue: "这个数还没写什么时候变" })}</span>;
  };

  const sourceWhy = (source: ChangeSource, rootId: string) => {
    switch (source.kind) {
      case "ai": if (current?.quietSpeaker) return <Why tone="ai" tag={current.quietSpeaker.name}>{t("studio.why.quietChanged", { defaultValue: "安静时自己改的" })}</Why>;
        return source.repaired
        ? <Why tone="fix" tag={t("studio.why.src.repaired", { defaultValue: "补写" })}>{t("studio.why.repaired", { defaultValue: "AI 讲到了但没改数，另一个 AI 检查后补上" })}</Why>
        : <Why tone="ai" tag={t("studio.why.src.ai", { defaultValue: "AI 改的" })}>{hintLine(variable(rootId))}</Why>;
      case "judge": return <Why tone="judge" tag={t("studio.why.src.judge", { defaultValue: "精准追踪" })}>
        {source.confidence !== null && t("studio.why.judgeSure", { p: pct(source.confidence), defaultValue: "判断把握 {{p}}%" })}</Why>;
      case "rule": return <Why tone="rule" tag={t("studio.why.src.rule", { defaultValue: "行为" })}>
        {source.ids.map((id, i) => <span key={id}>{i > 0 && "、"}「{ruleName(id)}」</span>)}
        {t("studio.why.ruleFired", { defaultValue: "触发了" })}</Why>;
      case "action": return <Why tone="rule" tag={t("studio.why.src.action", { defaultValue: "按钮" })}>{t("studio.why.action", { defaultValue: "玩家点了按钮" })}</Why>;
      case "setup": return <Why tone="plain" tag={t("studio.why.src.setup", { defaultValue: "开局设定" })} />;
      case "settle": return <Why tone="plain" tag={t("studio.why.src.settle", { defaultValue: "连带变化" })}>{t("studio.why.settle", { defaultValue: "别的数变了，它跟着算出来" })}</Why>;
      default: return <Why tone="plain" tag={t("studio.why.src.unknown", { defaultValue: "来源未知" })} />;
    }
  };

  const heldWhy = (reason: HeldReason, v: Variable | undefined) => {
    switch (reason.kind) {
      case "dropped": {
        const text = {
          "read-only": t("studio.why.drop.readOnly", { defaultValue: "AI 想改，但这个数设成了 AI 只能看" }),
          internal: t("studio.why.drop.hidden", { defaultValue: "AI 想改，但这个数对 AI 是隐藏的" }),
          inactive: t("studio.why.drop.inactive", { defaultValue: "AI 想改，但这个数现在没启用" }),
          judge: t("studio.why.drop.judge", { defaultValue: "AI 想改，但这个数交给精准追踪管" }),
        }[reason.reason];
        return <Why tone="warn" tag={t("studio.why.tag.blocked", { defaultValue: "被挡了" })}>{text}</Why>;
      }
      case "rejected": return <Why tone="warn" tag={t("studio.why.tag.broken", { defaultValue: "写坏了" })}>{t("studio.why.rejected", { defaultValue: "AI 的写法有错，保留原值" })}</Why>;
      case "judge": {
        const sure = pct(reason.confidence);
        const text = reason.reason === "no-answer"
          ? t("studio.why.judgeNoAnswer", { defaultValue: "这回合没判断出来，保持原值" })
          // A yes/no is usually "has this happened yet" — say it that way.
          : v?.type === "boolean" && reason.chosen === false
            ? t("studio.why.judgeNotYet", { p: sure, defaultValue: "判断还没发生（把握 {{p}}%）" })
          : v?.type === "boolean" && reason.chosen === null
            ? t("studio.why.judgeUnsure", { p: sure, defaultValue: "说不准有没有发生（把握 {{p}}%，要 80% 才改）" })
          : reason.reason === "keep" || reason.reason === "unchanged" || reason.chosen === null || reason.chosen === 0
            ? t("studio.why.judgeKeep", { p: sure, defaultValue: "判断不用变（把握 {{p}}%）" })
            : t("studio.why.judgeBelow", { to: typeof reason.chosen === "number" ? (reason.chosen > 0 ? `+${reason.chosen}` : String(reason.chosen)) : show(reason.chosen), p: sure, defaultValue: "觉得要变成 {{to}}，但把握只有 {{p}}%，要 80% 才改" });
        return <Why tone="judge" tag={t("studio.why.src.judge", { defaultValue: "精准追踪" })}>{text}</Why>;
      }
      case "ai-same": return <Why tone="plain" tag={t("studio.why.tag.same", { defaultValue: "没变化" })}>{t("studio.why.aiSame", { defaultValue: "AI 写了，但和原来的值一样" })}</Why>;
      case "rules-only": return <Why tone="plain" tag={t("studio.why.tag.rulesOnly", { defaultValue: "只给行为" })}>{t("studio.why.rulesOnly", { defaultValue: "只有行为和按钮能改它" })}</Why>;
      default: return <Why tone="plain" tag={t("studio.why.tag.silent", { defaultValue: "AI 没动" })}>{hintLine(v)}</Why>;
    }
  };

  const said = (() => {
    if (!current?.messageId || current.kind === "action" || current.kind === "quiet") return null;
    const i = messages.findIndex((m) => m.id === current.messageId);
    for (let j = i - 1; j >= 0; j -= 1) if (messages[j]!.role === "user") return messages[j]!.content;
    return null;
  })();


  const seen = current?.prompt ?? null;
  const asked = current?.trace?.asked ?? [];
  const jevSubject = (q: (typeof asked)[number]) => {
    if (q.key.startsWith("var__")) return variable(q.key.slice(5))?.name ?? q.key.slice(5);
    if (q.kind === "bgm") return t("studio.why.jev.bgm", { defaultValue: "配乐" });
    if (q.kind === "image") return t("studio.why.jev.image", { defaultValue: "场景图" });
    if (q.kind === "sfx") return t("studio.why.jev.sfx", { name: q.key.replace(/^sfx__/, ""), defaultValue: "音效「{{name}}」" });
    return q.key;
  };
  const jevAnswer = (q: (typeof asked)[number]) => {
    if (q.chosen === null) return t("studio.why.jev.noAnswer", { defaultValue: "没答出来" });
    if (typeof q.chosen === "boolean") return q.chosen ? t("studio.why.jev.yes", { defaultValue: "是" }) : t("studio.why.jev.no", { defaultValue: "否" });
    if (typeof q.chosen === "number") return q.chosen === 0 ? t("studio.why.jev.noChange", { defaultValue: "不变" }) : q.chosen > 0 ? `+${q.chosen}` : String(q.chosen);
    // Music and pictures answer with ids and the judge's own words for "leave
    // it" / "none" / "back to the playlist", none of them a thing to show.
    if (q.chosen === CONTINUITY_KEEP) return t("studio.why.jev.keep", { defaultValue: "不换" });
    if (q.chosen === CONTINUITY_NONE) return t("studio.why.jev.noImage", { defaultValue: "不放图" });
    if (q.chosen === CONTINUITY_PLAYLIST) return t("studio.why.jev.playlist", { defaultValue: "回到歌单" });
    if (q.kind === "image") return world.sceneImages?.find((img) => img.id === q.chosen)?.name || show(q.chosen);
    if (q.kind === "bgm") return world.audioTracks?.find((track) => track.id === q.chosen)?.name || show(q.chosen);
    return show(q.chosen);
  };
  const held = explained?.held ?? [];
  const loud = held.filter((h) => h.reason.kind !== "ai-silent");
  const silent = held.filter((h) => h.reason.kind === "ai-silent");
  const showSilentRows = allHeld || silent.length <= 3;
  const variableName = (id: string) => variable(id)?.name ?? id;

  return (
    // Over the card on a phone it takes the whole width; a 300px sheet left
    // a sliver of chat that read as broken.
    <aside data-playtest-why="column" className={desk
      ? cn("absolute bottom-3 right-3 top-3 z-20 flex w-[340px] max-w-[calc(100%-24px)] flex-col", DESK_SHEET)
      : cn("flex shrink-0 flex-col border-l border-border",
      overlay ? "absolute inset-y-0 right-0 z-20 w-full bg-background shadow-2xl sm:w-[320px] sm:max-w-[90%]" : "w-[320px] bg-card/40")} aria-label={t("studio.why.title", { defaultValue: "这回合" })}>
      <div className={desk ? cn(DESK_SHEET_HEAD, "gap-0.5 pl-2") : "flex items-center gap-0.5 border-b border-border px-1.5 py-1.5"}>
        <div role="tablist" className="flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]">
          {TABS.map((id) => <button key={id} type="button" role="tab" aria-selected={tab === id} data-playtest-why-tab={id} onClick={() => setTab(id)}
            className={desk
              ? cn("flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg px-2.5 text-[12.5px] font-medium transition-colors",
                tab === id ? "bg-white/[0.14] text-foreground" : "text-foreground/60 hover:bg-white/[0.07] hover:text-foreground")
              : cn("shrink-0 whitespace-nowrap rounded-md px-1.5 text-[11.5px] font-medium transition-colors",
              overlay ? "py-1.5" : "py-1",
              tab === id ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground")}>
            {id === "turn" ? t("studio.why.title", { defaultValue: "这回合" })
              : id === "lore" ? t("studio.why.tab.lore", { defaultValue: "设定" })
              : id === "values" ? t("studio.why.tab.values", { defaultValue: "数值" })
              : id === "fired" ? t("studio.why.tab.fired", { defaultValue: "触发" })
              : t("studio.why.tab.log", { defaultValue: "记录" })}
          </button>)}
        </div>
        <button type="button" onClick={() => toggle(false)} aria-label={t("studio.why.close", { defaultValue: "收起" })}
          className={desk
            ? "ml-auto flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-foreground/60 transition-colors hover:bg-white/[0.07] hover:text-foreground"
            : cn("ml-auto shrink-0 rounded text-muted-foreground hover:bg-muted hover:text-foreground", overlay ? "p-1.5" : "p-0.5")}>{desk ? <X className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</button>
      </div>
      {(tab === "lore" || tab === "fired") && current && <div data-why-turn-step className="flex items-center gap-1 border-b border-border px-2 py-1 text-[11px] tabular-nums text-muted-foreground">
        <button type="button" disabled={index <= 0} onClick={() => setPicked(turns[index - 1]?.id ?? null)} aria-label="‹"
          className="rounded p-0.5 hover:bg-muted hover:text-foreground disabled:opacity-30"><ChevronLeft className="h-3.5 w-3.5" /></button>
        <span>{t("studio.why.turnN", { n: turnNumber, defaultValue: "第 {{n}} 回合" })}</span>
        <button type="button" disabled={index >= turns.length - 1} onClick={() => setPicked(turns[index + 1]?.id ?? null)} aria-label="›"
          className="rounded p-0.5 hover:bg-muted hover:text-foreground disabled:opacity-30"><ChevronRight className="h-3.5 w-3.5" /></button>
      </div>}
      {tab === "lore" && <LoreView world={world} lore={lore} state={before} hasTurns={turns.length > 0} locked={aiPlaying} />}
      {tab === "values" && <ValuesView variables={world.variables} values={Object.keys(gameState).length > 0 ? gameState : latest?.state?.variables ?? {}}
        latest={latest} log={digest.log} locked={aiPlaying || streaming}
        onSet={(id, value) => useChatStore.getState().setVariableDirectly(id, value as never)} />}
      {tab === "fired" && <FiredView world={world} rows={digest.fired} turnRules={explained?.rules ?? []} state={current?.state ?? null}
        hasTurns={turns.length > 0} variableName={variableName} onPick={setPicked} locked={aiPlaying} />}
      {tab === "log" && <LogView rows={digest.log} variableName={variableName} onPick={jump} />}
      {tab === "turn" && <>
      <Timeline turns={turns} silences={silences.filter((q) => q.sessionId === sessionId)} picked={current?.id ?? null}
        onPick={setPicked} variableName={(id) => variable(id)?.name ?? id} />
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-3 pb-4 pt-2.5">
        {!current && <p className="py-3 text-xs leading-relaxed text-muted-foreground">
          {t("studio.why.empty", { defaultValue: "发一句话试试，这里会写每个数为什么变、为什么没变。" })}</p>}
        {current?.quietSpeaker && <p className="text-[11.5px] leading-relaxed text-muted-foreground">
          <span className="text-foreground">{current.quietSpeaker.name}</span>
          {" "}{current.group
            ? t("studio.why.groupAnswered", { defaultValue: "接着上一个 AI 回了玩家" })
            : t("studio.why.quietWoke", { defaultValue: "在没人说话时被叫醒" })}</p>}
        {said && <p className="line-clamp-3 text-[11.5px] leading-relaxed text-muted-foreground">
          {t("studio.why.youSaid", { defaultValue: "你说" })} <span className="text-foreground">{said}</span></p>}
        {places && (places.open.length > 0 || places.left.length > 0) && <div data-why-places className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
          {/* An AI is not somewhere the player is: it comes and goes. */}
          <span className="text-muted-foreground">{[...places.open, ...places.left].some((p) => p.ai)
            ? t("studio.why.places.nowAi", { defaultValue: "现在" })
            : t("studio.why.places.now", { defaultValue: "现在在" })}</span>
          {places.open.length === 0 && <span className="text-foreground/80">{t("studio.why.places.cardOnly", { defaultValue: "只有卡本身" })}</span>}
          {places.open.map((p) => <span key={p.id}
            className={cn("rounded-full border px-2 py-0.5", p.entered ? "border-emerald-400/50 bg-emerald-400/10 text-emerald-200" : "border-white/15 text-foreground")}>
            {p.ai && <Bot className="mr-1 inline h-3 w-3 align-[-2px] text-pink-300" />}{p.name}{p.entered && <span className="ml-1 text-[10.5px] text-emerald-300">{p.ai
              ? t("studio.why.places.aiCame", { defaultValue: "来了" })
              : t("studio.why.places.entered", { defaultValue: "刚进来" })}</span>}
          </span>)}
          {places.left.map((p) => <span key={p.id} className="rounded-full border border-dashed border-white/15 px-2 py-0.5 text-muted-foreground line-through decoration-1">
            {p.name}<span className="ml-1 text-[10.5px] no-underline">{p.ai
              ? t("studio.why.places.aiWent", { defaultValue: "走了" })
              : t("studio.why.places.left", { defaultValue: "刚离开" })}</span>
          </span>)}
        </div>}
        {seen && <Group title={t("studio.why.seen.title", { defaultValue: "AI 收到了" })}>
          <Item>
            <div className="flex items-baseline gap-1 text-xs">
              {seen.speaker
                ? <span className="min-w-0 truncate text-foreground">{seen.speaker.name}</span>
                : <span className="text-foreground">{t("studio.why.seen.card", { defaultValue: "旁白" })}</span>}
              <span className="shrink-0 text-muted-foreground">{t("studio.why.seen.speaks", { defaultValue: "在说话" })}</span>
              <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">{t("studio.why.seen.total", { n: seen.totalChars.toLocaleString(), defaultValue: "{{n}} 字" })}</span>
            </div>
            <div className="flex h-2 overflow-hidden rounded-sm bg-muted" aria-hidden>
              {seen.segments.map((seg) => <i key={seg.kind} className={cn("block h-full", SEGMENT[seg.kind].dot)}
                style={{ width: `${seen.totalChars ? (seg.chars / seen.totalChars) * 100 : 0}%` }} />)}
            </div>
            <div className="flex flex-col gap-1 pt-0.5">
              {seen.segments.map((seg) => <div key={seg.kind} className="flex flex-col gap-0.5">
                <div className="flex items-center gap-1.5 text-[11.5px] text-foreground/80">
                  <i className={cn("h-2 w-2 shrink-0 rounded-[2px]", SEGMENT[seg.kind].dot)} />
                  <span className="min-w-0 truncate">{seg.kind === "history"
                    ? t("studio.why.seen.history", { n: seen.historyMessages, defaultValue: "最近 {{n}} 条对话" })
                    : t(`studio.why.seen.seg.${seg.kind}`, { defaultValue: SEGMENT[seg.kind].label })}</span>
                  <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">{seg.chars.toLocaleString()}</span>
                </div>
              </div>)}
              {/* Which entries, and why: the 设定 tab. */}
              {lore && <button type="button" data-why-lore-open onClick={() => setTab("lore")}
                className="self-start text-[11px] text-teal-300/90 hover:text-teal-200">
                {t("studio.why.lore.open", { sent: lore.sent.length, unsent: lore.unsent.length, defaultValue: "设定：发了 {{sent}} 条，没发 {{unsent}} 条 ›" })}</button>}
            </div>
          </Item>
        </Group>}
        {current && current.storyEvents.length > 0 && <Group title={t("studio.why.events", { defaultValue: "AI 触发了" })}>
          {current.storyEvents.map((name) => <Item key={name}><Why tone="rule" tag={t("studio.why.eventTag", { defaultValue: "事件" })}>{name}</Why></Item>)}
        </Group>}
        {explained && explained.changed.length > 0 && <Group title={t("studio.why.changed", { defaultValue: "变了" })}>
          {explained.changed.map((c, i) => <Item key={`${c.rootId}${c.subPath}:${i}`}>
            <div className="flex items-baseline gap-1.5 text-xs tabular-nums">
              {varButton(c.rootId, c.subPath)}
              <span className="min-w-0 truncate text-muted-foreground">{show(c.oldValue)} → <span className="text-foreground">{show(c.newValue)}</span></span>
              {c.delta !== null && c.delta !== 0 && <span className={cn("ml-auto font-semibold", c.delta > 0 ? "text-emerald-300" : "text-red-300")}>{c.delta > 0 ? `+${c.delta}` : c.delta}</span>}
            </div>
            {sourceWhy(c.source, c.rootId)}
          </Item>)}
        </Group>}
        {current && current.changes.length === 0 && current.kind !== "action" && held.length === 0 && <p className="text-[11.5px] text-muted-foreground">
          {current.trace ? t("studio.why.nothing", { defaultValue: "这回合没有数变化。" }) : t("studio.why.oldServer", { defaultValue: "这次没有返回来源信息。" })}</p>}
        {(loud.length > 0 || silent.length > 0) && <Group title={t("studio.why.held", { defaultValue: "没变" })}>
          {[...loud, ...(showSilentRows ? silent : [])].map((h) => <Item key={h.rootId}>
            <div className="flex items-baseline gap-1.5 text-xs tabular-nums">{varButton(h.rootId)}<span className="min-w-0 truncate text-muted-foreground">{show(h.value)}</span></div>
            {heldWhy(h.reason, variable(h.rootId))}
          </Item>)}
          {!showSilentRows && <button type="button" onClick={() => setAllHeld(true)} className="self-start text-[11px] text-muted-foreground hover:text-foreground">
            {t("studio.why.silentMore", { names: silent.slice(0, 3).map((h) => variable(h.rootId)?.name ?? h.rootId).join("、"), n: silent.length, defaultValue: "AI 没动：{{names}} 等 {{n}} 个 ›" })}</button>}
        </Group>}
        {asked.length > 0 && <Group title={t("studio.why.jev.title", { defaultValue: "精准追踪问了" })}>
          {asked.map((q) => <Item key={q.key} dim={!q.applied}>
            <div className="flex items-baseline gap-1.5 text-xs" title={q.question}>
              <span className="min-w-0 truncate text-sky-300">{jevSubject(q)}</span>
              <span className="ml-auto shrink-0 text-[11px] tabular-nums text-muted-foreground">{pct(q.confidence)}%</span>
            </div>
            <div className="h-1 overflow-hidden rounded bg-muted"><i className="block h-full bg-sky-400" style={{ width: `${pct(q.confidence)}%` }} /></div>
            <div className="flex items-start gap-1.5 text-[11.5px] text-foreground/80">
              <Tag tone={q.applied ? "judge" : "plain"}>{q.applied ? t("studio.why.jev.used", { defaultValue: "用了" }) : t("studio.why.jev.notUsed", { defaultValue: "没改" })}</Tag>
              <span className="min-w-0">{jevAnswer(q)}</span>
            </div>
          </Item>)}
        </Group>}
        {/* Each behavior on this turn, fired or why not: the 触发 tab. */}
        {explained && explained.rules.length > 0 && <button type="button" data-why-rules-open onClick={() => setTab("fired")}
          className="self-start text-[11px] text-violet-300/90 hover:text-violet-200">
          {t("studio.why.rulesOpen", { fired: explained.rules.filter((r) => r.status.kind === "fired").length, n: explained.rules.length, defaultValue: "行为：触发了 {{fired}} 条，共 {{n}} 条 ›" })}</button>}
      </div>
      </>}
    </aside>
  );
}
