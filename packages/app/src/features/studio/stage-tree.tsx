import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  BookOpen,
  Boxes,
  Brain,
  ChevronDown,
  ChevronRight,
  Globe,
  LayoutTemplate,
  MessageCircle,
  Music,
  Search,
  Variable as VariableIcon,
  Zap,
} from "lucide-react";
import { isLoreSection, LORE_SECTION_ORDER, type LoreSection } from "@yumina/engine";
import { cn } from "@/lib/utils";
import { useSession } from "@/lib/auth-client";
import { useEditorStore } from "@/stores/editor";
import { peerColor, useCollabStore } from "@/features/collab/collab-store";
import { indexWorldContent, searchWorldContent } from "./lib/world-search";
import { groupRowId, outlinePresence, type OutlinePerson } from "./lib/outline-presence";
import { LORE_SECTION_LABEL } from "./panels/blueprint/lore-sections";

/**
 * The card's index — Voyage's file tree, translated. The canvas is a great
 * MAP of a card and a poor LIST of one: 62% of cards have zero wires, and
 * for their creators "where is my variable" should not be a spatial
 * question. Every object, grouped the way the board groups them, with
 * counts; clicking an item selects it on the canvas and flies there
 * (the panel's own jumpTo, reached by event so the tree needs none of the
 * graph machinery).
 */

const focusOnCanvas = (objId: string) =>
  window.dispatchEvent(new CustomEvent("yumina:studio-canvas-focus", { detail: { objId } }));

/** Double-click: straight into the object's own editor page. */
const PANEL_FOR: Array<[prefix: string, panelId: string]> = [
  ["entry:", "lorebook"],
  ["greeting:", "first-message"],
  ["var:", "variables"],
  ["reaction:", "rules"],
  ["audio:", "audio"],
  ["image:", "scene-images"],
  ["module:", "modules"],
];

const openEditorFor = (objId: string) => {
  const store = useEditorStore.getState();
  const id = objId.slice(objId.indexOf(":") + 1);
  if (objId.startsWith("entry:")) {
    const entry = store.worldDraft.entries.find((e) => e.id === id);
    store.focusObject("entry", id, entry?.worldbookId);
  } else if (objId.startsWith("var:")) {
    const variable = store.worldDraft.variables.find((v) => v.id === id);
    store.focusObject("variable", id, variable?.worldbookId);
  } else if (objId.startsWith("reaction:")) {
    const reaction = store.worldDraft.reactions?.find((r) => r.id === id);
    store.focusObject("reaction", id, reaction?.worldbookId);
  } else if (objId.startsWith("module:")) {
    store.focusObject("module", id);
  } else if (objId.startsWith("greeting:")) {
    const greeting = store.worldDraft.entries.find((e) => e.id === id);
    store.focusObject("greeting", id, greeting?.worldbookId);
  } else if (objId.startsWith("audio:")) {
    store.focusObject("audio", id);
  } else if (objId.startsWith("image:")) {
    store.focusObject("sceneImage", id);
  }
  const panelId =
    objId === "frontend" ? "frontend"
    : objId === "world:root" ? "overview"
    : PANEL_FOR.find(([prefix]) => objId.startsWith(prefix))?.[1];
  if (panelId) {
    window.dispatchEvent(new CustomEvent("yumina:studio-stage-open-panel", { detail: { panelId } }));
  }
};

/** Up to this many faces' dots on a row; past it the last place says +N. */
const MAX_DOTS = 3;

/** A dot in each person's own colour for whoever else is on this row, like
 *  Roblox's Explorer; their names on hover. */
function PresenceDots({ people }: { people: OutlinePerson[] | undefined }) {
  if (!people?.length) return null;
  const shown = people.length > MAX_DOTS ? people.slice(0, MAX_DOTS - 1) : people;
  const more = people.length - shown.length;
  return (
    <span className="flex shrink-0 items-center gap-0.5" title={people.map((p) => p.name).join(", ")} data-outline-presence="">
      {shown.map((p) => (
        <span key={p.userId} className="h-1.5 w-1.5 rounded-full ring-1 ring-black/40" style={{ background: peerColor(p.userId) }} />
      ))}
      {more > 0 && <span className="font-mono text-[9px] leading-none text-muted-foreground/70">+{more}</span>}
    </span>
  );
}

interface Leaf {
  objId: string;
  label: string;
  muted?: boolean;
}

interface Group {
  key: string;
  label: string;
  icon: typeof Zap;
  leaves: Leaf[];
  /** A group that is itself one thing on the board (the card's 对话记忆):
   *  its row picks it, and it lists nothing under it. */
  objId?: string;
}

/**
 * `query` given: the tree is the board search's list (the canvas toolbar
 * holds the one search box), so it draws no box of its own. Empty, it is the
 * outline; typed into, the matches with where the words were found.
 * `onPick` runs after a row is chosen, so the list that holds it can close.
 * `activeId`: the thing the board has selected, marked where it is listed
 * (the docked 清单 stays open beside the board).
 */
