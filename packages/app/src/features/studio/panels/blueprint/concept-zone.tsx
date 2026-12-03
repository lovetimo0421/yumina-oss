import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useReactFlow } from "@xyflow/react";
import { ChevronDown, ChevronRight, Compass, Hammer, Images, Lightbulb, MoreHorizontal, Palette, Plus, RefreshCw, Smartphone, Sparkles, Users, type LucideIcon } from "lucide-react";
import { editableConceptData, isConceptKind, type ConceptBoard, type ConceptBoardData, type ConceptKind, type GraphLayout } from "@yumina/engine";
import { useEditorStore } from "@/stores/editor";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { CONCEPT_FOCUS_EVENT, STUDIO_ASK_EVENT, type ConceptFocusDetail, type StudioAskDetail } from "../../lib/block-ask";
import { BLOCK_HEAD_H } from "./board";
import { PictureViewer } from "./picture-note";
import { Cast, Directions, Editable, Loop, Mood, Pictures, Screen, Sparks, blankBoard, ink, type Upload } from "./concept-boards";

/**
 * The 构思区: where a card is worked out before it is built (engine
 * graph/concepts.ts). It is one more frame on the desk, made of the same
 * glass as the card's own (styles/studio-material.css): a head with its tools,
 * and boards headed like blocks — a kind's colour on its icon only, gold only
 * as light. The assistant draws the boards (an idea from the create page
 * arrives that way) and the creator changes them in place
 * (concept-boards.tsx); 「顺着这些想」 under the thoughts the creator lit
 * puts them in the assistant's box, and 「照这个开始搭」 hands the boards to the build and folds
 * the frame into a tab beside the card.
 */

const ZONE_W = 940;
const PAD = 14;
const GAP = 12;
/** A half-width board's drawing area (frame padding and border, gap, the board's own padding). */
const HALF = (ZONE_W - 2 - PAD * 2 - GAP) / 2 - 2 - 24;
const Z_ZONE = 2990;
export const NEW_CONCEPT_KINDS = ["sparks", "loop", "cast", "screen", "mood"] as const;

type Rect = { x1: number; y1: number; x2: number; y2: number };
type Note = NonNullable<GraphLayout["notes"]>[number];
type Zone = NonNullable<GraphLayout["conceptZone"]>;

/** Each kind's icon and its hue (the KIND_INK family: one lightness, one chroma). */
const KIND_LOOK: Record<ConceptKind, { icon: LucideIcon; ink: string; chip: string }> = {
  sparks: { icon: Sparkles, ink: "text-[oklch(0.82_0.1_85)]", chip: "bg-[oklch(0.82_0.1_85/0.14)]" },
  directions: { icon: Compass, ink: "text-[oklch(0.8_0.09_235)]", chip: "bg-[oklch(0.8_0.09_235/0.14)]" },
  loop: { icon: RefreshCw, ink: "text-[oklch(0.8_0.1_160)]", chip: "bg-[oklch(0.8_0.1_160/0.14)]" },
  cast: { icon: Users, ink: "text-[oklch(0.78_0.1_300)]", chip: "bg-[oklch(0.78_0.1_300/0.14)]" },
  screen: { icon: Smartphone, ink: "text-[oklch(0.78_0.1_20)]", chip: "bg-[oklch(0.78_0.1_20/0.14)]" },
  mood: { icon: Palette, ink: "text-[oklch(0.8_0.1_350)]", chip: "bg-[oklch(0.8_0.1_350/0.14)]" },
  pictures: { icon: Images, ink: "text-[oklch(0.8_0.09_190)]", chip: "bg-[oklch(0.8_0.09_190/0.14)]" },
};

const send = (message: string, mode: "build" | "advise") =>
  window.dispatchEvent(new CustomEvent("yumina:studio-ai-send", { detail: { message, mode } }));

/** A header tool: words, not a bare icon (block-node's BlockHead tools). */
const toolClass = "nodrag flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-[10.5px] font-medium text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground";

