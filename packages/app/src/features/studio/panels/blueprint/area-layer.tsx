import { useEffect, useRef, useState } from "react";
import { useReactFlow } from "@xyflow/react";
import { useTranslation } from "react-i18next";
import { Sparkles, X } from "lucide-react";
import type { GraphLayout } from "@yumina/engine";
import { cn } from "@/lib/utils";
import { confirmAction } from "@/components/ui/global-confirm-dialog";
import { STUDIO_ASK_EVENT, type StudioAskDetail } from "../../lib/block-ask";

type Note = NonNullable<GraphLayout["notes"]>[number];

export const AREA_SIZE = { w: 560, h: 380 };
const MIN_W = 220;
const MIN_H = 160;
/** Under the notes and the pictures it gathers, over the board. */
const Z_AREA = 2980;

export const isAreaNote = (n: { kind?: string }) => n.kind === "area";

/** The loose things an area carries when it moves: notes and pictures stuck to nothing whose corner is inside it. */
function inside(area: Note, n: Note): boolean {
  if (n.id === area.id || isAreaNote(n) || n.kind === "comment" || n.targets?.length || n.on) return false;
  return n.x >= area.x && n.x <= area.x + area.w && n.y >= area.y && n.y <= area.y + area.h;
}

/**
 * Areas on the board: a dashed outline with a name, drawn around a part of
 * the board the way a whiteboard's section is (a mood wall, one chapter's
 * loose ideas). It is an outline only: the board under it still pans and
 * takes clicks. Its name is the handle. Moving it carries the loose notes
 * and pictures inside; the corner sizes it.
 */
