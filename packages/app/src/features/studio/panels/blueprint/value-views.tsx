import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, X } from "lucide-react";
import type { Variable, WorldDefinition } from "@yumina/engine";
import { editableBehaviors } from "@/features/editor/lib/editable-behaviors";
import { useEditorStore } from "@/stores/editor";
import { cn } from "@/lib/utils";
import {
  fieldText,
  numberFacts,
  parseFieldEdit,
  ruleAmounts,
  withRuleAmount,
  runOf,
  scaleDomain,
  shapeOf,
  stepsToReach,
  targetFor,
  withField,
  withNewItem,
  withoutItem,
  type NumberMover,
} from "./value-shape";

/*
 * A value drawn the way the game uses it. A number is a scale with the
 * places it matters marked on it, the things that move it, and how many
 * times each has to happen to get somewhere — drag an amount and the count
 * and the curve follow. A list is the things in it, one card each, written
 * in place.
 */

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const signed = (n: number) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `−${fmt(Math.abs(n))}` : "0");

// ── numbers ──────────────────────────────────────────────────────────

export function NumberScale({ variable, world, readOnly }: {
  variable: Variable;
  world: Pick<WorldDefinition, "rules" | "reactions" | "worldbooks">;
  readOnly?: boolean;
}) {
  const { t } = useTranslation("editor");
  const facts = useMemo(() => numberFacts(world, variable), [world, variable]);
  // An amount being dragged: the curve and the counts follow it before the
  // behaviour is written, so one drag is one change, not forty.
  const [draft, setDraft] = useState<{ key: string; delta: number } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);

  const start = typeof variable.defaultValue === "number" ? variable.defaultValue : 0;
  const found: NumberMover[] = [...facts.movers];
  if (variable.precise && variable.type === "number") {
    const up = Math.max(0, Math.floor(variable.deltaUp ?? 0));
    const down = Math.max(0, Math.floor(variable.deltaDown ?? 0));
    if (up > 0) found.push({ key: "ai-up", name: t("blueprint.viz.aiMost"), delta: up });
    if (down > 0) found.push({ key: "ai-down", name: t("blueprint.viz.aiMost"), delta: -down });
  } else if (variable.aiAccess !== "read" && variable.aiAccess !== "none") {
    // The AI moves it by what its rule sentence says: "add 8" is a mover too.
    ruleAmounts(variable.behaviorRules ?? variable.updateHints).forEach((a, i) =>
      found.push({ key: `ai-rule-${i}`, name: t("blueprint.viz.aiByRule"), delta: a.delta, ruleSpan: { index: a.index, length: a.length } }),
    );
  }
  const movers = found.map((m) => (draft && m.key === draft.key ? { ...m, delta: draft.delta } : m));
  const { marks } = facts;
  if (movers.length === 0 && marks.length === 0 && variable.min === undefined && variable.max === undefined) return null;

  const [lo, hi] = scaleDomain(variable, marks, movers);
  const pos = (v: number) => `${((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo || 1)) * 100}%`;
  const moving = movers.filter((m) => m.delta !== null && m.delta !== 0);
  const focus = moving.find((m) => m.key === (draft?.key ?? picked)) ?? moving[0];
  const run = focus?.delta ? runOf(start, focus.delta, lo, hi) : null;

  return (
    <div data-viz="number" className="mb-2 space-y-3 rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 pb-3 pt-2.5">
      {/* The scale: its ends, where it starts, and every place a behaviour or
          situation checks it. */}
      <div className="relative pb-5 pt-1">
        <div className="relative h-1.5 rounded-full bg-white/[0.07]">
          <div className="absolute inset-y-0 left-0 rounded-full bg-[rgba(240,198,116,0.35)]" style={{ width: pos(start) }} />
          {marks.map((m) => (
            <span
              key={m.value}
              title={`${m.label} · ${m.op === "lt" || m.op === "lte" ? "<" : m.op === "eq" ? "=" : "≥"} ${fmt(m.value)}`}
              className="absolute -top-1 h-3.5 w-px bg-sky-300/80"
              style={{ left: pos(m.value) }}
            />
          ))}
          <span
            title={t("blueprint.viz.startsAt", { value: fmt(start) })}
            className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#f5d48a] shadow-[0_0_10px_rgba(240,198,116,0.7)]"
            style={{ left: pos(start) }}
          />
        </div>
        <span className="absolute bottom-0 left-0 font-mono text-[10px] text-muted-foreground/50">{fmt(lo)}</span>
        <span className="absolute bottom-0 right-0 font-mono text-[10px] text-muted-foreground/50">{fmt(hi)}</span>
        {marks.map((m) => (
          <span
            key={m.value}
            className="absolute bottom-0 max-w-[30%] -translate-x-1/2 truncate text-[10px] text-sky-200/75"
            style={{ left: pos(m.value) }}
            title={m.label}
          >
            {m.label.includes(fmt(m.value)) ? m.label : `${fmt(m.value)} ${m.label}`}
          </span>
        ))}
      </div>

      {movers.length > 0 && (
        <ul className="space-y-1">
          {movers.map((m) => (
            <MoverRow
              key={m.key}
              mover={m}
              start={start}
              variable={variable}
              marks={marks}
              lit={focus?.key === m.key && moving.length > 1}
              onPick={() => setPicked(m.key)}
              readOnly={readOnly}
              onDrag={(delta) => setDraft(delta === null ? null : { key: m.key, delta })}
            />
          ))}
        </ul>
      )}

      {run && run.length > 2 && <RunCurve run={run} lo={lo} hi={hi} marks={marks.map((m) => m.value)} />}
    </div>
  );
}

