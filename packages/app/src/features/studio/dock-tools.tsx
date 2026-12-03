import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Maximize2, Minimize2, X } from "lucide-react";
import { DOCK_GUTTER, DOCK_HEADING, DOCK_SHEET, DOCK_SHEET_CLEAR } from "./lib/dock-sheet";
import {
  DockviewDefaultTab,
  DockviewReact,
  type DockviewApi,
  type DockviewReadyEvent,
  type IDockviewPanel,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
} from "dockview-react";

/**
 * The page and its tools, docked the way the Studio's panels always were:
 * the page (canvas or full editor) is the middle panel, and each tool — the
 * assistant, the playtest — is a tab that can be dragged onto any edge of any
 * panel to split it, or into another panel to share its tabs; the lines
 * between panels drag to resize. This is the default, not a layout to switch
 * to. Where each tool was docked is remembered per surface and per tool, so
 * closing one and opening it again puts it back.
 *
 * Its styles (dockview.css, studio-theme.css) are imported by the page shells
 * that mount it, so tests that render the stage never load a stylesheet.
 */

export type DockTool = {
  id: string;
  title: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  defaultPosition?: DockPosition;
  /** Keep the tool alive while its tab is closed — the assistant keeps a
   *  half-typed message and its scroll through a lesson or an inspector
   *  detour, as it did when it was a column that only hid. */
  keepMounted?: boolean;
  /** Changing this brings the tool's tab to the front (a new change to
   *  inspect, say, while the review tab sits behind another). */
  focusKey?: string | number;
  /** Belongs beside this tool whenever that one is open (Properties under
   *  the outline): its own default place wins over a remembered side. */
  stayWith?: string;
  /** Alone in its panel it shows no tab: it has a heading of its own and a
   *  button elsewhere that opens and closes it. It also draws its own
   *  surface, so the panel behind it is left clear. */
  bare?: boolean;
  /** Draws its own heading row inside the sheet (Properties: the selected
   *  thing's name is its heading), so the sheet adds none. */
  ownHeading?: boolean;
  /** How much of the window's width it may take beside the page (default:
   *  the side column's ~28%). The playtest is a game and its notes, not a
   *  column of text. */
  maxShare?: number;
  /** Shown across the whole desk instead of beside the page. With
   *  `onMaximize`, its heading carries the switch. */
  maximized?: boolean;
  onMaximize?: (on: boolean) => void;
  /** Words for that switch: [maximize, restore]. */
  maximizeLabels?: [string, string];
};

type Direction = "left" | "right" | "above" | "below";
type DockPosition =
  | { direction: Direction; size: number; nextTo?: string }
  | { withTool: string }
  | { withMain: true };

const MAIN_ID = "main";
const MIN_SIZE = 240;

const MainContext = createContext<{ node: ReactNode; framed: boolean }>({ node: null, framed: false });
type ToolsValue = {
  content: Record<string, ReactNode>;
  /** A kept-mounted tool's content lives in this element; its tab borrows it. */
  holder: (id: string) => HTMLElement | null;
  park: (el: HTMLElement) => void;
  /** Tools that bring their own surface (see DockTool.bare). */
  bare: Set<string>;
  framed: boolean;
  heads: Record<string, { title: string; onClose: () => void; maximize?: { on: boolean; toggle: () => void; labels: [string, string] } }>;
};
const ToolsContext = createContext<ToolsValue>({ content: {}, holder: () => null, park: () => {}, bare: new Set(), framed: false, heads: {} });

function MainPanel() {
  const { node, framed } = useContext(MainContext);
  if (!framed) return <div className="flex h-full w-full min-h-0 min-w-0">{node}</div>;
  return (
    <div className={`flex h-full w-full min-h-0 min-w-0 ${DOCK_GUTTER}`}>
      <div className={`flex min-h-0 min-w-0 flex-1 ${DOCK_SHEET_CLEAR}`}>{node}</div>
    </div>
  );
}

