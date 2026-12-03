import { useTranslation } from "react-i18next";
import { BookOpen, Boxes, LayoutGrid, MessageCircle, Music, Smartphone, Sparkles, Variable, X, Zap, type LucideIcon } from "lucide-react";
import { useAiFocus, type AiFocusKind } from "../lib/ai-focus";

const FOCUS_ICON: Record<AiFocusKind, LucideIcon> = {
  entry: BookOpen,
  greeting: MessageCircle,
  variable: Variable,
  rule: Zap,
  audio: Music,
  module: Boxes,
  world: Sparkles,
  block: LayoutGrid,
  frontend: Smartphone,
};

/**
 * Above the composer: what the assistant is pointed at. Picked on the canvas,
 * taken away here; nothing shows until something is picked.
 */

export function AiFocusChips() {
  const { t } = useTranslation("editor");
  const items = useAiFocus((s) => s.items);
  const remove = useAiFocus((s) => s.remove);
  const clear = useAiFocus((s) => s.clear);
  if (items.length === 0) return null;
  return (
    <div className="contents" data-ai-focus-chips>
      {items.map((item) => {
        const Icon = FOCUS_ICON[item.kind];
        return (
          <span key={item.id} className="sa-chip !max-w-[200px]">
            <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 truncate text-[var(--studio-ink)]">{item.title}</span>
            <button type="button" onClick={() => remove(item.id)} title={t("studio.focus.remove")} aria-label={t("studio.focus.remove")}
              className="sa-chip-x">
              <X className="h-3 w-3" />
            </button>
          </span>
        );
      })}
      {items.length > 1 && (
        <button type="button" onClick={clear} className="sa-line">
          {t("studio.focus.clear")}
        </button>
      )}
    </div>
  );
}