function MoverRow({ mover, start, variable, marks, lit, onPick, onDrag, readOnly }: {
  mover: NumberMover;
  start: number;
  variable: Variable;
  marks: Array<{ value: number }>;
  lit: boolean;
  onPick: () => void;
  onDrag: (delta: number | null) => void;
  readOnly?: boolean;
}) {
  const { t } = useTranslation("editor");
  const updateReaction = useEditorStore((s) => s.updateReaction);
  const updateVariableAt = useEditorStore((s) => s.updateVariableAt);
  const drag = useRef<{ x: number; base: number; moved: boolean } | null>(null);
  const [typing, setTyping] = useState(false);

  const editable = !readOnly && (mover.reactionId !== undefined || mover.ruleSpan !== undefined) && mover.delta !== null;
  const write = (delta: number, was: number) => {
    if (mover.ruleSpan) {
      const store = useEditorStore.getState();
      const index = store.worldDraft.variables.findIndex((v) => v.id === variable.id);
      const current = store.worldDraft.variables[index];
      const text = current?.behaviorRules ?? current?.updateHints;
      const next = text ? withRuleAmount(text, mover.ruleSpan, was, delta) : null;
      if (next !== null) updateVariableAt(index, { behaviorRules: next });
      return;
    }
    if (!mover.reactionId || mover.effectIndex === undefined) return;
    const world = useEditorStore.getState().worldDraft;
    const reaction = editableBehaviors(world).find((r) => r.id === mover.reactionId);
    const effect = reaction?.then[mover.effectIndex];
    if (!reaction || !effect || effect.type !== "set") return;
    // The sign is the operation's: a subtract keeps subtracting, only by more or less.
    const amount = effect.operation === "subtract" ? Math.abs(delta) : delta;
    updateReaction(reaction.id, { then: reaction.then.map((e, i) => (i === mover.effectIndex ? { ...e, value: amount } : e)) });
  };

  const target = mover.delta ? targetFor(start, mover.delta, variable, marks as never) : null;
  const steps = target !== null && mover.delta ? stepsToReach(start, target, mover.delta) : null;
  const amountText = mover.setTo !== undefined ? `= ${fmt(mover.setTo)}` : mover.delta === null ? "?" : signed(mover.delta);

  return (
    <li
      onClick={onPick}
      className={cn("flex min-h-7 items-center gap-2 rounded-md px-1.5 text-[11.5px]", lit && "bg-white/[0.05]")}
    >
      <span className="min-w-0 flex-1 truncate text-foreground/80" title={mover.name}>{mover.name}</span>
      {mover.chance !== undefined && <span className="shrink-0 text-[10px] text-muted-foreground/60">{mover.chance}%</span>}
      {editable && typing ? (
        <input
          autoFocus
          type="number"
          defaultValue={Math.abs(mover.delta!)}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") setTyping(false);
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
          onBlur={(e) => {
            const n = Number(e.target.value);
            if (Number.isFinite(n) && e.target.value.trim() !== "") write((Math.sign(mover.delta!) || 1) * Math.abs(n), mover.delta!);
            setTyping(false);
          }}
          className="h-[22px] w-[56px] shrink-0 rounded border border-[rgba(240,198,116,0.5)] bg-black/40 px-1 text-right font-mono text-[11px] outline-none"
        />
      ) : (
        <button
          type="button"
          disabled={!editable}
          title={editable ? t("blueprint.viz.dragHint") : undefined}
          onPointerDown={(e) => {
            if (!editable) return;
            e.stopPropagation();
            (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
            drag.current = { x: e.clientX, base: mover.delta!, moved: false };
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            const steps = Math.round((e.clientX - d.x) / 6);
            if (steps === 0 && !d.moved) return;
            d.moved = true;
            const sign = Math.sign(d.base) || 1;
            const magnitude = Math.max(1, Math.abs(d.base) + steps);
            onDrag(sign * magnitude);
          }}
          onPointerUp={(e) => {
            const d = drag.current;
            drag.current = null;
            if (!d) return;
            if (!d.moved) { setTyping(true); return; }
            const steps = Math.round((e.clientX - d.x) / 6);
            const sign = Math.sign(d.base) || 1;
            write(sign * Math.max(1, Math.abs(d.base) + steps), d.base);
            onDrag(null);
          }}
          className={cn(
            "nodrag shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums",
            mover.delta !== null && mover.delta < 0 ? "text-rose-300" : "text-emerald-300",
            editable ? "cursor-ew-resize bg-white/[0.06] hover:bg-white/10" : "bg-transparent",
          )}
        >
          {amountText}
        </button>
      )}
      {steps !== null && target !== null && (
        <span className="shrink-0 text-[10.5px] tabular-nums text-muted-foreground/70">
          {t("blueprint.viz.timesTo", { count: steps, value: fmt(target) })}
        </span>
      )}
    </li>
  );
}

/** The number after each firing of one mover, with the checked values as lines. */
function RunCurve({ run, lo, hi, marks }: { run: number[]; lo: number; hi: number; marks: number[] }) {
  const { t } = useTranslation("editor");
  const W = 300;
  const H = 64;
  const x = (i: number) => (i / (run.length - 1)) * W;
  const y = (v: number) => H - ((v - lo) / (hi - lo || 1)) * H;
  const d = run.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  return (
    <figure className="space-y-1">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-16 w-full overflow-visible" aria-hidden="true">
        {marks.map((m) => (
          <line key={m} x1={0} x2={W} y1={y(m)} y2={y(m)} stroke="rgba(125,211,252,0.35)" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
        ))}
        <path d={d} fill="none" stroke="#f0c674" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      </svg>
      <figcaption className="flex justify-between text-[10px] text-muted-foreground/50">
        <span>0</span>
        <span>{t("blueprint.viz.firings", { count: run.length - 1 })}</span>
      </figcaption>
    </figure>
  );
}

// ── lists ────────────────────────────────────────────────────────────

/** A field's value, written in place. */
function InlineText({ value, onCommit, readOnly, className }: { value: string; onCommit: (text: string) => void; readOnly?: boolean; className?: string }) {
  const [editing, setEditing] = useState(false);
  if (editing && !readOnly) {
    return (
      <textarea
        autoFocus
        defaultValue={value === "—" ? "" : value}
        rows={Math.min(6, Math.max(1, Math.ceil(value.length / 28)))}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") setEditing(false);
          if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); (e.target as HTMLTextAreaElement).blur(); }
        }}
        onBlur={(e) => {
          if (e.target.value !== value) onCommit(e.target.value);
          setEditing(false);
        }}
        className={cn("w-full resize-none rounded border border-[rgba(240,198,116,0.45)] bg-black/40 px-1 py-0.5 outline-none", className)}
      />
    );
  }
  return (
    <button
      type="button"
      disabled={readOnly}
      onClick={() => setEditing(true)}
      className={cn("block w-full whitespace-pre-wrap break-words rounded px-1 py-0.5 text-left transition-colors enabled:hover:bg-white/[0.06]", className)}
    >
      {value}
    </button>
  );
}