export function ConceptZone({ concepts: stored, zone, readOnly, write, setZone, upload, layoutKey }: {
  concepts: ConceptBoard[];
  zone: Zone | undefined;
  readOnly: boolean;
  write: (next: ConceptBoard[]) => void;
  setZone: (next: Zone) => void;
  upload: Upload;
  /** Changes when the board lays itself out again. */
  layoutKey: unknown;
}) {
  const { t } = useTranslation("editor");
  const rf = useReactFlow();
  // Saved boards are drawn only when they are one of the kinds this editor draws.
  const concepts = (Array.isArray(stored) ? stored : []).filter((c) => c && typeof c.id === "string" && isConceptKind(c.kind));
  const [board, setBoard] = useState<Rect | null>(null);
  const [drag, setDrag] = useState<{ dx: number; dy: number } | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [viewing, setViewing] = useState<{ id: string; index: number } | null>(null);
  /** The board just deleted, for a moment, with where it stood. */
  const [removed, setRemoved] = useState<{ board: ConceptBoard; index: number } | null>(null);
  const conceptsRef = useRef(concepts);
  conceptsRef.current = concepts;
  /** Everything stored (what a write keeps), as of the last write. */
  const storedRef = useRef<ConceptBoard[]>([]);
  storedRef.current = Array.isArray(stored) ? stored : [];
  const folded = !!zone?.folded;

  // Where the card's blocks end: the frame stands to their right until moved.
  const measure = useCallback(() => {
    let r: Rect | null = null;
    for (const el of document.querySelectorAll(".react-flow__node")) {
      const b = el.getBoundingClientRect();
      if (!b.width && !b.height) continue;
      const a = rf.screenToFlowPosition({ x: b.left, y: b.top });
      const c = rf.screenToFlowPosition({ x: b.right, y: b.bottom });
      r = r ? { x1: Math.min(r.x1, a.x), y1: Math.min(r.y1, a.y), x2: Math.max(r.x2, c.x), y2: Math.max(r.y2, c.y) } : { x1: a.x, y1: a.y, x2: c.x, y2: c.y };
    }
    setBoard((prev) => (JSON.stringify(prev) === JSON.stringify(r) ? prev : r));
  }, [rf]);
  useLayoutEffect(() => {
    measure();
    const a = window.setTimeout(measure, 150);
    const b = window.setTimeout(measure, 450);
    return () => { window.clearTimeout(a); window.clearTimeout(b); };
  }, [measure, layoutKey, concepts.length]);

  const writeAll = (next: ConceptBoard[]) => { storedRef.current = next; write(next); };
  const update = (id: string, patch: (c: ConceptBoard) => ConceptBoard | null) => {
    writeAll(storedRef.current.flatMap((c) => {
      if (c.id !== id) return [c];
      const made = patch(c);
      return made ? [made] : [];
    }));
  };
  const remove = (id: string) => {
    const index = storedRef.current.findIndex((c) => c.id === id);
    const gone = storedRef.current[index];
    if (!gone) return;
    writeAll(storedRef.current.filter((c) => c.id !== id));
    setRemoved({ board: gone, index });
  };
  useEffect(() => {
    if (!removed) return;
    const timer = window.setTimeout(() => setRemoved(null), 8000);
    return () => window.clearTimeout(timer);
  }, [removed]);
  const addBoard = (kind: (typeof NEW_CONCEPT_KINDS)[number]) => {
    const id = `concept-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    writeAll([...storedRef.current, { id, kind, data: blankBoard(kind) as Record<string, unknown> }]);
    if (zone?.folded) setZone({ ...zone, folded: undefined });
  };

  /** Bring one board (or the frame) into view and light it up for a moment. */
  const focusBoard = useCallback((id: string | null) => {
    const el = id ? document.querySelector(`[data-concept-board="${CSS.escape(id)}"]`) : document.querySelector("[data-concept-zone]");
    if (!el) return;
    const b = el.getBoundingClientRect();
    const center = rf.screenToFlowPosition({ x: b.left + b.width / 2, y: b.top + Math.min(b.height / 2, 260) });
    void rf.setCenter(center.x, center.y, { zoom: Math.max(rf.getZoom(), 0.85), duration: 450 });
    if (id) { setFlash(id); window.setTimeout(() => setFlash((f) => (f === id ? null : f)), 1600); }
  }, [rf]);

  // A chip in the assistant's reply, or 「添加 → 构思」, brings a board into view.
  useEffect(() => {
    const onFocus = (event: Event) => {
      const detail = (event as CustomEvent<ConceptFocusDetail & { add?: (typeof NEW_CONCEPT_KINDS)[number] }>).detail ?? {};
      if (detail.add && !readOnly) { addBoard(detail.add); return; }
      const list = conceptsRef.current;
      const hit = [...list].reverse().find((c) => (!detail.kind || c.kind === detail.kind) && (!detail.title || c.title === detail.title))
        ?? [...list].reverse().find((c) => !detail.kind || c.kind === detail.kind);
      if (zone?.folded) setZone({ ...zone, folded: undefined });
      window.setTimeout(() => focusBoard(hit?.id ?? null), zone?.folded ? 120 : 0);
    };
    window.addEventListener(CONCEPT_FOCUS_EVENT, onFocus);
    return () => window.removeEventListener(CONCEPT_FOCUS_EVENT, onFocus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusBoard, zone, readOnly]);

  // A board the assistant just drew (or one added by hand) comes into view by
  // itself: the creator watches the idea appear instead of hunting for it.
  const seen = useRef<Set<string> | null>(null);
  const mountedAt = useRef(Date.now());
  const idsKey = concepts.map((c) => c.id).join(",");
  useEffect(() => {
    const ids = new Set(idsKey ? idsKey.split(",") : []);
    const before = seen.current;
    seen.current = ids;
    if (!before || Date.now() - mountedAt.current < 3000) return;
    const fresh = [...ids].filter((id) => !before.has(id));
    if (!fresh.length) return;
    if (zone?.folded) setZone({ ...zone, folded: undefined });
    const timer = window.setTimeout(() => focusBoard(fresh[fresh.length - 1]!), 350);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey, focusBoard]);

  // A card reopened while it is still being thought about (Ideas not put
  // away) opens on its boards: the frame stands right of the card, often
  // under the assistant, and the canvas's own fit does not count it. The
  // canvas frames the card first (and again when the assistant opens), so
  // the boards are brought in once it has held still; a touch lets it be.
  const openedOnBoards = useRef(false);
  const placed = !!board || zone?.x !== undefined;
  useEffect(() => {
    if (openedOnBoards.current || !concepts.length || folded || !placed || Date.now() - mountedAt.current > 3000) return;
    openedOnBoards.current = true;
    let last = "", stillSince = Date.now(), stopped = false;
    const stop = () => { stopped = true; };
    document.addEventListener("pointerdown", stop, true);
    document.addEventListener("wheel", stop, { capture: true, passive: true });
    const timer = window.setInterval(() => {
      const v = rf.getViewport();
      const key = `${Math.round(v.x)},${Math.round(v.y)},${v.zoom.toFixed(3)}`;
      if (key !== last) { last = key; stillSince = Date.now(); }
      const waited = Date.now() - mountedAt.current;
      if (stopped || waited > 9000 || (waited > 1500 && Date.now() - stillSince > 1000)) {
        window.clearInterval(timer);
        document.removeEventListener("pointerdown", stop, true);
        document.removeEventListener("wheel", stop, true);
        if (!stopped && waited <= 9000) focusBoard(null);
      }
    }, 200);
  }, [concepts.length, folded, placed, focusBoard, rf]);

  if (!concepts.length || (!board && zone?.x === undefined)) return null;
  const at = zone?.x !== undefined && zone.y !== undefined ? { x: zone.x, y: zone.y } : { x: Math.round(board!.x2 + 120), y: Math.round(board!.y1) };

  const startDrag = (event: React.PointerEvent<HTMLElement>) => {
    if (readOnly || event.button !== 0 || (event.target as Element).closest("button,[role=menu],input,textarea")) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    const zoom = rf.getZoom() || 1;
    const start = { x: event.clientX, y: event.clientY };
    const delta = (ev: PointerEvent) => ({ dx: (ev.clientX - start.x) / zoom, dy: (ev.clientY - start.y) / zoom });
    handle.setPointerCapture(event.pointerId);
    const move = (ev: PointerEvent) => setDrag(delta(ev));
    const up = (ev: PointerEvent) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      setDrag(null);
      const { dx, dy } = delta(ev);
      if (Math.abs(dx) + Math.abs(dy) > 3) setZone({ ...zone, x: Math.round(at.x + dx), y: Math.round(at.y + dy) });
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };

  const build = () => {
    send(t("blueprint.concepts.buildAsk"), "build");
    // The build happens in the card's blocks: the boards step aside and the card comes into view.
    setZone({ ...zone, folded: true });
    window.setTimeout(() => {
      const card = document.querySelector('.react-flow__node[data-id^="frame:card"], .react-flow__node[data-id^="block:card"]');
      if (!card) return;
      const b = card.getBoundingClientRect();
      const c = rf.screenToFlowPosition({ x: b.left + b.width / 2, y: b.top + Math.min(b.height / 2, 320) });
      void rf.setCenter(c.x, c.y, { zoom: rf.getZoom(), duration: 500 });
    }, 250);
  };

  const viewed = viewing ? concepts.find((c) => c.id === viewing.id) : undefined;
  const viewedImages = viewed ? (editableConceptData("pictures", viewed.data).images ?? []) : [];
  const head = (
    <div onPointerDown={startDrag} data-concept-head="" className={cn("flex items-center gap-2 px-3", !readOnly && "cursor-grab active:cursor-grabbing")} style={{ height: BLOCK_HEAD_H }}>
      <button type="button" onClick={() => setZone({ ...zone, folded: folded ? undefined : true })} aria-expanded={!folded}
        title={folded ? undefined : t("blueprint.concepts.putAway")}
        className="flex min-w-0 items-center gap-2 text-left">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[rgba(240,198,116,0.12)] text-[#f0c674]"><Lightbulb className="h-3.5 w-3.5" /></span>
        <span className="truncate text-[12px] font-bold leading-tight tracking-tight">{t("blueprint.concepts.zone")}</span>
        <span className="text-[10.5px] tabular-nums text-muted-foreground">{concepts.length}</span>
        {folded ? <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" /> : <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />}
      </button>
      <span className="flex-1" />
      {!folded && removed && (
        <button type="button" className={toolClass} onClick={() => { const next = [...storedRef.current]; next.splice(Math.min(removed.index, next.length), 0, removed.board); writeAll(next); setRemoved(null); }}>
          {t("blueprint.concepts.undoRemove")}
        </button>
      )}
      {!readOnly && !folded && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className={toolClass} data-concept-add-board=""><Plus className="h-3 w-3" />{t("blueprint.concepts.newBoard")}</button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="z-[3100] w-44">
            {NEW_CONCEPT_KINDS.map((k) => {
              const Icon = KIND_LOOK[k].icon;
              return (
                <DropdownMenuItem key={k} className="gap-2 text-xs" onSelect={() => addBoard(k)} data-concept-new={k}>
                  <Icon className={cn("h-3.5 w-3.5", KIND_LOOK[k].ink)} />{t(`blueprint.concepts.kind.${k}` as never)}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {!readOnly && (
        <button type="button" onClick={build} data-concept-build="" className="nodrag studio-button-lit flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-semibold">
          <Hammer className="h-3 w-3" />{t("blueprint.concepts.build")}
        </button>
      )}
    </div>
  );

  return (
    <div
      data-concept-zone=""
      className="nodrag nopan nowheel pointer-events-auto absolute select-none"
      style={{ left: at.x + (drag?.dx ?? 0), top: at.y + (drag?.dy ?? 0), width: folded ? 300 : ZONE_W, zIndex: Z_ZONE, color: ink.fg }}
    >
      <div data-concept-tab={folded ? "" : undefined} className={cn("overflow-hidden rounded-xl border", folded ? "studio-glass" : "studio-glass-frame")} style={{ borderColor: ink.line }}>
        {head}
        {!folded && (
          <div className="grid grid-cols-2 items-start border-t" style={{ gap: GAP, padding: PAD, borderColor: ink.line }}>
            {concepts.map((c) => {
              const data = editableConceptData(c.kind, c.data);
              const set = (next: ConceptBoardData) => update(c.id, (b) => ({ ...b, data: next as Record<string, unknown> }));
              const props = { data, set, readOnly, upload, width: HALF };
              const wide = c.kind === "sparks" || c.kind === "directions" || c.kind === "pictures";
              return (
                <BoardFrame key={c.id} board={c} wide={wide} flash={flash === c.id} readOnly={readOnly}
                  onTitle={(title) => update(c.id, (b) => ({ ...b, title: title || undefined }))}
                  onFold={() => update(c.id, (b) => ({ ...b, folded: b.folded ? undefined : true }))}
                  onRemove={() => remove(c.id)}>
                  {c.kind === "sparks" && (
                    <Sparks {...props} onFollow={(kept) => {
                      const list = kept.map((x) => t("blueprint.concepts.quote", { text: x.text.trim() })).join(t("blueprint.concepts.listSep"));
                      window.dispatchEvent(new CustomEvent<StudioAskDetail>(STUDIO_ASK_EVENT, { detail: { prompt: t("blueprint.concepts.followAsk", { list }) } }));
                    }} />
                  )}
                  {c.kind === "directions" && (
                    <Directions {...props} onPick={(o) => {
                      set({ ...data, picked: o.id });
                      if (o.name) window.dispatchEvent(new CustomEvent<StudioAskDetail>(STUDIO_ASK_EVENT, { detail: { prompt: t("blueprint.concepts.pickAsk", { name: o.name }) } }));
                    }} />
                  )}
                  {c.kind === "loop" && <Loop {...props} />}
                  {c.kind === "cast" && <Cast {...props} />}
                  {c.kind === "screen" && <Screen {...props} />}
                  {c.kind === "mood" && <Mood {...props} />}
                  {c.kind === "pictures" && <Pictures {...props} onOpen={(index) => setViewing({ id: c.id, index })} />}
                </BoardFrame>
              );
            })}
          </div>
        )}
      </div>
      {viewed && viewedImages.length > 0 && (
        <PictureViewer
          key={`${viewed.id}:${viewing!.index}`}
          note={{ id: viewed.id, x: 0, y: 0, w: 0, h: 0, text: viewed.title ?? "", targets: viewed.about, images: viewedImages } as Note}
          index={Math.min(viewing!.index, viewedImages.length - 1)}
          readOnly={readOnly}
          onClose={() => setViewing(null)}
          onRemove={(index) => {
            const left = viewedImages.filter((_, i) => i !== index);
            if (left.length) update(viewed.id, (b) => ({ ...b, data: { ...b.data, images: left } }));
            else remove(viewed.id);
          }}
        />
      )}
    </div>
  );
}

/** One board, headed like a block: its kind's icon, its title, its tools. */
function BoardFrame({ board, wide, flash, readOnly, onTitle, onFold, onRemove, children }: {
  board: ConceptBoard; wide: boolean; flash: boolean; readOnly: boolean;
  onTitle: (title: string) => void; onFold: () => void; onRemove: () => void; children: ReactNode;
}) {
  const { t } = useTranslation("editor");
  const entries = useEditorStore((s) => s.worldDraft.entries);
  const about = (Array.isArray(board.about) ? board.about : []).map((id) => entries.find((e) => `entry:${e.id}` === id)?.name).filter((n): n is string => !!n);
  const kind = board.kind as ConceptKind;
  const kindName = t(`blueprint.concepts.kind.${kind}` as never) as string;
  const title = (typeof board.title === "string" && board.title) || "";
  const look = KIND_LOOK[kind];
  const Icon = look.icon;
  return (
    <section
      data-concept-board={board.id}
      data-concept-kind={board.kind}
      className={cn("group/board studio-glass flex min-w-0 flex-col overflow-hidden rounded-xl border transition-shadow", wide && "col-span-2", flash && "studio-lamp-ring")}
    >
      <header className="flex items-center gap-2 border-b px-2.5" style={{ height: BLOCK_HEAD_H, borderColor: ink.line }}>
        <span className={cn("flex h-6 w-6 shrink-0 items-center justify-center rounded-lg", look.chip, look.ink)}><Icon className="h-3.5 w-3.5" /></span>
        <Editable value={title} max={120} readOnly={readOnly} placeholder={kindName} onCommit={onTitle}
          className="min-w-0 truncate text-[12px] font-bold leading-tight tracking-tight" style={title ? undefined : { color: ink.fg }} />
        {title && <span className="shrink-0 text-[10.5px]" style={{ color: ink.muted }}>{kindName}</span>}
        {about.map((name) => (
          <span key={name} className="shrink-0 rounded-full bg-white/[0.06] px-2 text-[10.5px] leading-[18px]" style={{ color: ink.soft }}>{name}</span>
        ))}
        <span className="flex-1" />
        <button type="button" onClick={onFold} disabled={readOnly} aria-expanded={!board.folded} aria-label={kindName}
          className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground">
          {board.folded ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
        {!readOnly && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label={t("blueprint.concepts.more")} className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground">
                <MoreHorizontal className="h-3.5 w-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="z-[3100] w-40">
              <DropdownMenuItem className="text-xs" onSelect={() => window.dispatchEvent(new CustomEvent<StudioAskDetail>(STUDIO_ASK_EVENT, { detail: { prompt: t("blueprint.concepts.editAsk", { title: title || kindName }) } }))}>
                {t("blueprint.concepts.edit")}
              </DropdownMenuItem>
              <DropdownMenuItem className="text-xs text-red-300" onSelect={onRemove}>{t("blueprint.concepts.remove")}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </header>
      {!board.folded && <div className="p-3">{children}</div>}
    </section>
  );
}