export function StageTree({ query: outerQuery, onPick, activeId }: { query?: string; onPick?: () => void; activeId?: string | null } = {}) {
  const { t } = useTranslation("editor");
  const world = useEditorStore(s => s.worldDraft);
  const entries = useEditorStore((s) => s.worldDraft.entries);
  const variables = useEditorStore((s) => s.worldDraft.variables);
  const reactions = useEditorStore((s) => s.worldDraft.reactions);
  const audioTracks = useEditorStore((s) => s.worldDraft.audioTracks);
  const worldbooks = useEditorStore((s) => s.worldDraft.worldbooks);
  const rootComponent = useEditorStore((s) => s.worldDraft.rootComponent);
  const cardName = useEditorStore((s) => s.worldDraft.name);

  const { data: session } = useSession();
  // Only what people have selected, not where their pointers are: a pointer
  // moving a dozen times a second would otherwise redraw the whole outline.
  const selections = useCollabStore((s) => Object.entries(s.cursors)
    .filter(([, c]) => c.sel)
    .map(([id, c]) => `${id}|${c.userId}|${c.sel}`)
    .sort()
    .join(" "));

  const [ownQuery, setQuery] = useState("");
  const query = outerQuery ?? ownQuery;
  const [closed, setClosed] = useState<Set<string>>(() => new Set(["presets"]));

  const groups = useMemo<Group[]>(() => {
    const sorted = entries.slice().sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    const greetings = sorted.filter((e) => e.role === "greeting");
    // The platform's own presets (虚构模式, 思维链绕过…) are not the creator's
    // writing: listed first under the card's settings they read as a to-do.
    const lore = sorted.filter((e) => e.role !== "greeting" && !e.presetId);
    const presets = sorted.filter((e) => e.role !== "greeting" && e.presetId);
    // The board's lore sections, in the board's order and by its names (the
    // full editor's): 每次都给 AI / 示例对话 / 对话记忆 / 提到时才给 AI / 放在最后.
    const bySection = new Map<LoreSection, Leaf[]>(LORE_SECTION_ORDER.map((section) => [section, []]));
    for (const e of lore) {
      bySection.get(isLoreSection(e.section) ? e.section : "system-presets")!.push({
        objId: `entry:${e.id}`,
        label: e.name || t("blueprint.nodes.emptyContent"),
        muted: !e.content?.trim(),
      });
    }
    const result: Group[] = [
      {
        key: "card",
        label: t("blueprint.blocks.card"),
        icon: Globe,
        leaves: [{ objId: "world:root", label: cardName || t("blueprint.blocks.card") }],
      },
      {
        key: "openings",
        label: t("blueprint.blocks.opening"),
        icon: MessageCircle,
        leaves: greetings.map((g) => ({ objId: `greeting:${g.id}`, label: g.name || "—", muted: !g.content?.trim() })),
      },
      ...LORE_SECTION_ORDER.flatMap((section): Group[] => {
        const group: Group = {
          key: `lore-${section}`,
          label: t(`entries.sections.${LORE_SECTION_LABEL[section]}` as never) as string,
          icon: BookOpen,
          leaves: bySection.get(section)!,
        };
        // The card's memory stands between the examples and the lore that
        // waits for its keywords, as it does on the board.
        return section === "chat-history"
          ? [{ key: "context", label: t("blueprint.blocks.context"), icon: Brain, leaves: [], objId: "block:context" }, group]
          : [group];
      }),
      {
        key: "presets",
        label: t("blueprint.tree.presets"),
        icon: BookOpen,
        leaves: presets.map((e) => ({ objId: `entry:${e.id}`, label: e.name || t("blueprint.nodes.emptyContent"), muted: true })),
      },
      {
        key: "modules",
        label: t("blueprint.addModule"),
        icon: Boxes,
        leaves: (worldbooks ?? []).map((w) => ({ objId: `module:${w.id}`, label: w.name || w.id })),
      },
      {
        key: "state",
        label: t("blueprint.blocks.state"),
        icon: VariableIcon,
        leaves: variables.map((v) => ({ objId: `var:${v.id}`, label: v.name })),
      },
      {
        key: "behaviors",
        label: t("blueprint.blocks.behavior"),
        icon: Zap,
        leaves: (reactions ?? []).map((r) => ({ objId: `reaction:${r.id}`, label: r.name })),
      },
      {
        key: "frontend",
        label: t("blueprint.blocks.frontend"),
        icon: LayoutTemplate,
        // "World Component" is the file's internal default name, not a title.
        leaves: rootComponent ? [{ objId: "frontend", label: rootComponent.name && rootComponent.name !== "World Component" ? rootComponent.name : t("blueprint.blocks.frontend") }] : [],
      },
      {
        key: "audio",
        label: t("blueprint.blocks.audio"),
        icon: Music,
        leaves: (audioTracks ?? []).map((a) => ({ objId: `audio:${a.id}`, label: a.name || a.id })),
      },
    ];
    // An empty station earns no tree row either — same rule as the board.
    return result.filter((g) => g.objId || g.leaves.length > 0);
  }, [entries, variables, reactions, audioTracks, worldbooks, rootComponent, cardName, t]);

  const presence = useMemo(
    () => outlinePresence(useCollabStore.getState().cursors, groups, session?.user?.id),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selections, groups, session?.user?.id],
  );
  /** An open group shows only whoever is on the whole block (their rows show
   *  the rest); a closed one shows everyone inside it. */
  const groupPeople = (g: Group, isClosed: boolean) => {
    const all = presence.get(groupRowId(g.key));
    if (isClosed || !all) return all;
    const onRows = new Set(g.leaves.flatMap((l) => presence.get(l.objId) ?? []).map((p) => p.userId));
    return all.filter((p) => !onRows.has(p.userId));
  };

  const q = query.trim().toLowerCase();
  const searchIndex = useMemo(() => indexWorldContent(world), [world]);
  const searchMatches = useMemo(() => new Map(searchWorldContent(searchIndex, query).map(result => [result.id, result])), [searchIndex, query]);
  const visible = q
    ? groups
        .map((g) => ({ ...g, leaves: g.leaves.filter((l) => searchMatches.has(l.objId)) }))
        .filter((g) => g.leaves.length > 0)
    : groups;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {outerQuery === undefined && <div className="shrink-0 px-2 pb-2">
        <div className="flex items-center gap-1.5 rounded-md bg-white/[0.04] px-2 py-1.5">
          <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground/50" />
          <input
            data-stage-tree-search=""
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("blueprint.tree.search")}
            className="min-w-0 flex-1 bg-transparent text-[12px] text-foreground placeholder:text-muted-foreground/40 focus:outline-none"
          />
        </div>
      </div>}
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {visible.map((g) => {
          const isClosed = !q && closed.has(g.key);
          const Icon = g.icon;
          if (g.objId) {
            const objId = g.objId;
            return (
              <button
                key={g.key}
                type="button"
                data-tree-leaf={objId}
                aria-current={objId === activeId || undefined}
                onClick={() => { focusOnCanvas(objId); onPick?.(); }}
                className={cn(
                  "flex w-full items-center gap-1.5 py-1.5 pl-[26px] pr-2 text-left transition-colors hover:bg-white/[0.04]",
                  objId === activeId && "bg-amber-400/[0.11] shadow-[inset_2px_0_0_#f0c674]",
                )}
              >
                <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground/70" />
                <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-foreground/85">{g.label}</span>
                <PresenceDots people={presence.get(objId)} />
              </button>
            );
          }
          return (
            <div key={g.key}>
              <button
                type="button"
                onClick={() =>
                  setClosed((prev) => {
                    const next = new Set(prev);
                    if (next.has(g.key)) next.delete(g.key);
                    else next.add(g.key);
                    return next;
                  })
                }
                className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left transition-colors hover:bg-white/[0.04]"
              >
                {isClosed ? (
                  <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground/50" />
                ) : (
                  <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground/50" />
                )}
                <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground/70" />
                <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-foreground/85">{g.label}</span>
                <PresenceDots people={groupPeople(g, isClosed)} />
                <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground/45">
                  {g.leaves.length}
                </span>
              </button>
              {!isClosed &&
                g.leaves.map((leaf) => (
                  <button
                    key={leaf.objId}
                    type="button"
                    data-tree-leaf={leaf.objId}
                    aria-current={leaf.objId === activeId || undefined}
                    title={t("blueprint.insp.openFull")}
                    onClick={() => { if (leaf.objId === "frontend") openEditorFor(leaf.objId); else focusOnCanvas(leaf.objId); onPick?.(); }}
                    onDoubleClick={() => { openEditorFor(leaf.objId); onPick?.(); }}
                    className={cn(
                      "flex w-full items-center gap-1.5 py-1 pl-[42px] pr-2 text-left transition-colors hover:bg-white/[0.06]",
                      leaf.muted ? "text-muted-foreground/45 italic" : "text-foreground/75",
                      leaf.objId === activeId && "bg-amber-400/[0.11] text-foreground shadow-[inset_2px_0_0_#f0c674]",
                    )}
                  >
                    <span className="min-w-0 flex-1 text-[12px]">
                      <span className="block truncate">{leaf.label}</span>
                      {q && <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">{searchMatches.get(leaf.objId)?.scope ?? t("blueprint.writing.sharedScope")}</span>}
                      {q && searchMatches.get(leaf.objId)?.excerpt && <span className="mt-1 line-clamp-2 text-[11px] leading-4 text-muted-foreground">{searchMatches.get(leaf.objId)?.excerpt}</span>}
                    </span>
                    <PresenceDots people={presence.get(leaf.objId)} />
                  </button>
                ))}
            </div>
          );
        })}
        {q && visible.length === 0 && <p className="px-3 py-2 text-[12px] text-muted-foreground">{t("blueprint.searchEmpty")}</p>}
      </div>
    </div>
  );
}
