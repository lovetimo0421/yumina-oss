/**
 * The canvas on a phone.
 *
 * The same board the computer draws — the card's tile, its situations beside
 * it, the wires between them, the assistant's glow on the block it is
 * changing — panned with a finger and pinched to see the whole of it. What a
 * phone cannot do is write in place: a row opened on a 390px board covers the
 * board it was opened from. So every row is its name (the board's glance,
 * always), and a tap opens what was tapped on a page of its own, in the same
 * editor the desktop board's column uses — one form, two screens. Back comes
 * back to the board exactly where it was: the page stands over it, and the
 * board underneath never unmounts.
 *
 * (The first phone canvas, 10/20, drew modules as a list of cards with no
 * wires; the owner: 「不够画布」. The board is the point.)
 */
import { useCallback, useEffect, useMemo, useState, type MutableRefObject } from "react";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { blockId, blockIdForNode, isBlockId, loreSectionOfBlockId, toGraph, type GraphNode } from "@yumina/engine";
import { LORE_SECTION_LABEL } from "./panels/blueprint/lore-sections";
import { useEditorStore } from "@/stores/editor";
import { cn } from "@/lib/utils";
import { BlueprintCanvasCore } from "./panels/blueprint-panel";
import { BlueprintInspector, type InspectorTarget } from "./panels/blueprint/inspector";
import { resolveCanvasInspectorNode } from "./panels/blueprint/canvas-inspector-target";
import { placeAis } from "./panels/blueprint/place-ais";
import { LEARNING_PANEL_EVENT, LEARNING_PHONE_OPEN_EVENT } from "./learn/learning-catalog";
import type { PhoneBoardTools } from "./phone-board-tools";

type Translate = (key: string, opts?: Record<string, unknown>) => string;

/** The card's own tile on the board (the engine's `blockId.frame(null)`). */
const CARD_FRAME_ID = "frame:card";
/** The search row's height: a 44px target and its breathing room. */
const FINDER_H = 52;

/** Switch the phone shell to one of its panels (it listens for the guide's
 *  request, which carries the same panel ids). */
function showPanel(panelId: string) {
  window.dispatchEvent(new CustomEvent(LEARNING_PANEL_EVENT, { detail: { panelId } }));
}

/**
 * A row tapped on the board opens straight on its form (a full page of the
 * shell). Back from that form goes to where the creator came from, the board,
 * not to a list they never saw: the form's own back arrow steps to its list,
 * so this follows that step with the one that closes the page. Once, and only
 * while that form's header is on screen.
 */
function backToBoardOnce() {
  // The promise is for the one form this tap opens: its header is caught when it appears, and
  // once it is gone (the shell's arrow, Delete from its ⋯) a later form's back is its own again.
  let head: Element | null = null;
  const stop = () => {
    document.removeEventListener("click", onTap, true);
    window.removeEventListener(LEARNING_PANEL_EVENT, end);
    watch.disconnect();
    window.clearTimeout(never);
  };
  const watch = new MutationObserver(() => {
    if (!head) head = document.querySelector("[data-phone-detail-head]");
    else if (!head.isConnected) stop();
  });
  watch.observe(document.body, { childList: true, subtree: true });
  const never = window.setTimeout(() => { if (!head) stop(); }, 4000);
  const onTap = (event: Event) => {
    const el = event.target as Element | null;
    const tapped = el?.closest?.("[data-phone-detail-head]");
    if (!tapped || tapped !== head) return;
    if (el?.closest("button") !== tapped.querySelector("button")) return;
    stop();
    window.setTimeout(() => showPanel("board"), 0);
  };
  document.addEventListener("click", onTap, true);
  // Left any other way (the board coming back): the promise ends with the page.
  const end = (event: Event) => {
    const id = (event as CustomEvent<{ panelId?: string }>).detail?.panelId;
    if (id === "board" || id === "blueprint") stop();
  };
  window.setTimeout(() => window.addEventListener(LEARNING_PANEL_EVENT, end), 0);
}

/** The list kinds a block id names, read off its tail (`…:lore:keywords`,
 *  `…:state`): the title of a block's full-list page. */
