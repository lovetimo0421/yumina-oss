import { Fragment, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ImagePlus, Plus, Star, X } from "lucide-react";
import type { ConceptBoardData, ConceptDirection, ConceptScreenRegion, ConceptSpark, ScreenRegionKind } from "@yumina/engine";
import { useEditorStore } from "@/stores/editor";
import { resolveImageUrl, thumbnailImageUrl } from "@/lib/asset-url";
import { cn } from "@/lib/utils";

/**
 * What each concept board draws, and how the creator changes it in place:
 * every word is written where it stands (click, type, Enter), an item comes
 * and goes with the ＋ and × that show while the pointer is on it, a colour
 * opens the colour picker, a picture is dropped or picked onto its spot.
 * Nothing on a board is a form; it is the board itself that is edited.
 */

/** The Studio's glass desk (styles/studio-material.css): four inks, hairlines,
 *  and gold only as light — a glow, a lit dot — never as paint. */
export const ink = {
  board: "rgba(14,15,22,0.92)", inner: "rgba(255,255,255,0.03)", line: "var(--studio-line, rgba(255,255,255,0.07))",
  fg: "var(--studio-ink, #ebe7de)", soft: "var(--studio-ink-2, rgba(235,231,222,0.66))", muted: "var(--studio-ink-3, rgba(235,231,222,0.46))",
  faint: "var(--studio-ink-4, rgba(235,231,222,0.3))", lamp: "var(--studio-lamp, #f0c674)",
};
const LAMP_GLOW = "0 0 0 1px rgba(240,198,116,0.45), 0 0 16px rgba(240,198,116,0.22)";
export const pic = (src: string, w = 480) => thumbnailImageUrl(src, w) ?? resolveImageUrl(src) ?? "";

export type Upload = (file: File) => Promise<string | null>;
export interface BoardProps {
  data: ConceptBoardData;
  set: (next: ConceptBoardData) => void;
  readOnly: boolean;
  upload: Upload;
  /** Drawing width of a half-width board. */
  width: number;
}

/* ── Editing pieces ─────────────────────────────────────────────────────── */

/** Words that are written where they stand. */
export function Editable({ value, onCommit, placeholder, readOnly, multiline, className, style, max }: {
  value: string; onCommit: (next: string) => void; placeholder: string; readOnly: boolean;
  multiline?: boolean; className?: string; style?: CSSProperties; max: number;
}) {
  const [editing, setEditing] = useState(false);
  const ref = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  useEffect(() => { if (editing) { ref.current?.focus(); ref.current?.select(); } }, [editing]);
  if (!editing) {
    return (
      <span
        role={readOnly ? undefined : "button"}
        tabIndex={readOnly ? undefined : 0}
        onClick={(e) => { if (!readOnly) { e.stopPropagation(); setEditing(true); } }}
        onKeyDown={(e) => { if (!readOnly && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); setEditing(true); } }}
        data-concept-editable=""
        className={cn(className, !readOnly && "cursor-text rounded-[3px] outline-none hover:bg-white/[0.06] focus-visible:bg-[rgba(240,198,116,0.1)]")}
        style={{ ...style, ...(value ? {} : { color: ink.faint }) }}
      >
        {value || placeholder}
      </span>
    );
  }
  const commit = (next: string) => { setEditing(false); if (next.trim() !== value) onCommit(next.trim().slice(0, max)); };
  const common = {
    ref,
    defaultValue: value,
    placeholder,
    maxLength: max,
    onBlur: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => commit(e.currentTarget.value),
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      e.stopPropagation();
      if (e.key === "Escape") { setEditing(false); return; }
      if (e.key === "Enter" && (!multiline || !e.shiftKey)) { e.preventDefault(); commit(e.currentTarget.value); }
    },
    onPointerDown: (e: React.PointerEvent) => e.stopPropagation(),
    className: cn(className, "w-full min-w-0 rounded-[4px] border px-1 outline-none studio-control-focus"),
    style: { ...style, color: ink.fg },
  };
  return multiline ? <textarea rows={2} {...common} className={cn(common.className, "resize-none")} /> : <input {...common} />;
}

/** A small × that shows while the pointer is on its item. */
function Remove({ onClick, readOnly, className, label }: { onClick: () => void; readOnly: boolean; className?: string; label: string }) {
  if (readOnly) return null;
  return (
    <button type="button" aria-label={label} title={label} onClick={(e) => { e.stopPropagation(); onClick(); }}
      className={cn("grid h-4 w-4 place-items-center rounded-full bg-[#222533] text-[rgba(235,231,222,0.66)] shadow opacity-0 transition-opacity hover:bg-red-500/80 hover:text-white group-hover/item:opacity-100 focus-visible:opacity-100", className)}>
      <X className="h-2.5 w-2.5" />
    </button>
  );
}

/** A ＋ that shows while the pointer is on the board. */
function Add({ onClick, readOnly, label, className }: { onClick: () => void; readOnly: boolean; label: string; className?: string }) {
  if (readOnly) return null;
  return (
    <button type="button" onClick={(e) => { e.stopPropagation(); onClick(); }} data-concept-add=""
      className={cn("inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium opacity-0 transition-[opacity,background-color] hover:bg-white/[0.06] hover:!opacity-100 group-hover/board:opacity-80 focus-visible:opacity-100", className)}
      style={{ color: ink.muted }}>
      <Plus className="h-3 w-3" />{label}
    </button>
  );
}

