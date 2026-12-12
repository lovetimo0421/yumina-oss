import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { feedback } from "@/lib/feedback";
import i18n from "@/lib/i18n";
import { clearSessionPickerCache } from "@/lib/session-picker-cache";

const apiBase = import.meta.env?.VITE_API_URL || "";

/** One delete the player can still undo (GET /api/sessions/trash, server lib/session-trash.ts). */
type DeletedBatch = {
  id: string;
  worldId: string;
  worldName: string;
  thumbnailUrl: string | null;
  saves: number;
  messages: number;
  names: string[];
  fromLibrary: boolean;
  /** One of the player's own projects, deleted whole: it comes back with every save on it. */
  card?: boolean;
  deletedAt: string;
  expiresAt: string;
};

/** Puts deletes back. Refreshes the library and the save lists when anything came back. */
export async function restoreDeleted(batchIds: string[]): Promise<boolean> {
  let ok = true;
  for (const id of batchIds) {
    const res = await fetch(`${apiBase}/api/sessions/trash/${encodeURIComponent(id)}/restore`, {
      method: "POST",
      credentials: "include",
    }).catch(() => null);
    if (!res?.ok) ok = false;
  }
  clearSessionPickerCache();
  // Loaded on use: the save picker imports this file, and the library store brings analytics with it.
  void import("@/stores/library").then(({ useLibraryStore }) => useLibraryStore.getState().refreshLibrary());
  // A project of the player's own came back: My Projects lists it again.
  if (batchIds.some((id) => id.startsWith("card:"))) {
    void import("@/stores/worlds").then(({ useWorldsStore }) => useWorldsStore.getState().invalidate());
  }
  return ok;
}

/** The toast right after a delete: Undo puts it back. */
export function offerUndo(text: string, batchIds: (string | null | undefined)[], onRestored?: () => void) {
  const ids = batchIds.filter((id): id is string => !!id);
  if (!ids.length) return;
  feedback.undo(text, () => {
    void restoreDeleted(ids).then((ok) => {
      if (ok) onRestored?.();
      else feedback.error(i18n.t("common:recentlyDeleted.restoreFailed"));
    });
  });
}

function hoursLeft(expiresAt: string): number {
  return Math.max(1, Math.ceil((Date.parse(expiresAt) - Date.now()) / 3_600_000));
}

/** A quiet link under the games list; the list of deletes opens in a dialog. */
export function RecentlyDeleted() {
  const { t } = useTranslation(["library", "common"]);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<DeletedBatch[] | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setItems(null);
    fetch(`${apiBase}/api/sessions/trash`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : { data: [] }))
      .then((d) => { if (live) setItems(Array.isArray(d?.data) ? d.data : []); })
      .catch(() => { if (live) setItems([]); });
    return () => { live = false; };
  }, [open]);

  const restore = async (item: DeletedBatch) => {
    setRestoring(item.id);
    const ok = await restoreDeleted([item.id]);
    setRestoring(null);
    if (!ok) {
      feedback.error(t("common:recentlyDeleted.restoreFailed"));
      return;
    }
    setItems((list) => (list ?? []).filter((i) => i.id !== item.id));
    feedback.notice(t("recentlyDeleted.restored", { name: item.worldName }));
  };

  return (
    <>
      <div className="flex justify-center pb-10">
        <button
          type="button"
          data-recently-deleted
          onClick={() => setOpen(true)}
          className="text-xs text-muted-foreground/60 underline-offset-4 transition-colors hover:text-muted-foreground hover:underline"
        >
          {t("recentlyDeleted.link")}
        </button>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader className="pr-10">
            <DialogTitle>{t("recentlyDeleted.title")}</DialogTitle>
            <DialogDescription>{t("recentlyDeleted.description")}</DialogDescription>
          </DialogHeader>
          {items === null ? (
            <div className="flex justify-center py-8 text-muted-foreground"><Loader2 size={18} className="animate-spin" /></div>
          ) : items.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">{t("recentlyDeleted.empty")}</p>
          ) : (
            <ul className="-mx-1 max-h-[60vh] space-y-1 overflow-y-auto">
              {items.map((item) => (
                <li key={item.id} data-deleted-batch={item.id} className="flex items-center gap-3 rounded-lg px-1 py-2">
                  <div className="h-12 w-12 shrink-0 overflow-hidden rounded-md bg-white/5">
                    {item.thumbnailUrl && <img src={item.thumbnailUrl} alt="" className="h-full w-full object-cover" loading="lazy" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-foreground">{item.worldName}</p>
                    {/* Wraps between its parts on a phone, so the time left is never cut off. Each part
                        carries its dot in its left padding, and the row is pulled left by that much under
                        a clip: a part that starts a line shows no dot. */}
                    <p className="overflow-hidden text-xs text-muted-foreground">
                      <span className="-ml-3 flex flex-wrap">
                      {[
                        item.card ? t("recentlyDeleted.project") : null,
                        item.saves > 0
                          ? t("recentlyDeleted.saves", { count: item.saves, messages: item.messages })
                          : t("recentlyDeleted.libraryOnly"),
                        t("recentlyDeleted.hoursLeft", { count: hoursLeft(item.expiresAt) }),
                      ]
                        .filter((part): part is string => !!part)
                        .map((part) => (
                          <span
                            key={part}
                            className="relative whitespace-nowrap pl-3 before:absolute before:left-0 before:w-3 before:text-center before:content-['·']"
                          >
                            {part}
                          </span>
                        ))}
                      </span>
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={restoring !== null}
                    onClick={() => void restore(item)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-white/15 px-3 py-1.5 text-xs font-semibold text-foreground transition-colors hover:bg-white/10 disabled:opacity-50"
                  >
                    {restoring === item.id && <Loader2 size={12} className="animate-spin" />}
                    {t("recentlyDeleted.restore")}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