function blockTitleKey(id: string): string | null {
  // A lore column is named for its section, as in the full editor.
  const section = loreSectionOfBlockId(id);
  if (section) return `entries.sections.${LORE_SECTION_LABEL[section]}`;
  const parts = id.split(":");
  const lore = parts.indexOf("lore");
  if (lore >= 0) return `blueprint.blocks.lore.${parts[lore + 1] ?? "manual"}`;
  const kind = parts[parts.length - 1];
  if (kind === "openings") return "blueprint.frame.shelf.opening";
  return kind && ["state", "behavior", "audio", "image"].includes(kind) ? `blueprint.blocks.${kind}` : null;
}

export function MobileBoard({ topInset = 0, bottomInset = 0, backRef, onPageChange, tools, finderOpen = false, onFinderClose }: {
  /** The shell's top bar stands over the frame: the board starts under it; a page covers it. */
  topInset?: number;
  /** Room the assistant's drawer keeps at the foot of the screen. */
  bottomInset?: number;
  /** The shell's back arrow steps out of an open page before it leaves Studio. */
  backRef?: MutableRefObject<(() => boolean) | null>;
  onPageChange?: (open: boolean) => void;
  /** The board's own tools, for the shell's ＋ and ⋯ sheets. */
  tools?: MutableRefObject<PhoneBoardTools | null>;
  /** The search row is showing (⋯ → Search): a row of its own over the board, not a pill on it. */
  finderOpen?: boolean;
  onFinderClose?: () => void;
}) {
  const { t } = useTranslation("editor");
  const worldDraft = useEditorStore((s) => s.worldDraft);
  const readOnly = useEditorStore((s) => s.readOnlyInspect || s.guestMode);
  const applyGraphPatch = useEditorStore((s) => s.applyGraphPatch);
  const [stack, setStack] = useState<string[]>([]);
  /** The board's own toolbar (search, the list of scenarios), drawn into a
   *  row that shows only when asked for from ⋯. It floated in the board's top
   *  corner over the first block; adding things is the ＋ sheet's now and the
   *  View menu is a page of ⋯ (styles/studio-phone.css hides those two here).
   *  A size container: the toolbar's labels drop at narrow widths. */
  const [toolbarHost, setToolbarHost] = useState<HTMLElement | null>(null);
  const open = useCallback((id: string) => {
    // The interface has its own builder, a panel of the shell.
    if (id === "frontend" || id === blockId.frontend) { showPanel("frontend"); return; }
    setStack((s) => (s[s.length - 1] === id ? s : [...s, id]));
  }, []);
  const pop = useCallback(() => setStack((s) => s.slice(0, -1)), []);
  // A new card is a new board: nothing of the last one stays open.
  useEffect(() => { setStack([]); }, [worldDraft.id]);
  // The guide opens its sample the way a tap would.
  useEffect(() => {
    const show = (event: Event) => {
      const { objectId } = (event as CustomEvent<{ objectId: string }>).detail;
      if (objectId) open(objectId);
    };
    window.addEventListener(LEARNING_PHONE_OPEN_EVENT, show);
    return () => window.removeEventListener(LEARNING_PHONE_OPEN_EVENT, show);
  }, [open]);
  // A lesson about the board itself brings the board back: pages a lesson
  // opened earlier would otherwise stand over the thing being taught.
  useEffect(() => {
    const back = (event: Event) => {
      const { panelId } = (event as CustomEvent<{ panelId: string }>).detail;
      if (panelId === "board" || panelId === "blueprint") setStack([]);
    };
    window.addEventListener(LEARNING_PANEL_EVENT, back);
    return () => window.removeEventListener(LEARNING_PANEL_EVENT, back);
  }, []);

  const graph = useMemo(() => toGraph(worldDraft, { foldPlainEntries: false }), [worldDraft]);

  const targetFor = useCallback((picked: string): InspectorTarget | null => {
    // The card's own tile (its settings mark) is the card: the page Cover & blurb opens.
    const id = picked === CARD_FRAME_ID ? graph.nodes.find((n) => n.kind === "world")?.id ?? picked : picked;
    if (id.startsWith("ai:")) {
      const key = id.slice(3);
      const places = [undefined, ...(worldDraft.worldbooks ?? []).map((b) => b.id)];
      for (const place of places) {
        const row = placeAis(worldDraft, place, t as unknown as Translate).rows
          .find((r) => r.key === key && !r.bookId && (r.code || r.codeAt || r.game));
        if (row) return { type: "codeAi", row };
      }
    }
    const resolved = resolveCanvasInspectorNode(id, graph.nodes);
    if (resolved) {
      const g = resolved.node;
      if (g.kind === "event") return null;
      return { type: "node", node: g, title: displayTitle(g, t as unknown as Translate), kindLabel: t(`blueprint.kinds.${g.kind}` as never), section: resolved.section };
    }
    // A list block as a whole ("N more"): everything it holds.
    const titleKey = isBlockId(id) ? blockTitleKey(id) : null;
    if (titleKey) {
      const rows = graph.nodes
        .filter((n) => blockIdForNode(n, undefined, loreSectionOfBlockId(id) ? "section" : "trigger") === id || (id.endsWith(":openings") && n.kind === "greeting"))
        .map((n) => ({ id: n.id, title: displayTitle(n, t as unknown as Translate), kind: n.kind }));
      return { type: "block", blockId: id, title: t(titleKey as never), rows };
    }
    return null;
  }, [graph, worldDraft, t]);

  const page = stack[stack.length - 1];
  const target = page ? targetFor(page) : null;
  // Deleted from its own page (the ⋯ menu), or never had one: step back.
  useEffect(() => { if (page && !target) pop(); }, [page, target, pop]);

  const phone = useMemo(() => ({ onOpen: open, tools }), [open, tools]);
  const pageOpen = stack.length > 0;
  const showFinder = finderOpen && !page && !readOnly;
  // Clear of the bottom bar and the phone's own home strip under it.
  const foot = bottomInset ? `calc(${bottomInset}px + env(safe-area-inset-bottom))` : 0;
  useEffect(() => { onPageChange?.(pageOpen); }, [pageOpen, onPageChange]);
  useEffect(() => {
    if (!backRef) return;
    backRef.current = () => {
      if (!pageOpen) return false;
      pop();
      return true;
    };
    return () => { backRef.current = null; };
  }, [backRef, pageOpen, pop]);

  return (
    <div className="relative h-full min-h-0" data-mobile-board="">
      <div className="absolute inset-x-0" style={{ top: topInset + (showFinder ? FINDER_H : 0), bottom: foot }} aria-hidden={page ? true : undefined}>
        <BlueprintCanvasCore
          phone={phone}
          onDrillPanel={(panelId, how) => { showPanel(panelId); if (how?.focus) backToBoardOnce(); }}
          active={!page}
          edgeInsets={{ left: 0, right: 0 }}
          toolbarHost={toolbarHost}
        />
      </div>
      <div className={cn("phone-finder absolute inset-x-0 z-20 flex items-center gap-1 pl-3 pr-1.5", !showFinder && "hidden")} style={{ top: topInset, height: FINDER_H }}>
        <div ref={setToolbarHost} data-phone-board-toolbar="" className="min-w-0 flex-1 [container-type:inline-size]" />
        <button type="button" onClick={onFinderClose} className="phone-round" data-phone-finder-close=""
          aria-label={t("action.close", { ns: "common", defaultValue: "Close" })}>
          <X className="h-5 w-5" />
        </button>
      </div>
      {page && target && (
        // Above the assistant's drawer, like the board: under it the page's
        // last lines sat behind the peek and read as cut off.
        <div className="phone-page absolute inset-x-0 top-0 z-30 flex min-h-0 flex-col" style={{ bottom: foot }} data-mobile-board-page={page}>
          <BlueprintInspector
            key={page}
            target={target}
            world={worldDraft}
            graph={graph}
            readOnly={readOnly}
            onPatch={applyGraphPatch}
            onDrill={(panelId) => showPanel(panelId)}
            onClose={pop}
            onOpenMemory={(id) => open(blockId.context(id))}
            onOpenModule={(id) => open(`module:${id}`)}
            onOpenObject={open}
          />
        </div>
      )}
    </div>
  );
}

function displayTitle(g: GraphNode, t: Translate): string {
  if (g.id === "frontend") return t("blueprint.nodes.frontend");
  if (g.id === "core-entries") return t("blueprint.nodes.coreEntries");
  if (g.id.startsWith("module-entries:")) return t("blueprint.nodes.moduleEntries");
  return g.title?.trim() || t("blueprint.mobile.untitled");
}