export function ValueCards({ variable, onCommit, readOnly }: {
  variable: Variable;
  onCommit: (value: Variable["defaultValue"]) => void;
  readOnly?: boolean;
}) {
  const { t } = useTranslation("editor");
  const value = variable.defaultValue;
  const shape = shapeOf(value);
  if (!shape) return null;

  if (shape.kind === "words") {
    return (
      <div data-viz="words" className="mb-2 flex flex-wrap gap-1.5">
        {shape.items.map((word, i) => (
          <span key={i} className="group/word flex items-center gap-1 rounded-full bg-white/[0.06] py-0.5 pl-2.5 pr-1 text-[11.5px] text-foreground/85">
            {fieldText(word)}
            {!readOnly && (
              <button type="button" aria-label={t("blueprint.viz.remove")} onClick={() => onCommit((value as unknown[]).filter((_, j) => j !== i) as Variable["defaultValue"])}
                className="rounded-full p-0.5 text-muted-foreground/50 opacity-0 hover:text-foreground group-hover/word:opacity-100">
                <X className="h-2.5 w-2.5" />
              </button>
            )}
          </span>
        ))}
        {!readOnly && (
          <input
            placeholder="+"
            onKeyDown={(e) => {
              e.stopPropagation();
              const text = (e.target as HTMLInputElement).value.trim();
              if (e.key === "Enter" && text) {
                const sample = shape.items[0];
                onCommit([...(value as unknown[]), typeof sample === "number" && Number.isFinite(Number(text)) ? Number(text) : text] as Variable["defaultValue"]);
                (e.target as HTMLInputElement).value = "";
              }
            }}
            className="h-6 w-16 rounded-full border border-dashed border-white/15 bg-transparent px-2 text-[11.5px] outline-none focus:w-28 focus:border-[rgba(240,198,116,0.45)]"
          />
        )}
      </div>
    );
  }

  const commit = (next: unknown) => onCommit(next as Variable["defaultValue"]);
  return (
    <div data-viz="cards" className="mb-2 grid grid-cols-2 gap-2">
      {shape.items.map((item) => (
        <article key={item.key} className="group/card relative min-w-0 rounded-lg border border-white/[0.07] bg-white/[0.03] px-2 pb-2 pt-1.5">
          {item.titleField ? (
            <InlineText
              value={item.title}
              readOnly={readOnly}
              onCommit={(text) => commit(withField(value, item.key, item.titleField!, text))}
              className="pr-5 text-[12px] font-semibold text-foreground"
            />
          ) : (
            <p className="truncate px-1 py-0.5 pr-5 text-[12px] font-semibold text-foreground">{item.title}</p>
          )}
          <dl className="mt-0.5 space-y-0.5">
            {/* The id is how the game finds the item: kept, last and faint. */}
            {[...item.fields.filter((f) => f.name !== "id"), ...item.fields.filter((f) => f.name === "id")].map((f) => (
              <div key={f.name} className="min-w-0">
                <dt className="px-1 text-[9.5px] uppercase tracking-wide text-muted-foreground/45">{f.name}</dt>
                <dd>
                  <InlineText
                    value={fieldText(f.value)}
                    readOnly={readOnly}
                    onCommit={(text) => commit(withField(value, item.key, f.name, parseFieldEdit(f.value, text)))}
                    className={f.name === "id" ? "font-mono text-[10px] text-muted-foreground/45" : "text-[11px] leading-snug text-foreground/75"}
                  />
                </dd>
              </div>
            ))}
          </dl>
          {!readOnly && (
            <button
              type="button"
              aria-label={t("blueprint.viz.remove")}
              onClick={() => commit(withoutItem(value, item.key))}
              className="absolute right-1 top-1 rounded p-0.5 text-muted-foreground/50 opacity-0 transition-opacity hover:bg-white/10 hover:text-foreground group-hover/card:opacity-100"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </article>
      ))}
      {!readOnly && (
        <button
          type="button"
          aria-label={t("blueprint.viz.add")}
          onClick={() => {
            const n = shape.items.length + 1;
            let key = `item_${n}`;
            const taken = new Set(shape.items.map((i) => i.key));
            for (let k = n; taken.has(key); k++) key = `item_${k}`;
            commit(withNewItem(value, key));
          }}
          className="flex min-h-[64px] items-center justify-center rounded-lg border border-dashed border-white/[0.1] text-muted-foreground/50 transition-colors hover:border-[rgba(240,198,116,0.4)] hover:text-foreground"
        >
          <Plus className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}