/** A tool's sheet: its name and a close, then the tool. */
function ToolSheet({ id, children }: { id: string; children: ReactNode }) {
  const { heads } = useContext(ToolsContext);
  const head = heads[id];
  return (
    <div className={`flex h-full w-full min-h-0 min-w-0 ${DOCK_GUTTER}`}>
      <div className={`flex min-h-0 min-w-0 flex-1 flex-col ${DOCK_SHEET}`}>
        {head && (
          <div className={DOCK_HEADING} data-dock-heading={id}>
            <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-foreground/90">{head.title}</span>
            {head.maximize && (() => {
              const label = head.maximize.labels[head.maximize.on ? 1 : 0];
              const Icon = head.maximize.on ? Minimize2 : Maximize2;
              return (
                <button type="button" onClick={head.maximize.toggle} aria-label={label} title={label} aria-pressed={head.maximize.on} data-dock-maximize={id}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-white/[0.07] hover:text-foreground">
                  <Icon className="h-3.5 w-3.5" />
                </button>
              );
            })()}
            <button type="button" onClick={head.onClose} aria-label={head.title} title={head.title}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-white/[0.07] hover:text-foreground">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
      </div>
    </div>
  );
}
function ToolPanel(props: IDockviewPanelProps<{ toolId: string }>) {
  const { content, holder, park, bare, framed } = useContext(ToolsContext);
  const id = props.params.toolId;
  const slot = useRef<HTMLDivElement>(null);
  const kept = holder(id);
  useLayoutEffect(() => {
    const el = slot.current;
    if (!kept || !el) return;
    el.appendChild(kept);
    return () => park(kept);
  }, [kept, park]);
  if (framed && !bare.has(id)) {
    return <ToolSheet id={id}><div ref={slot} className="flex h-full w-full min-h-0 min-w-0 flex-col">{kept ? null : content[id]}</div></ToolSheet>;
  }
  return <div ref={slot} className={`flex h-full w-full min-h-0 min-w-0 flex-col ${bare.has(id) ? "" : "bg-background"}`}>{kept ? null : content[id]}</div>;
}
const COMPONENTS = { main: MainPanel, tool: ToolPanel };
const TAB_COMPONENTS = {
  // The page is not something you close; it is what the tools are for.
  pinned: (props: IDockviewPanelHeaderProps) => <DockviewDefaultTab {...props} hideClose />,
};

// v3 (11/20): the desk became sheets in one side column; places saved for
// the old columns (an outline, a preview beside the assistant) would bring
// them back.
function positionKey(scope: string, id: string) { return `yumina-dock3:${scope}:${id}`; }
function readPosition(scope: string, tool: DockTool): DockPosition {
  try {
    const raw = localStorage.getItem(positionKey(scope, tool.id));
    if (raw) return JSON.parse(raw) as DockPosition;
  } catch { /* blocked storage or an old value: fall back to the default */ }
  return tool.defaultPosition ?? { direction: "right", size: 400 };
}

/** Where a tool panel sits relative to the page, in terms that survive the
 *  panel being closed: beside another tool, inside the page's tabs, or on one
 *  side of the page at some size. */
function describePosition(api: DockviewApi, panel: IDockviewPanel, toolIds: Set<string>): DockPosition | null {
  const group = panel.group;
  const mainGroup = api.getPanel(MAIN_ID)?.group;
  if (!group || !mainGroup) return null;
  const neighbour = group.panels.find(p => p.id !== panel.id && toolIds.has(p.id));
  if (neighbour) return { withTool: neighbour.id };
  if (group.id === mainGroup.id) return { withMain: true };
  const a = group.element.getBoundingClientRect();
  const m = mainGroup.element.getBoundingClientRect();
  // A layout being torn down (navigating away) measures as nothing; that is
  // not where the creator put anything.
  if (a.width < 1 || a.height < 1 || m.width < 1 || m.height < 1) return null;
  // Sharing a column (or row) with another tool: remember that edge, so it
  // comes back above / beside that tool rather than beside the page.
  const near = (x: number, y: number) => Math.abs(x - y) < 4;
  for (const other of api.panels) {
    if (other.id === panel.id || !toolIds.has(other.id) || !other.group || other.group.id === group.id) continue;
    const b = other.group.element.getBoundingClientRect();
    if (b.width < 1 || b.height < 1) continue;
    if (near(a.left, b.left) && near(a.width, b.width)) {
      if (near(a.bottom, b.top)) return { direction: "above", size: Math.round(a.height), nextTo: other.id };
      if (near(a.top, b.bottom)) return { direction: "below", size: Math.round(a.height), nextTo: other.id };
    }
    if (near(a.top, b.top) && near(a.height, b.height)) {
      if (near(a.right, b.left)) return { direction: "left", size: Math.round(a.width), nextTo: other.id };
      if (near(a.left, b.right)) return { direction: "right", size: Math.round(a.width), nextTo: other.id };
    }
  }
  const dx = (a.left + a.width / 2) - (m.left + m.width / 2);
  const dy = (a.top + a.height / 2) - (m.top + m.height / 2);
  if (Math.abs(dx) >= Math.abs(dy)) return { direction: dx < 0 ? "left" : "right", size: Math.round(a.width) };
  return { direction: dy < 0 ? "above" : "below", size: Math.round(a.height) };
}

export function DockWorkspace({ scope, mainTitle, tools, className, framed = false, children }: {
  scope: string;
  mainTitle: string;
  tools: DockTool[];
  className?: string;
  /** Each panel a sheet on the desk with its own heading (see DOCK_SHEET). */
  framed?: boolean;
  children: ReactNode;
}) {
  const apiRef = useRef<DockviewApi | null>(null);
  const toolsRef = useRef(tools);
  toolsRef.current = tools;
  /** Set while this component itself removes a panel, so the removal is not
   *  mistaken for the creator closing the tab. */
  const removing = useRef(false);
  const framedRef = useRef(framed);
  framedRef.current = framed;

  const rememberAll = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    const ids = new Set(toolsRef.current.map(t => t.id));
    for (const tool of toolsRef.current) {
      const panel = api.getPanel(tool.id);
      if (!panel) continue;
      const pos = describePosition(api, panel, ids);
      if (pos) { try { localStorage.setItem(positionKey(scope, tool.id), JSON.stringify(pos)); } catch { /* lasts this visit */ } }
    }
  }, [scope]);

  /** A tab row only shows where there is a choice of tabs: two things
   *  sharing one panel. Alone, the page needs no tab, and neither does a
   *  tool: the assistant under a tab reading 「创作助手」, beside the
   *  toolbar's own 「创作助手」 button, said its name twice (owner, 11/15).
   *  A lone tool is closed from its own heading or that button. */
  const tidyHeaders = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    // On a framed desk every sheet carries its own heading, so a lone tool
    // needs no tab either.
    const bare = new Set([MAIN_ID, ...toolsRef.current.filter(t => t.bare || framedRef.current).map(t => t.id)]);
    for (const group of api.groups) {
      group.header.hidden = group.panels.length === 1 && bare.has(group.panels[0]!.id);
    }
  }, []);

  /** A docked tool at its size. A remembered size is a pixel count from
   *  some other window: one saved on a wide screen came back on a laptop as
   *  most of the page, and the canvas the tools are for was a strip. It
   *  never takes more than this. */
  const sizeTool = useCallback((id: string, side: { direction: Direction; size: number }) => {
    const panel = apiRef.current?.getPanel(id);
    if (!panel) return;
    const across = side.direction === "left" || side.direction === "right";
    // A side panel never takes more than about a quarter of the window: the
    // page in the middle is what the tools are for.
    const share = toolsRef.current.find(t => t.id === id)?.maxShare ?? (framedRef.current ? 0.28 : 0.42);
    const room = across ? window.innerWidth * share : window.innerHeight * 0.6;
    // On the framed desk a side column is never narrower than the assistant
    // reads well at: at 265px the model's name and the price were cut off.
    const floor = across ? (framedRef.current ? 320 : MIN_SIZE - 40) : 160;
    const size = Math.max(floor, Math.min(side.size, Math.round(room)));
    panel.group?.api.setSize(across ? { width: size } : { height: size });
  }, []);

  const addTool = useCallback((tool: DockTool) => {
    const api = apiRef.current;
    if (!api || api.getPanel(tool.id)) return;
    const pos = readPosition(scope, tool);
    const base = { id: tool.id, component: "tool", title: tool.title, params: { toolId: tool.id }, minimumWidth: MIN_SIZE, minimumHeight: 160 } as const;
    if ("withTool" in pos && api.getPanel(pos.withTool)) {
      api.addPanel({ ...base, position: { referencePanel: pos.withTool, direction: "within" } });
      return;
    }
    if ("withMain" in pos) {
      api.addPanel({ ...base, position: { referencePanel: MAIN_ID, direction: "within" } });
      return;
    }
    const fallback = tool.defaultPosition && "direction" in tool.defaultPosition && (!tool.defaultPosition.nextTo || api.getPanel(tool.defaultPosition.nextTo))
      ? tool.defaultPosition : { direction: "right" as const, size: 400 };
    let side = "direction" in pos ? pos : fallback;
    if (tool.stayWith && api.getPanel(tool.stayWith) && tool.defaultPosition && "direction" in tool.defaultPosition) side = tool.defaultPosition;
    // Remembered beside a tool that is not open (yet): two tools sharing a
    // column remember each other, and the first one back would otherwise
    // take that edge of the page itself — the assistant under the canvas.
    if (side.nextTo && !api.getPanel(side.nextTo)) side = fallback;
    const reference = side.nextTo && api.getPanel(side.nextTo) ? side.nextTo : MAIN_ID;
    api.addPanel({ ...base, position: { referencePanel: reference, direction: side.direction } });
    sizeTool(tool.id, side);
    return side;
  }, [scope, sizeTool]);

  const reconcile = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    rememberAll();
    // Each tool added splits the space again and takes some of the width the
    // ones before it were given; their sizes are set once more at the end.
    const added: Array<[string, { direction: Direction; size: number }]> = [];
    let removed = 0;
    for (const tool of toolsRef.current) {
      const panel = api.getPanel(tool.id);
      if (tool.open && !panel) {
        const side = addTool(tool);
        if (side) added.push([tool.id, side]);
      }
      else if (!tool.open && panel) {
        removing.current = true;
        removed++;
        try { api.removePanel(panel); } finally { removing.current = false; }
      } else if (panel && panel.title !== tool.title) panel.setTitle(tool.title);
    }
    if (added.length > 1) for (const [id, side] of added) sizeTool(id, side);
    // A column opened or closed on one edge splits the page again, and dockview hands
    // the columns already open on the other edge part of the space it took
    // from the page: the assistant came back half the window wide when the
    // list opened on the left. Every side column goes back under the cap.
    if ((added.length > 0 || removed > 0) && framedRef.current) {
      const main = api.getPanel(MAIN_ID)?.group;
      for (const group of api.groups) {
        // A tool allowed more (the playtest) keeps its own cap.
        const share = Math.max(0.28, ...group.panels.map(p => toolsRef.current.find(t => t.id === p.id)?.maxShare ?? 0));
        const room = Math.round(window.innerWidth * share);
        if (group === main || group.api.width <= room || group.api.width >= window.innerWidth * 0.9) continue;
        group.api.setSize({ width: Math.max(320, room) });
      }
    }
    tidyHeaders();
  }, [addTool, rememberAll, tidyHeaders, sizeTool]);

  const onReady = useCallback((event: DockviewReadyEvent) => {
    const api = event.api;
    apiRef.current = api;
    api.addPanel({ id: MAIN_ID, component: "main", title: mainTitle, tabComponent: "pinned", minimumWidth: Math.min(360, window.innerWidth) });
    api.onDidLayoutChange(() => { rememberAll(); tidyHeaders(); });
    api.onDidRemovePanel(panel => {
      if (removing.current) return;
      toolsRef.current.find(t => t.id === panel.id)?.onClose();
    });
    // Dockview can leave the maximized view on its own (a panel added or
    // dragged): the tool that asked for it hears so.
    api.onDidMaximizedGroupChange(() => {
      for (const tool of toolsRef.current) {
        if (!tool.maximized || !tool.onMaximize) continue;
        if (!api.getPanel(tool.id)?.group?.api.isMaximized()) tool.onMaximize(false);
      }
    });
    reconcile();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openKey = tools.map(t => `${t.id}:${t.open ? 1 : 0}:${t.title}`).join(",");
  useEffect(() => { reconcile(); }, [openKey, reconcile]);
  const focusKey = tools.map(t => `${t.id}:${t.focusKey ?? ""}`).join(",");
  const lastFocus = useRef<Record<string, string | number | undefined>>({});
  useEffect(() => {
    for (const tool of toolsRef.current) {
      if (tool.focusKey === undefined || lastFocus.current[tool.id] === tool.focusKey) continue;
      lastFocus.current[tool.id] = tool.focusKey;
      apiRef.current?.getPanel(tool.id)?.api.setActive();
    }
  }, [focusKey]);
  useEffect(() => {
    const main = apiRef.current?.getPanel(MAIN_ID);
    if (main && main.title !== mainTitle) main.setTitle(mainTitle);
  }, [mainTitle]);
  // A maximized tool covers the desk; the page and the other tools stay
  // mounted under it, so restoring is instant and nothing restarts.
  const maxKey = tools.map(t => `${t.id}:${t.open && t.maximized ? 1 : 0}`).join(",");
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    const want = toolsRef.current.find(t => t.open && t.maximized);
    const panel = want ? api.getPanel(want.id) : undefined;
    if (panel) { if (!panel.group?.api.isMaximized()) api.maximizeGroup(panel); }
    else if (api.hasMaximizedGroup()) api.exitMaximizedGroup();
  }, [maxKey, openKey]);
  // Positions are saved as the layout changes; by unmount the panels may
  // already be detached and measure as nothing.
  useEffect(() => () => { apiRef.current = null; }, []);

  // Kept-mounted tools render once into a holder that moves between their tab
  // and a hidden parking spot, so React never sees them unmount.
  const parking = useRef<HTMLDivElement>(null);
  const holders = useRef<Record<string, HTMLDivElement>>({});
  const [everOpen, setEverOpen] = useState<Record<string, true>>({});
  useEffect(() => {
    const opened = tools.filter(t => t.keepMounted && t.open && !everOpen[t.id]);
    if (opened.length) setEverOpen(prev => ({ ...prev, ...Object.fromEntries(opened.map(t => [t.id, true as const])) }));
  }, [tools, everOpen]);
  const holderFor = useCallback((id: string) => {
    if (!toolsRef.current.find(t => t.id === id)?.keepMounted || typeof document === "undefined") return null;
    let el = holders.current[id];
    if (!el) {
      el = document.createElement("div");
      el.className = "flex h-full w-full min-h-0 min-w-0 flex-col";
      holders.current[id] = el;
      parking.current?.appendChild(el);
    }
    return el;
  }, []);
  const park = useCallback((el: HTMLElement) => { parking.current?.appendChild(el); }, []);

  const toolContent: Record<string, ReactNode> = {};
  for (const tool of tools) if (tool.open) toolContent[tool.id] = tool.children;
  const heads: ToolsValue["heads"] = {};
  for (const tool of tools) {
    if (tool.ownHeading) continue;
    const onMaximize = tool.onMaximize;
    heads[tool.id] = {
      title: tool.title, onClose: tool.onClose,
      ...(onMaximize ? { maximize: { on: !!tool.maximized, toggle: () => onMaximize(!tool.maximized), labels: tool.maximizeLabels ?? ["", ""] } } : {}),
    };
  }
  const toolsValue: ToolsValue = { content: toolContent, holder: holderFor, park, bare: new Set(tools.filter(t => t.bare).map(t => t.id)), framed, heads };

  return (
    <MainContext.Provider value={{ node: children, framed }}>
      <ToolsContext.Provider value={toolsValue}>
        <div ref={parking} hidden data-dock-parking />
        {tools.filter(t => t.keepMounted && (t.open || everOpen[t.id])).map(t => {
          const el = holderFor(t.id);
          return el ? createPortal(t.children, el, t.id) : null;
        })}
        <div className={className} data-dock-workspace={scope}>
          <DockviewReact
            className="dockview-theme-yumina h-full w-full"
            components={COMPONENTS}
            tabComponents={TAB_COMPONENTS}
            onReady={onReady}
            defaultRenderer="always"
            disableFloatingGroups
          />
        </div>
      </ToolsContext.Provider>
    </MainContext.Provider>
  );
}
