import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Search } from "lucide-react";
import { ENTRY_LINK_KINDS, entryLinksOf, type EntryLinkKind, type WorldEntry } from "@yumina/engine";
import { useEditorStore } from "@/stores/editor";
import { cn } from "@/lib/utils";
import { LINK_COLOR } from "./style";
import { LINK_HINT_KEY, LINK_KIND_KEY } from "./link-bar";

/** The entries one entry can be linked to: every other lore entry, by name. */
export function linkCandidates(entries: readonly WorldEntry[], fromId: string, query: string): WorldEntry[] {
  const q = query.trim().toLowerCase();
  return entries.filter((e) =>
    e.id !== fromId && e.role !== "greeting" && !e.sealed &&
    (!q || (e.name || "").toLowerCase().includes(q) || e.content.toLowerCase().includes(q)),
  );
}

/**
 * 连到… — link one entry to another without drawing: pick what the link
 * means, then the entry. The same picker serves the canvas (a row's menu, a
 * wire let go on empty board, a phone) and the full editor's 关联.
 */
export function LinkPicker({ fromId, onPick, onClose, className }: {
  fromId: string;
  onPick: (toId: string, kind: EntryLinkKind) => void;
  onClose: () => void;
  className?: string;
}) {
  const { t } = useTranslation("editor");
  const entries = useEditorStore((s) => s.worldDraft.entries);
  const [kind, setKind] = useState<EntryLinkKind>("depends");
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { inputRef.current?.focus({ preventScroll: true }); }, []);
  const from = entries.find((e) => e.id === fromId);
  const existing = useMemo(() => new Map((from ? entryLinksOf(from) : []).map((l) => [l.to, l.kind])), [from]);
  const list = useMemo(() => linkCandidates(entries, fromId, query).slice(0, 200), [entries, fromId, query]);
  return (
    <div
      data-link-picker={fromId}
      className={cn("flex w-[300px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-xl border shadow-xl", className)}
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}
    >
      <div className="flex gap-1 p-1.5" role="radiogroup" aria-label={t("blueprint.link.section")}>
        {ENTRY_LINK_KINDS.map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={k === kind}
            onClick={() => setKind(k)}
            className={cn(
              "h-7 flex-1 whitespace-nowrap rounded-lg px-2 text-[12px] font-semibold transition-colors",
              k === kind ? "bg-white/[0.08] text-foreground" : "text-muted-foreground hover:bg-white/[0.04] hover:text-foreground",
            )}
            style={k === kind ? { color: LINK_COLOR[k], boxShadow: `inset 0 0 0 1px ${LINK_COLOR[k]}55` } : undefined}
          >
            {t(LINK_KIND_KEY[k])}
          </button>
        ))}
      </div>
      <p data-link-hint className="px-3 pb-1.5 text-[11px] leading-4 text-muted-foreground">{t(LINK_HINT_KEY[kind])}</p>
      <div className="relative border-t border-white/[0.07]">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && list[0]) { e.preventDefault(); onPick(list[0].id, kind); } }}
          placeholder={t("blueprint.link.pick")}
          aria-label={t("blueprint.link.pick")}
          className="h-9 w-full bg-transparent pl-8 pr-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none"
        />
      </div>
      <ul className="max-h-[min(320px,50vh)] overflow-y-auto overscroll-contain border-t border-white/[0.07] py-1">
        {list.map((e) => {
          const has = existing.get(e.id);
          return (
            <li key={e.id}>
              <button
                type="button"
                data-link-target={e.id}
                onClick={() => onPick(e.id, kind)}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
              >
                <span className="min-w-0 flex-1 truncate">{e.name || e.id}</span>
                {has && <span className="shrink-0 text-[10px] font-semibold" style={{ color: LINK_COLOR[has] }}>{t(LINK_KIND_KEY[has])}</span>}
              </button>
            </li>
          );
        })}
        {list.length === 0 && <li className="px-3 py-2 text-xs text-muted-foreground">{t("blueprint.searchEmpty")}</li>}
      </ul>
    </div>
  );
}