export function AreaLayer({ areas, latest, write, readOnly, editingId, onEdited }: {
  areas: Note[];
  /** Every note on the board as it is now (areas included). */
  latest: () => Note[];
  write: (next: Note[]) => void;
  readOnly: boolean;
  editingId: string | null;
  onEdited: () => void;
}) {
  const { t } = useTranslation("editor");
  const rf = useReactFlow();
  const [drag, setDrag] = useState<{ id: string; mode: "move" | "size"; dx: number; dy: number } | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  useEffect(() => { if (editingId && areas.some((a) => a.id === editingId)) setNaming(editingId); }, [editingId, areas]);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (naming) { input.current?.focus(); input.current?.select(); } }, [naming]);

  const start = (event: React.PointerEvent<HTMLElement>, area: Note, mode: "move" | "size") => {
    if (readOnly || event.button !== 0 || (event.target as Element).closest("button,input")) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    const zoom = rf.getZoom() || 1;
    const from = { x: event.clientX, y: event.clientY };
    const delta = (ev: PointerEvent) => ({ dx: (ev.clientX - from.x) / zoom, dy: (ev.clientY - from.y) / zoom });
    handle.setPointerCapture(event.pointerId);
    const move = (ev: PointerEvent) => setDrag({ id: area.id, mode, ...delta(ev) });
    const up = (ev: PointerEvent) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      setDrag(null);
      const { dx, dy } = delta(ev);
      if (Math.abs(dx) + Math.abs(dy) < 3) return;
      const all = latest();
      const now = all.find((n) => n.id === area.id) ?? area;
      if (mode === "size") {
        write(all.map((n) => (n.id === area.id ? { ...n, w: Math.max(MIN_W, Math.round(now.w + dx)), h: Math.max(MIN_H, Math.round(now.h + dy)) } : n)));
        return;
      }
      const carried = new Set(all.filter((n) => inside(now, n)).map((n) => n.id));
      write(all.map((n) => (n.id === area.id || carried.has(n.id) ? { ...n, x: Math.round(n.x + dx), y: Math.round(n.y + dy) } : n)));
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };
  const rename = (id: string, text: string) => {
    setNaming(null);
    onEdited();
    const all = latest();
    if (all.find((n) => n.id === id)?.text !== text) write(all.map((n) => (n.id === id ? { ...n, text } : n)));
  };

  return (
    <>
      {areas.map((a) => {
        const d = drag?.id === a.id ? drag : null;
        const x = a.x + (d?.mode === "move" ? d.dx : 0);
        const y = a.y + (d?.mode === "move" ? d.dy : 0);
        const w = Math.max(MIN_W, a.w + (d?.mode === "size" ? d.dx : 0));
        const h = Math.max(MIN_H, a.h + (d?.mode === "size" ? d.dy : 0));
        return (
          <div key={a.id} data-board-area={a.id} className="group/area pointer-events-none absolute" style={{ left: x, top: y, width: w, height: h, zIndex: Z_AREA }}>
            <div className={cn("absolute inset-0 rounded-[28px] border-[1.5px] border-dashed transition-colors", d ? "border-white/60 bg-white/[0.05]" : "border-white/40 bg-[rgba(14,13,20,0.18)] group-hover/area:border-white/60")} />
            <div
              onPointerDown={(e) => start(e, a, "move")}
              onDoubleClick={() => { if (!readOnly) setNaming(a.id); }}
              className={cn("nodrag nopan pointer-events-auto absolute -top-8 left-3 flex h-7 max-w-[80%] items-center gap-1 rounded-lg bg-[rgba(14,13,20,0.55)] px-2 backdrop-blur-sm", !readOnly && "cursor-grab active:cursor-grabbing")}
            >
              {naming === a.id ? (
                <input
                  ref={input}
                  defaultValue={a.text}
                  maxLength={60}
                  placeholder={t("blueprint.areaPlaceholder")}
                  onBlur={(e) => rename(a.id, e.target.value.trim())}
                  onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter" || e.key === "Escape") (e.target as HTMLInputElement).blur(); }}
                  className="nokey w-48 rounded-md bg-white/[0.08] px-2 py-0.5 text-[15px] italic text-foreground outline-none placeholder:text-foreground/35"
                />
              ) : (
                <span className={cn("truncate text-[15px] italic", a.text ? "text-foreground/90" : "text-foreground/50")}>{a.text || t("blueprint.areaPlaceholder")}</span>
              )}
              {/* The area is a brief: this puts "build what is in <name>" in the assistant's box (not sent). */}
              {!readOnly && naming !== a.id && a.text.trim() && (
                <button type="button" title={t("blueprint.areaAsk", { name: a.text })} aria-label={t("blueprint.areaAsk", { name: a.text })} data-area-ask=""
                  onClick={() => window.dispatchEvent(new CustomEvent<StudioAskDetail>(STUDIO_ASK_EVENT, { detail: { prompt: t("blueprint.areaAsk", { name: a.text }) } }))}
                  className="rounded p-0.5 text-foreground/60 opacity-0 transition-opacity hover:bg-white/10 hover:text-foreground focus-visible:opacity-100 group-hover/area:opacity-100 [@media(hover:none)]:opacity-100">
                  <Sparkles className="h-3.5 w-3.5" />
                </button>
              )}
              {!readOnly && naming !== a.id && (
                <button type="button" title={t("blueprint.insp.delete")} aria-label={t("blueprint.insp.delete")} data-area-delete=""
                  onClick={async () => {
                    // Ctrl+Z brings an area back. On a touch screen the button is always showing and a stray tap
                    // is easy, so it is asked about there.
                    const touch = typeof window.matchMedia === "function" && window.matchMedia("(hover: none)").matches;
                    if (touch && !(await confirmAction(t("blueprint.areaDeleteBody"), { title: t("blueprint.areaDeleteTitle", { name: a.text || t("blueprint.areaPlaceholder") }), confirmLabel: t("blueprint.insp.delete"), tone: "destructive" }))) return;
                    write(latest().filter((n) => n.id !== a.id));
                  }}
                  className="rounded p-0.5 text-foreground/60 opacity-0 transition-opacity hover:bg-white/10 hover:text-foreground focus-visible:opacity-100 group-hover/area:opacity-100 [@media(hover:none)]:opacity-100">
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {!readOnly && (
              <div onPointerDown={(e) => start(e, a, "size")} className="nodrag nopan pointer-events-auto absolute -bottom-1 -right-1 h-5 w-5 cursor-nwse-resize" />
            )}
          </div>
        );
      })}
    </>
  );
}
