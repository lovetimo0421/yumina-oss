import type { ReactNode } from "react";
import { Lock } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Stands where a part of a copied card would be edited, when the original
 * author kept that part to themselves (WorldEntry.sealed and friends): the
 * same dashed, locked look as a kept entry's row.
 */
export function SealedNote({ text, hint, children, className }: { text: string; hint?: string; children?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex items-start gap-2 rounded-lg border border-dashed border-border/60 px-3 py-2.5 text-sm text-muted-foreground/80", className)}>
      <Lock aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <p>{text}</p>
        {hint && <p className="mt-0.5 text-xs text-muted-foreground/60">{hint}</p>}
        {children}
      </div>
    </div>
  );
}
