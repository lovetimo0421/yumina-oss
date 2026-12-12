import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useTranslation } from "react-i18next";

/**
 * A `library-card-grid` that shows its first `rows` rows and a button for the
 * rest. The grid is `auto-fill`, so the column count is read from the rendered
 * tracks rather than guessed from breakpoints.
 */
export function CollapsibleCardGrid<T>({
  items,
  renderItem,
  open,
  onOpenChange,
  forceOpen = false,
  rows = 2,
}: {
  items: T[];
  renderItem: (item: T) => ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Searching or selecting: every card shows and the button goes away. */
  forceOpen?: boolean;
  rows?: number;
}) {
  const { t } = useTranslation("library");
  const gridRef = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(0);

  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const measure = () => {
      const tracks = getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length;
      setColumns(Math.max(1, tracks));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    return () => observer.disconnect();
  }, []);

  // Before the first measure, a generous guess; the layout effect corrects it before paint.
  const limit = (columns || 6) * rows;
  const expanded = open || forceOpen;
  const visible = expanded ? items : items.slice(0, limit);
  const collapsible = !forceOpen && items.length > limit;

  return (
    <>
      <div ref={gridRef} className="library-card-grid">
        {visible.map(renderItem)}
      </div>
      {collapsible && (
        <button
          type="button"
          onClick={() => {
            if (open) {
              // Collapsing from far down the list would leave the reader in the
              // next section; bring this one's heading back into view.
              const section = gridRef.current?.parentElement ?? gridRef.current;
              const top = gridRef.current?.getBoundingClientRect().top ?? 0;
              if (top < 0) section?.scrollIntoView({ block: "start", behavior: "smooth" });
            }
            onOpenChange(!open);
          }}
          aria-expanded={open}
          className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg border border-border/60 py-2 text-sm font-medium text-muted-foreground transition-colors hover:border-border hover:bg-white/[0.04] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          {open ? <ChevronUp aria-hidden="true" className="h-4 w-4" /> : <ChevronDown aria-hidden="true" className="h-4 w-4" />}
          {open ? t("detail.showLess") : t("detail.showMore")}
          {!open && <span className="text-muted-foreground/60">({items.length - limit})</span>}
        </button>
      )}
    </>
  );
}