/** A colour that opens the colour picker. */
function Swatch({ value, onChange, readOnly, className, style, children }: { value: string; onChange: (hex: string) => void; readOnly: boolean; className?: string; style?: CSSProperties; children?: ReactNode }) {
  return (
    <label className={cn("relative block", !readOnly && "cursor-pointer", className)} style={{ background: value, ...style }} onClick={(e) => e.stopPropagation()}>
      {!readOnly && <input type="color" value={value} onChange={(e) => onChange(e.target.value)} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" aria-label={value} />}
      {children}
    </label>
  );
}

/** A spot a picture is dropped on or picked into. */
function PictureSpot({ src, onPick, readOnly, upload, className, style, children, dropOnly }: {
  src?: string; onPick: (src: string | undefined) => void; readOnly: boolean; upload: Upload; className?: string; style?: CSSProperties; children?: ReactNode;
  /** Too small for buttons (an avatar): a picture is dropped on it. */
  dropOnly?: boolean;
}) {
  const { t } = useTranslation("editor");
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const take = async (file: File | undefined) => {
    if (!file || !file.type.startsWith("image/")) return;
    setBusy(true);
    try { const made = await upload(file); if (made) onPick(made); } finally { setBusy(false); }
  };
  const choose = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.onchange = () => void take(input.files?.[0]);
    input.click();
  };
  return (
    <div
      className={cn("group/pic relative overflow-hidden", over && "shadow-[0_0_0_2px_rgba(240,198,116,0.6),0_0_20px_rgba(240,198,116,0.25)]", className)}
      style={style}
      onDragOver={(e) => { if (!readOnly && e.dataTransfer.types.includes("Files")) { e.preventDefault(); e.stopPropagation(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { if (readOnly) return; e.preventDefault(); e.stopPropagation(); setOver(false); void take(e.dataTransfer.files?.[0]); }}
    >
      {src && <img src={pic(src)} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover" />}
      {children}
      {!readOnly && !dropOnly && (
        <div className="absolute right-1.5 top-1.5 flex gap-1 opacity-0 transition-opacity group-hover/pic:opacity-100">
          <button type="button" onClick={(e) => { e.stopPropagation(); choose(); }} title={t("blueprint.concepts.picture")} aria-label={t("blueprint.concepts.picture")}
            className="grid h-6 w-6 place-items-center rounded-md bg-[rgba(24,26,36,0.8)] text-[rgba(235,231,222,0.8)] backdrop-blur hover:text-white">
            <ImagePlus className="h-3.5 w-3.5" />
          </button>
          {src && (
            <button type="button" onClick={(e) => { e.stopPropagation(); onPick(undefined); }} title={t("blueprint.concepts.removeItem")} aria-label={t("blueprint.concepts.removeItem")}
              className="grid h-6 w-6 place-items-center rounded-md bg-[rgba(24,26,36,0.8)] text-[rgba(235,231,222,0.8)] backdrop-blur hover:bg-red-500/70 hover:text-white">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}
      {busy && <div className="absolute inset-0 grid place-items-center bg-black/40 text-[11px] text-white/80">…</div>}
    </div>
  );
}

const replace = <T,>(list: T[], i: number, item: T) => list.map((x, j) => (j === i ? item : x));
const without = <T,>(list: T[], i: number) => list.filter((_, j) => j !== i);
const PALETTES = [["#1b2533", "#3a4652", "#e2ae55", "#d8d2c4"], ["#1d1a2b", "#5b4b8a", "#e48fa8", "#f2e6d8"], ["#13261f", "#2f5d4a", "#c9b26b", "#e8e2cf"], ["#2b1a14", "#7a3b26", "#e0894a", "#f0dcc0"]];

/* ── Sparks ─────────────────────────────────────────────────────────────── */

/**
 * Thinking around the creator's idea: their sentence in the middle, thoughts
 * around it to react to, never options to pick one of. A thought is lit with
 * the star, taken off with ×, and the creator writes their own beside the
 * assistant's; the next round grows from what is lit and written.
 */
export function Sparks({ data, set, readOnly, onFollow }: BoardProps & { onFollow: (sparks: ConceptSpark[]) => void }) {
  const { t } = useTranslation("editor");
  const list = data.sparks ?? [];
  const put = (i: number, x: ConceptSpark) => set({ ...data, sparks: replace(list, i, x) });
  const kept = list.filter((x) => x.text.trim() && (x.liked || x.mine));
  const showSeed = !readOnly || !!data.seed;
  return (
    <div className="flex flex-col gap-2.5">
      <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gridAutoFlow: "row dense" }}>
        {showSeed && (
          <div data-spark-seed="" className="flex items-center justify-center rounded-lg px-4 py-5 text-center" style={{ gridColumn: "2 / span 2", gridRow: "1 / span 2", background: "radial-gradient(80% 90% at 50% 50%, rgba(240,198,116,0.09), transparent 75%)" }}>
            <Editable value={data.seed ?? ""} max={160} multiline readOnly={readOnly} placeholder={t("blueprint.concepts.ph.seed")} onCommit={(seed) => set({ ...data, seed })}
              className="text-[15px] font-semibold leading-relaxed tracking-tight" />
          </div>
        )}
        {list.map((x, i) => (
          <div key={x.id} data-spark={x.id} data-spark-lit={x.liked ? "" : undefined}
            className={cn("group/item relative flex min-h-[72px] flex-col gap-1 rounded-lg border px-2.5 pb-2 pt-1.5 transition-shadow", x.liked ? "studio-lamp-ring" : "studio-glass-flush")}
            style={x.mine && !x.liked ? { borderStyle: "dashed" } : undefined}>
            <div className="flex h-4 items-center gap-1">
              <span className="min-w-0 flex-1 truncate text-[10px] leading-none" style={{ color: ink.muted }}>
                {x.mine ? t("blueprint.concepts.mine") : <Editable value={x.tag ?? ""} max={8} readOnly={readOnly} placeholder={readOnly ? "" : t("blueprint.concepts.ph.tag")} onCommit={(tag) => put(i, { ...x, tag })} />}
              </span>
              {!readOnly && (
                <button type="button" aria-pressed={!!x.liked} aria-label={t("blueprint.concepts.light")} title={t("blueprint.concepts.light")} data-spark-light=""
                  onClick={(e) => { e.stopPropagation(); put(i, { ...x, liked: x.liked ? undefined : true }); }}
                  className={cn("grid h-4 w-4 place-items-center rounded-full transition-opacity", x.liked ? "opacity-100" : "opacity-0 group-hover/item:opacity-100 focus-visible:opacity-100")}
                  style={{ color: x.liked ? ink.lamp : ink.muted }}>
                  <Star className="h-3 w-3" fill={x.liked ? "currentColor" : "none"} />
                </button>
              )}
              {readOnly && x.liked && <Star className="h-3 w-3" style={{ color: ink.lamp }} fill="currentColor" />}
              <Remove readOnly={readOnly} label={t("blueprint.concepts.removeItem")} onClick={() => set({ ...data, sparks: without(list, i) })} />
            </div>
            <Editable value={x.text} max={60} multiline readOnly={readOnly} placeholder={t("blueprint.concepts.ph.spark")} onCommit={(text) => put(i, { ...x, text })}
              className="text-[12.5px] leading-snug" />
          </div>
        ))}
      </div>
      {!readOnly && (
        <div className="flex items-center gap-2">
          {list.length < 12 && <Add readOnly={readOnly} label={t("blueprint.concepts.add.spark")} onClick={() => set({ ...data, sparks: [...list, { id: `s${Date.now().toString(36)}`, text: "", mine: true }] })} />}
          <span className="flex-1" />
          {kept.length > 0 && (
            <button type="button" onClick={() => onFollow(kept)} data-spark-follow="" className="studio-button-lit rounded-md border px-2.5 py-1 text-[11.5px] font-medium">
              {t("blueprint.concepts.follow")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/* ── Directions ─────────────────────────────────────────────────────────── */

/** A direction with no picture yet: its colours, washed together like light on a wall. */
function paletteArt(palette: string[] | undefined): CSSProperties {
  const [a = "#2c3b4a", b = "#141414", c = "#e2ae55", d = a] = palette ?? [];
  return {
    background: `radial-gradient(70% 90% at 18% 20%, ${a} 0%, transparent 70%),
      radial-gradient(60% 70% at 82% 28%, ${c}b3 0%, transparent 65%),
      radial-gradient(90% 80% at 60% 110%, ${d}cc 0%, transparent 70%), ${b}`,
  };
}

export function Directions({ data, set, readOnly, upload, onPick }: BoardProps & { onPick: (o: ConceptDirection) => void }) {
  const { t } = useTranslation("editor");
  const list = data.directions ?? [];
  const put = (i: number, o: ConceptDirection) => set({ ...data, directions: replace(list, i, o) });
  return (
    <div className="flex flex-col gap-2">
      <div className="grid items-start gap-3" style={{ gridTemplateColumns: `repeat(${Math.max(2, list.length)}, minmax(0, 1fr))` }}>
        {list.map((o, i) => {
          const picked = data.picked === o.id;
          const dim = !!data.picked && !picked;
          const palette = o.palette?.length ? o.palette : PALETTES[i % PALETTES.length]!;
          return (
            <div key={o.id} data-direction={o.id}
              className={cn("group/item relative flex flex-col overflow-hidden rounded-lg border transition-[opacity,box-shadow]", picked ? "studio-lamp-ring" : "studio-glass-flush", dim && "opacity-40 hover:opacity-90")}>
              <PictureSpot src={o.image} onPick={(src) => put(i, { ...o, image: src })} readOnly={readOnly} upload={upload}
                style={{ height: dim ? 44 : 112, ...(o.image ? {} : paletteArt(palette)) }}>
                <div className="absolute bottom-2 left-2 flex gap-1">
                  {palette.map((c, k) => (
                    <Swatch key={k} value={c} readOnly={readOnly} onChange={(hex) => put(i, { ...o, palette: replace(palette, k, hex) })}
                      className="h-3 w-3 rounded-full border border-white/30 shadow" />
                  ))}
                </div>
              </PictureSpot>
              <Remove readOnly={readOnly || list.length <= 1} label={t("blueprint.concepts.removeItem")} className="absolute left-1.5 top-1.5"
                onClick={() => set({ ...data, directions: without(list, i), ...(picked ? { picked: undefined } : {}) })} />
              <div className="flex flex-1 flex-col gap-1.5 px-3 pb-3 pt-2.5">
                <Editable value={o.name} max={40} readOnly={readOnly} placeholder={t("blueprint.concepts.ph.name")} onCommit={(v) => put(i, { ...o, name: v })}
                  className="text-[13px] font-bold leading-snug tracking-tight" />
                {!dim && <Editable value={o.line} max={160} multiline readOnly={readOnly} placeholder={t("blueprint.concepts.ph.line")} onCommit={(v) => put(i, { ...o, line: v })}
                  className="text-[12px] leading-relaxed" style={{ color: ink.soft }} />}
                {!dim && (
                  <dl className="m-0 grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-0.5 text-[11.5px]">
                    {(o.facts ?? []).map((f, k) => (
                      <Fragment key={k}>
                        <dt className="group/item"><Editable value={f.k} max={12} readOnly={readOnly} placeholder={t("blueprint.concepts.ph.factKey")} onCommit={(v) => put(i, { ...o, facts: replace(o.facts ?? [], k, { ...f, k: v }) })} style={{ color: ink.muted }} /></dt>
                        <dd className="m-0"><Editable value={f.v} max={40} readOnly={readOnly} placeholder={t("blueprint.concepts.ph.factValue")} onCommit={(v) => put(i, { ...o, facts: replace(o.facts ?? [], k, { ...f, v }) })} /></dd>
                        <span className="group/item"><Remove readOnly={readOnly} label={t("blueprint.concepts.removeItem")} onClick={() => put(i, { ...o, facts: without(o.facts ?? [], k) })} /></span>
                      </Fragment>
                    ))}
                  </dl>
                )}
                {!dim && (o.facts?.length ?? 0) < 3 && <Add readOnly={readOnly} label={t("blueprint.concepts.add.fact")} className="self-start" onClick={() => put(i, { ...o, facts: [...(o.facts ?? []), { k: "", v: "" }] })} />}
                <div className="mt-auto flex items-center justify-end pt-1">
                  {picked ? <button type="button" disabled={readOnly} onClick={() => set({ ...data, picked: undefined })} className="inline-flex items-center gap-1.5 text-[11px]" style={{ color: ink.soft }}>
                    <i className="h-1.5 w-1.5 rounded-full" style={{ background: ink.lamp, boxShadow: "0 0 8px rgba(240,198,116,0.9)" }} />{t("blueprint.concepts.picked")}</button>
                    : !readOnly && (
                      <button type="button" onClick={() => onPick(o)} data-direction-pick=""
                        className="studio-button-lit rounded-md border px-2.5 py-1 text-[11.5px] font-medium">
                        {t("blueprint.concepts.pick")}
                      </button>
                    )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      {list.length < 4 && <Add readOnly={readOnly} label={t("blueprint.concepts.add.direction")} className="self-start" onClick={() => set({ ...data, directions: [...list, { id: `d${Date.now().toString(36)}`, name: "", line: "", facts: [], palette: PALETTES[list.length % PALETTES.length]! }] })} />}
    </div>
  );
}

/* ── Loop ───────────────────────────────────────────────────────────────── */

const VALUE_COLORS = ["oklch(0.8 0.09 235)", "oklch(0.8 0.1 160)", "oklch(0.78 0.1 300)", "oklch(0.8 0.1 60)"];

export function Loop({ data, set, readOnly, width }: BoardProps) {
  const { t } = useTranslation("editor");
  const steps = data.steps ?? [];
  const values = data.values ?? [];
  const W = width, H = 270;
  const n = Math.max(steps.length, 1);
  const rx = W * 0.34, ry = H * 0.33;
  const at = (ang: number, k = 1) => ({ x: W / 2 + Math.cos(ang) * rx * k, y: H / 2 + Math.sin(ang) * ry * k });
  const angleOf = (i: number) => -Math.PI / 2 + (i / n) * Math.PI * 2;
  const gap = Math.min(0.55, (Math.PI / n) * 0.62);
  const arcs = steps.length > 1 ? steps.map((_, i) => {
    const a = angleOf(i) + gap, b = angleOf(i + 1) - gap;
    const p0 = at(a), p1 = at(b), c = at((a + b) / 2, 1.18);
    return `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} Q ${c.x.toFixed(1)} ${c.y.toFixed(1)} ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }) : [];
  const setLevel = (i: number, e: React.MouseEvent<HTMLDivElement>) => {
    if (readOnly) return;
    const r = e.currentTarget.getBoundingClientRect();
    const level = Math.max(0, Math.min(100, Math.round(((e.clientX - r.left) / r.width) * 100)));
    set({ ...data, values: replace(values, i, { ...values[i]!, level }) });
  };
  return (
    <div className="flex flex-col gap-2.5">
      <div className="relative" style={{ height: H }}>
        <svg className="absolute inset-0" width={W} height={H} aria-hidden>
          <defs>
            <marker id="concept-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M0,0 L10,5 L0,10 z" fill={ink.faint} />
            </marker>
          </defs>
          {arcs.map((d, i) => <path key={i} d={d} fill="none" stroke={ink.faint} strokeWidth={1.3} markerEnd="url(#concept-arrow)" />)}
        </svg>
        {steps.map((s, i) => {
          const p = at(angleOf(i));
          return (
            // Under the lower half of the ring the arrows run beneath the step,
            // so its note sits above the name, inside the ring.
            <div key={i} className={cn("group/item absolute flex w-[132px] -translate-x-1/2 -translate-y-1/2 items-center gap-0.5 text-center", p.y > H / 2 + 8 ? "flex-col-reverse" : "flex-col")} style={{ left: p.x, top: p.y }}>
              <span className="studio-control relative rounded-full border px-3 py-1 text-[12px] font-medium leading-tight"
                style={i === 0 ? { boxShadow: LAMP_GLOW } : undefined}>
                <Editable value={s.label} max={24} readOnly={readOnly} placeholder={t("blueprint.concepts.ph.step")} onCommit={(v) => set({ ...data, steps: replace(steps, i, { ...s, label: v }) })} />
                <Remove readOnly={readOnly} label={t("blueprint.concepts.removeItem")} className="absolute -right-2 -top-2" onClick={() => set({ ...data, steps: without(steps, i) })} />
              </span>
              <Editable value={s.note ?? ""} max={40} readOnly={readOnly} placeholder={readOnly ? "" : t("blueprint.concepts.ph.note")} onCommit={(v) => set({ ...data, steps: replace(steps, i, { ...s, note: v }) })}
                className={cn("line-clamp-2 text-[10.5px] leading-snug", !s.note && "opacity-0 group-hover/item:opacity-100")} style={{ color: ink.muted }} />
            </div>
          );
        })}
        {steps.length < 6 && <Add readOnly={readOnly} label={t("blueprint.concepts.add.step")} className="absolute bottom-0 right-0"
          onClick={() => set({ ...data, steps: [...steps, { label: "", note: "" }] })} />}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px]">
        {values.map((v, i) => (
          <div key={i} className="group/item flex items-center gap-1.5">
            <Editable value={v.name} max={16} readOnly={readOnly} placeholder={t("blueprint.concepts.ph.value")} onCommit={(name) => set({ ...data, values: replace(values, i, { ...v, name }) })} />
            <div className={cn("h-1.5 w-[70px] overflow-hidden rounded-full", !readOnly && "cursor-pointer")} style={{ background: "rgba(255,255,255,0.08)" }} onClick={(e) => setLevel(i, e)} title={`${v.level ?? 50}`}>
              <i className="block h-full" style={{ width: `${v.level ?? 50}%`, background: VALUE_COLORS[i % 4] }} />
            </div>
            <Remove readOnly={readOnly} label={t("blueprint.concepts.removeItem")} onClick={() => set({ ...data, values: without(values, i) })} />
          </div>
        ))}
        {values.length < 4 && <Add readOnly={readOnly} label={t("blueprint.concepts.add.value")} onClick={() => set({ ...data, values: [...values, { name: "", level: 50 }] })} />}
      </div>
    </div>
  );
}

/* ── Cast ───────────────────────────────────────────────────────────────── */

export function Cast({ data, set, readOnly, upload, width }: BoardProps) {
  const { t } = useTranslation("editor");
  const entries = useEditorStore((s) => s.worldDraft.entries);
  const people = data.people ?? [];
  const links = data.links ?? [];
  /** The first person picked when drawing a line between two. */
  const [linking, setLinking] = useState<number | null>(null);
  const W = width, H = 340;
  const named = people.map((p, i) => ({ ...p, key: p.name || `#${i}` }));
  const degree = (name: string) => links.filter((l) => l.a === name || l.b === name).length;
  const ranked = [...named].sort((a, b) => degree(b.name) - degree(a.name));
  const hub = named.length > 2 && ranked[0] && ranked[0].name && degree(ranked[0].name) >= 2 ? ranked[0].key : undefined;
  const ring = named.filter((p) => p.key !== hub);
  const where = new Map<string, { x: number; y: number }>();
  if (hub) where.set(hub, { x: W / 2, y: H / 2 });
  ring.forEach((p, i) => {
    const ang = -Math.PI / 2 + (i / ring.length) * Math.PI * 2 + (hub && ring.length % 2 === 0 ? Math.PI / ring.length : 0);
    where.set(p.key, ring.length === 1 && !hub ? { x: W / 2, y: H / 2 } : { x: W / 2 + Math.cos(ang) * W * 0.36, y: H / 2 + Math.sin(ang) * (H / 2 - 70) });
  });
  const rename = (i: number, name: string) => {
    const old = people[i]!.name;
    set({ ...data, people: replace(people, i, { ...people[i]!, name }),
      links: links.map((l) => ({ ...l, a: l.a === old && old ? name : l.a, b: l.b === old && old ? name : l.b })) });
  };
  const tapPerson = (i: number) => {
    if (readOnly || !people[i]!.name) return;
    if (linking === null) { setLinking(i); return; }
    if (linking === i) { setLinking(null); return; }
    const a = people[linking]!.name, b = people[i]!.name;
    if (!links.some((l) => (l.a === a && l.b === b) || (l.a === b && l.b === a))) set({ ...data, links: [...links, { a, b, label: "" }].slice(0, 10) });
    setLinking(null);
  };
  return (
    <div className="relative" style={{ height: H }} onClick={() => setLinking(null)}>
      <svg className="absolute inset-0" width={W} height={H} aria-hidden>
        {links.map((l, i) => {
          const a = where.get(l.a), b = where.get(l.b);
          if (!a || !b) return null;
          return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={l.tone === "warm" ? "rgba(240,198,116,0.55)" : "rgba(235,231,222,0.22)"} strokeWidth={1.2}
            strokeDasharray={l.tone === "unknown" ? "2 4" : l.tone === "warm" ? "5 4" : undefined} />;
        })}
      </svg>
      {links.map((l, i) => {
        const a = where.get(l.a), b = where.get(l.b);
        if (!a || !b) return null;
        return (
          <div key={`l${i}`} className="group/item absolute flex -translate-x-1/2 -translate-y-1/2 items-center gap-0.5" style={{ left: (a.x + b.x) / 2, top: (a.y + b.y) / 2 }}>
            <Editable value={l.label ?? ""} max={16} readOnly={readOnly} placeholder={readOnly ? "" : t("blueprint.concepts.ph.link")} onCommit={(label) => set({ ...data, links: replace(links, i, { ...l, label }) })}
              className="rounded px-1 text-[10.5px]" style={{ background: ink.board, color: ink.muted }} />
            <Remove readOnly={readOnly} label={t("blueprint.concepts.removeItem")} onClick={() => set({ ...data, links: without(links, i) })} />
          </div>
        );
      })}
      {named.map((p, i) => {
        const at = where.get(p.key)!;
        const portrait = p.image ?? (p.entryId ? entries.find((e) => e.id === p.entryId || `entry:${e.id}` === p.entryId)?.portrait : undefined);
        const isHub = p.key === hub;
        // Above the middle, the words go over the face: the lines run down
        // from it to the others and never through a name.
        const above = !isHub && at.y < H / 2 - 20;
        return (
          <div key={i} title={isHub ? p.line : undefined} className={cn("group/item absolute flex w-[104px] -translate-x-1/2 items-center gap-0.5 text-center", above ? "-translate-y-full flex-col-reverse" : "flex-col")} style={{ left: at.x, top: above ? at.y + 22 : at.y - 22 }}>
            <div className="relative">
              <PictureSpot dropOnly src={portrait} onPick={(src) => set({ ...data, people: replace(people, i, { ...people[i]!, image: src }) })} readOnly={readOnly} upload={upload}
                className="grid h-11 w-11 place-items-center rounded-full border text-[15px] studio-control"
                style={{ color: ink.muted, ...(p.player || linking === i ? { boxShadow: LAMP_GLOW } : isHub ? { borderColor: "rgba(235,231,222,0.3)" } : {}) }}>
                {!portrait && <button type="button" className="absolute inset-0" onClick={(e) => { e.stopPropagation(); tapPerson(i); }} aria-label={p.name}>{(p.name || "?").replace(/[「」]/g, "").slice(0, 1)}</button>}
              </PictureSpot>
              {portrait && !readOnly && <button type="button" className="absolute inset-0 rounded-full" onClick={(e) => { e.stopPropagation(); tapPerson(i); }} aria-label={p.name} />}
              <Remove readOnly={readOnly} label={t("blueprint.concepts.removeItem")} className="absolute -right-1 -top-1"
                onClick={() => set({ ...data, people: without(people, i), links: links.filter((l) => l.a !== p.name && l.b !== p.name) })} />
            </div>
            <Editable value={p.name} max={24} readOnly={readOnly} placeholder={t("blueprint.concepts.ph.person")} onCommit={(v) => rename(i, v)}
              className="text-[12px] font-medium leading-tight" style={{ textShadow: `0 0 6px ${ink.board}` }} />
            {!isHub && <Editable value={p.line ?? ""} max={40} readOnly={readOnly} placeholder={readOnly ? "" : t("blueprint.concepts.ph.personLine")} onCommit={(v) => set({ ...data, people: replace(people, i, { ...people[i]!, line: v }) })}
              className={cn("line-clamp-2 text-[10.5px] leading-snug", !p.line && "opacity-0 group-hover/item:opacity-100")} style={{ color: ink.muted, textShadow: `0 0 6px ${ink.board}` }} />}
          </div>
        );
      })}
      {people.length < 6 && <Add readOnly={readOnly} label={t("blueprint.concepts.add.person")} className="absolute bottom-0 right-0" onClick={() => set({ ...data, people: [...people, { name: "", line: "" }] })} />}
      {linking !== null && <div className="pointer-events-none absolute bottom-0 left-0 text-[11px]" style={{ color: ink.soft }}>{t("blueprint.concepts.linkTo", { name: people[linking]?.name ?? "" })}</div>}
    </div>
  );
}

/* ── Screen ─────────────────────────────────────────────────────────────── */

const REGION_KINDS: ScreenRegionKind[] = ["bar", "chat", "panel", "buttons", "image", "list", "map", "input"];
const AREAS: ConceptScreenRegion["area"][] = ["top", "main", "side", "bottom"];

function Region({ r, selected, onSelect }: { r: ConceptScreenRegion; selected: boolean; onSelect?: () => void }) {
  const line = "1px dashed rgba(235,231,222,0.18)";
  const label = <span className="text-[9.5px] leading-none" style={{ color: ink.muted }}>{r.label}</span>;
  const items = (r.items ?? []).filter(Boolean);
  let body: ReactNode;
  switch (r.kind) {
    case "bar":
      body = <div className="flex items-center justify-between gap-1 pb-1 text-[9.5px]" style={{ borderBottom: line, color: ink.muted }}>{items.length ? items.map((x, i) => <span key={i}>{x}</span>) : label}</div>; break;
    case "chat":
      body = <div className="flex flex-col gap-1">{label}<div className="h-7 rounded-md" style={{ border: line }} /><div className="ml-6 h-4 rounded-md" style={{ border: line }} /><div className="h-6 rounded-md" style={{ border: line }} /></div>; break;
    case "buttons":
      body = <div className="flex flex-wrap justify-center gap-1">{(items.length ? items : [r.label]).map((x, i) => (
        <span key={i} className="grid min-h-6 min-w-6 place-items-center rounded-full px-1.5 text-[9.5px]" style={{ border: "1.2px solid rgba(235,231,222,0.4)", color: ink.soft }}>{x}</span>))}</div>; break;
    case "image":
      body = <div className="relative grid h-14 place-items-center rounded-md" style={{ border: line, background: "linear-gradient(to top right, transparent 49.5%, rgba(235,231,222,0.18) 50%, transparent 50.5%), linear-gradient(to bottom right, transparent 49.5%, rgba(235,231,222,0.18) 50%, transparent 50.5%)" }}>{label}</div>; break;
    case "list":
      body = <div className="flex flex-col gap-1">{label}{(items.length ? items : ["", "", ""]).map((x, i) => (
        <div key={i} className="flex items-center gap-1 text-[9.5px]" style={{ color: ink.muted }}><i className="h-1.5 w-1.5 rounded-full" style={{ background: "rgba(235,231,222,0.18)" }} />{x || <span className="h-1 w-16 rounded" style={{ background: "rgba(235,231,222,0.1)" }} />}</div>))}</div>; break;
    case "map":
      body = <div className="grid h-16 place-items-center rounded-md" style={{ border: line, backgroundImage: "radial-gradient(rgba(235,231,222,0.18) 1px, transparent 1px)", backgroundSize: "8px 8px" }}>{label}</div>; break;
    case "input":
      body = <div className="flex h-6 items-center rounded-full px-2" style={{ border: line }}>{label}</div>; break;
    default:
      body = <div className="flex min-h-10 flex-col gap-0.5 rounded-md p-1.5" style={{ border: line }}>{label}{items.length ? <div className="flex flex-wrap gap-1 text-[9.5px]" style={{ color: ink.muted }}>{items.map((x, i) => <span key={i}>{x}</span>)}</div> : null}</div>;
  }
  return onSelect ? (
    <button type="button" onClick={(e) => { e.stopPropagation(); onSelect(); }} className={cn("block w-full rounded-md text-left outline-none hover:bg-white/[0.05]", selected && "shadow-[0_0_0_1px_rgba(240,198,116,0.6),0_0_12px_rgba(240,198,116,0.2)]")}>{body}</button>
  ) : <div>{body}</div>;
}

export function Screen({ data, set, readOnly }: BoardProps) {
  const { t } = useTranslation("editor");
  const regions = data.regions ?? [];
  const notes = data.notes ?? [];
  const [sel, setSel] = useState<number | null>(null);
  const desktop = data.device === "desktop";
  const indexed = regions.map((r, i) => ({ r, i }));
  const by = (area: ConceptScreenRegion["area"]) => indexed.filter((x) => x.r.area === area);
  const side = by("side");
  const pick = readOnly ? undefined : (i: number) => () => setSel((s) => (s === i ? null : i));
  const region = sel !== null ? regions[sel] : undefined;
  const put = (r: ConceptScreenRegion) => set({ ...data, regions: replace(regions, sel!, r) });
  const select = "studio-control rounded border px-1 py-0.5 text-[11px]";
  return (
    <div className="grid items-start gap-3.5" style={{ gridTemplateColumns: desktop ? "250px minmax(0,1fr)" : "170px minmax(0,1fr)" }} onClick={() => setSel(null)}>
      <div className="flex flex-col gap-1.5">
        <div className={cn("flex flex-col gap-1.5 border-[1.5px] px-2 py-2.5", desktop ? "h-[190px] rounded-lg" : "h-[300px] rounded-[18px]")} style={{ borderColor: ink.muted }}>
          {by("top").map(({ r, i }) => <Region key={i} r={r} selected={sel === i} onSelect={pick?.(i)} />)}
          <div className="flex min-h-0 flex-1 gap-1.5">
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">{by("main").map(({ r, i }) => <Region key={i} r={r} selected={sel === i} onSelect={pick?.(i)} />)}</div>
            {side.length > 0 && <div className="flex w-[34%] flex-col gap-1.5">{side.map(({ r, i }) => <Region key={i} r={r} selected={sel === i} onSelect={pick?.(i)} />)}</div>}
          </div>
          {by("bottom").map(({ r, i }) => <Region key={i} r={r} selected={sel === i} onSelect={pick?.(i)} />)}
        </div>
        {!readOnly && (
          <div className="flex items-center gap-1.5">
            {regions.length < 8 && <Add readOnly={readOnly} label={t("blueprint.concepts.add.region")} onClick={() => { set({ ...data, regions: [...regions, { area: "main", kind: "panel", label: "", items: [] }] }); setSel(regions.length); }} />}
            <button type="button" onClick={(e) => { e.stopPropagation(); set({ ...data, device: desktop ? "phone" : "desktop" }); }}
              className="rounded-md px-1.5 py-0.5 text-[11px] opacity-0 transition-opacity hover:opacity-100 group-hover/board:opacity-70" style={{ color: ink.muted }}>
              {desktop ? t("blueprint.concepts.phone") : t("blueprint.concepts.desktop")}
            </button>
          </div>
        )}
      </div>
      {region ? (
        <div className="studio-glass-flush flex flex-col gap-2 rounded-lg border p-2.5 text-[12px]" onClick={(e) => e.stopPropagation()} data-region-editor="">
          <Editable value={region.label} max={24} readOnly={readOnly} placeholder={t("blueprint.concepts.ph.region")} onCommit={(label) => put({ ...region, label })} className="text-[13px] font-medium" />
          <div className="flex flex-wrap gap-1.5">
            <select value={region.kind} onChange={(e) => put({ ...region, kind: e.target.value as ScreenRegionKind })} className={select} style={{ borderColor: ink.line }}>
              {REGION_KINDS.map((k) => <option key={k} value={k}>{t(`blueprint.concepts.region.${k}` as never)}</option>)}
            </select>
            <select value={region.area} onChange={(e) => put({ ...region, area: e.target.value as ConceptScreenRegion["area"] })} className={select} style={{ borderColor: ink.line }}>
              {AREAS.map((a) => <option key={a} value={a}>{t(`blueprint.concepts.area.${a}` as never)}</option>)}
            </select>
          </div>
          <Editable value={(region.items ?? []).filter(Boolean).join("、")} max={90} readOnly={readOnly} placeholder={t("blueprint.concepts.ph.items")}
            onCommit={(v) => put({ ...region, items: v.split(/[、,，\n]/).map((x) => x.trim()).filter(Boolean).slice(0, 6) })} style={{ color: ink.muted }} />
          <button type="button" onClick={() => { set({ ...data, regions: without(regions, sel!) }); setSel(null); }} className="self-start text-[11px] text-red-300/80 hover:text-red-300">
            {t("blueprint.concepts.removeItem")}
          </button>
        </div>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0 text-[12.5px]">
          {notes.map((note, i) => (
            <li key={i} className="group/item flex items-start gap-2">
              <span style={{ color: ink.faint }}>·</span>
              <Editable value={note} max={40} multiline readOnly={readOnly} placeholder={t("blueprint.concepts.ph.note")} onCommit={(v) => set({ ...data, notes: replace(notes, i, v) })} className="flex-1" />
              <Remove readOnly={readOnly} label={t("blueprint.concepts.removeItem")} onClick={() => set({ ...data, notes: without(notes, i) })} />
            </li>
          ))}
          {notes.length < 4 && <li><Add readOnly={readOnly} label={t("blueprint.concepts.add.note")} onClick={() => set({ ...data, notes: [...notes, ""] })} /></li>}
        </ul>
      )}
    </div>
  );
}

/* ── Mood ───────────────────────────────────────────────────────────────── */

const FEEL: Record<string, string> = {
  serif: '"Noto Serif SC", "Songti SC", "STSong", Georgia, serif',
  sans: '"Noto Sans SC", "PingFang SC", system-ui, sans-serif',
  display: '"Space Grotesk", "Noto Sans SC", system-ui, sans-serif',
  hand: '"Ma Shan Zheng", "KaiTi", "STKaiti", cursive',
};

export function Mood({ data, set, readOnly, upload }: BoardProps) {
  const { t } = useTranslation("editor");
  const colors = data.colors ?? [];
  const words = data.words ?? [];
  const images = data.images ?? [];
  const feel = data.typeFeel ?? "sans";
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex gap-1.5">
        <div className="grid flex-1 gap-1.5" style={{ gridTemplateColumns: `repeat(${Math.max(1, colors.length)}, minmax(0,1fr))` }}>
          {colors.map((c, i) => (
            <div key={i} className="group/item relative">
              <Swatch value={c.hex} readOnly={readOnly} onChange={(hex) => set({ ...data, colors: replace(colors, i, { ...c, hex }) })} className="h-[54px] rounded-md" />
              <span className="absolute bottom-1 left-1.5 right-1.5 text-[10px] text-white/85 [text-shadow:0_1px_2px_rgba(0,0,0,.6)]">
                <Editable value={c.name ?? ""} max={8} readOnly={readOnly} placeholder={readOnly ? c.hex : t("blueprint.concepts.ph.colorName")} onCommit={(name) => set({ ...data, colors: replace(colors, i, { ...c, name }) })} />
              </span>
              <Remove readOnly={readOnly} label={t("blueprint.concepts.removeItem")} className="absolute right-1 top-1" onClick={() => set({ ...data, colors: without(colors, i) })} />
            </div>
          ))}
        </div>
        {colors.length < 6 && !readOnly && (
          <button type="button" onClick={() => set({ ...data, colors: [...colors, { hex: "#8a7a62", name: "" }] })} aria-label={t("blueprint.concepts.add.color")} title={t("blueprint.concepts.add.color")}
            className="grid h-[54px] w-8 place-items-center rounded-md border border-dashed opacity-0 transition-opacity hover:opacity-100 group-hover/board:opacity-70" style={{ borderColor: ink.line, color: ink.muted }}>
            <Plus className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      <div className="group/item flex items-baseline gap-2">
        <Editable value={data.typeSample ?? ""} max={24} readOnly={readOnly} placeholder={t("blueprint.concepts.ph.typeSample")} onCommit={(typeSample) => set({ ...data, typeSample })}
          className="min-w-0 flex-1 text-[22px] tracking-[0.04em]" style={{ fontFamily: FEEL[feel] }} />
        {!readOnly && (
          <div className="flex shrink-0 gap-0.5 opacity-0 transition-opacity group-hover/item:opacity-100">
            {(["serif", "sans", "display", "hand"] as const).map((f) => (
              <button key={f} type="button" onClick={() => set({ ...data, typeFeel: f })} title={t(`blueprint.concepts.feel.${f}` as never)}
                className="grid h-6 w-6 place-items-center rounded text-[12px]" style={{ fontFamily: FEEL[f], background: f === feel ? "rgba(255,255,255,0.1)" : "transparent", color: f === feel ? ink.fg : ink.muted }}>
                {t("blueprint.concepts.feelSample")}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {words.map((w, i) => (
          <span key={i} className="group/item relative rounded-full border px-2.5 text-[12px] leading-[22px]" style={{ borderColor: ink.line }}>
            <Editable value={w} max={10} readOnly={readOnly} placeholder={t("blueprint.concepts.ph.word")} onCommit={(v) => set({ ...data, words: replace(words, i, v) })} />
            <Remove readOnly={readOnly} label={t("blueprint.concepts.removeItem")} className="absolute -right-1.5 -top-1.5" onClick={() => set({ ...data, words: without(words, i) })} />
          </span>
        ))}
        {words.length < 6 && <Add readOnly={readOnly} label={t("blueprint.concepts.add.word")} onClick={() => set({ ...data, words: [...words, ""] })} />}
      </div>
      <div className="flex gap-1.5">
        {images.map((p, i) => (
          <PictureSpot key={`${p.src}-${i}`} src={p.src} readOnly={readOnly} upload={upload} className="h-[72px] w-14 rounded"
            onPick={(src) => set({ ...data, images: src ? replace(images, i, { src }) : without(images, i) })} />
        ))}
        {images.length < 4 && !readOnly && (
          <PictureSpot readOnly={readOnly} upload={upload} onPick={(src) => src && set({ ...data, images: [...images, { src }] })}
            className="h-[72px] w-14 rounded border border-dashed opacity-0 transition-opacity hover:opacity-100 group-hover/board:opacity-70" style={{ borderColor: ink.line }} />
        )}
      </div>
    </div>
  );
}

/* ── Pictures ───────────────────────────────────────────────────────────── */

export function Pictures({ data, set, readOnly, upload, onOpen }: BoardProps & { onOpen: (index: number) => void }) {
  const { t } = useTranslation("editor");
  const images = data.images ?? [];
  return (
    <div className="grid gap-2.5" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))" }}>
      {images.map((p, i) => (
        <div key={`${p.src}-${i}`} className="group/item flex flex-col gap-1">
          <button type="button" onClick={() => onOpen(i)} data-concept-picture={i} className="block aspect-[3/4] overflow-hidden rounded-md border transition-transform hover:-translate-y-0.5" style={{ borderColor: ink.line }}>
            <img src={pic(p.src)} alt={p.label ?? ""} loading="lazy" draggable={false} className="h-full w-full object-cover" />
          </button>
          <Editable value={p.label ?? ""} max={120} readOnly={readOnly} placeholder={readOnly ? "" : t("blueprint.concepts.ph.caption")} onCommit={(label) => set({ ...data, images: replace(images, i, { ...p, label }) })}
            className="truncate text-[11.5px]" style={{ color: ink.muted }} />
        </div>
      ))}
      {!readOnly && images.length < 24 && (
        <PictureSpot readOnly={readOnly} upload={upload} onPick={(src) => src && set({ ...data, images: [...images, { src }] })}
          className="aspect-[3/4] rounded-md border border-dashed opacity-60 transition-opacity hover:opacity-100" style={{ borderColor: ink.line }}>
          <div className="pointer-events-none absolute inset-0 grid place-items-center" style={{ color: ink.muted }}><ImagePlus className="h-5 w-5" /></div>
        </PictureSpot>
      )}
    </div>
  );
}

/** A new board the creator starts by hand: a shape to write into, not content. */
export function blankBoard(kind: "sparks" | "loop" | "cast" | "screen" | "mood"): ConceptBoardData {
  switch (kind) {
    case "sparks": return { seed: "", sparks: [0, 1, 2].map((i) => ({ id: `s${i + 1}`, text: "", mine: true })) };
    case "loop": return { steps: [{ label: "", note: "" }, { label: "", note: "" }, { label: "", note: "" }], values: [] };
    case "cast": return { people: [{ name: "", line: "", player: true }, { name: "", line: "" }], links: [] };
    case "screen": return { device: "phone", regions: [{ area: "top", kind: "bar", label: "", items: [] }, { area: "main", kind: "chat", label: "", items: [] }, { area: "bottom", kind: "input", label: "", items: [] }], notes: [] };
    case "mood": return { colors: PALETTES[0]!.map((hex) => ({ hex, name: "" })), words: [], images: [], typeSample: "" };
  }
}
