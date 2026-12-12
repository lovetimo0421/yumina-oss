import { useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { Bell, Loader2, Megaphone, Pencil, Send, Star, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { FieldError } from "@/components/ui/field-error";
import { MAX_WORLD_UPDATE_CONTENT, MAX_WORLD_UPDATE_TITLE, type MaterialChangeReason } from "@yumina/shared";
import { UpdateNoteDraftButton } from "@/features/library/update-note-draft-button";
import {
  deleteWorldUpdate,
  fetchWorldUpdatePage,
  notifyPublishedWorldUpdate,
  saveWorldUpdate,
  type WorldUpdateItem,
} from "@/features/library/world-update-history-data";
import { useEditorStore } from "@/stores/editor";
import { syncHeldWorldUpdateNote, type HeldNote } from "./world-update-note";

const apiBase = import.meta.env.VITE_API_URL || "";

const REASON_KEYS: Record<MaterialChangeReason, { key: string; fallback: string }> = {
  entries: { key: "review.pendingEdit.reasonEntries", fallback: "Lorebook entries" },
  frontend: { key: "review.pendingEdit.reasonFrontend", fallback: "Frontend / custom UI" },
  ageRating: { key: "review.pendingEdit.reasonRating", fallback: "Content mode" },
  cover: { key: "review.pendingEdit.reasonCover", fallback: "Cover image" },
  illustration: { key: "review.pendingEdit.reasonIllustration", fallback: "Illustration style" },
};

const FIELD = "w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/60 focus:outline-none";

export function heldNoteFrom(pending: { updateTitle?: string | null; updateContent?: string | null; updateIsMajor?: boolean } | null | undefined): HeldNote {
  return {
    title: pending?.updateTitle ?? "",
    content: pending?.updateContent ?? "",
    isMajor: pending?.updateIsMajor === true,
  };
}

/** The notice being written: title, details, 帮我写 and the major flag. */
export function UpdateNoticeEditor({
  worldId,
  note,
  onChange,
  disabled,
}: {
  worldId: string;
  note: HeldNote;
  onChange: Dispatch<SetStateAction<HeldNote>>;
  disabled?: boolean;
}) {
  const { t } = useTranslation("editor");
  return (
    <div className="space-y-2">
      <input
        type="text"
        value={note.title}
        onChange={(e) => onChange((n) => ({ ...n, title: e.target.value }))}
        placeholder={t("updateNotify.placeholder")}
        aria-label={t("submitUpdate.titleLabel", { defaultValue: "Title" })}
        maxLength={MAX_WORLD_UPDATE_TITLE}
        disabled={disabled}
        className={cn(FIELD, "font-medium")}
      />
      <textarea
        value={note.content}
        onChange={(e) => onChange((n) => ({ ...n, content: e.target.value }))}
        placeholder={t("updateNotify.detailsPlaceholder")}
        aria-label={t("submitUpdate.contentLabel", { defaultValue: "Details (optional)" })}
        maxLength={MAX_WORLD_UPDATE_CONTENT}
        rows={4}
        disabled={disabled}
        className={cn(FIELD, "block resize-y leading-relaxed")}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <UpdateNoteDraftButton
          worldId={worldId}
          title={note.title}
          content={note.content}
          setTitle={(title) => onChange((n) => ({ ...n, title }))}
          setContent={(content) => onChange((n) => ({ ...n, content }))}
          disabled={disabled}
        />
        <button
          type="button"
          role="switch"
          aria-checked={note.isMajor}
          onClick={() => onChange((n) => ({ ...n, isMajor: !n.isMajor }))}
          disabled={disabled}
          className={cn(
            "studio-dlg-keep-line inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors disabled:opacity-50",
            note.isMajor ? "border-amber-300/50 text-amber-200" : "border-border text-muted-foreground hover:text-foreground",
          )}
        >
          <Star className={cn("h-3.5 w-3.5", note.isMajor && "fill-current")} aria-hidden="true" />
          {t("updateNotify.majorUpdate")}
        </button>
      </div>
    </div>
  );
}

/** A point on the update timeline: the dot, the line through it, then the content. */
function TimelineNode({ dot, line, children }: {
  dot: "new" | "major" | "plain" | "none";
  /** Which way the line runs from this node. */
  line: "down" | "through" | "up" | "none";
  children: ReactNode;
}) {
  return (
    <li className="relative grid grid-cols-[0.875rem_minmax(0,1fr)] gap-3">
      <div className="relative flex justify-center" aria-hidden="true">
        {line !== "none" && (
          <span className={cn(
            "absolute w-px bg-white/10",
            line === "down" && "bottom-0 top-3",
            line === "through" && "inset-y-0",
            line === "up" && "top-0 h-3",
          )} />
        )}
        {dot !== "none" && (
          <span className={cn(
            "relative mt-[5px] block h-2.5 w-2.5 rounded-full border",
            dot === "new" && "border-amber-300 bg-amber-300 shadow-[0_0_0_4px_rgba(217,173,92,0.18)]",
            dot === "major" && "border-amber-200/70 bg-amber-200/40",
            dot === "plain" && "border-white/25 bg-[#1d2030]",
          )} />
        )}
      </div>
      {/* The gap below sits inside the row, so the line runs on through it. */}
      <div className={cn("min-w-0", line !== "up" && line !== "none" && "pb-5")}>{children}</div>
    </li>
  );
}

/** One published notice: read, edit in place, or delete after a second tap. */
function PublishedUpdateRow({ worldId, item, last, onSaved, onDeleted }: {
  worldId: string;
  item: WorldUpdateItem;
  last: boolean;
  onSaved: (item: WorldUpdateItem) => void;
  onDeleted: (id: string) => void;
}) {
  const { t, i18n } = useTranslation("editor");
  const { t: tl } = useTranslation("library");
  const [mode, setMode] = useState<"view" | "edit" | "delete">("view");
  const [title, setTitle] = useState(item.title);
  const [content, setContent] = useState(item.content ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const date = new Date(item.createdAt);
  const locale = i18n.resolvedLanguage || i18n.language || undefined;

  const save = async () => {
    if (!title.trim()) return;
    setBusy(true);
    setError(null);
    try {
      onSaved(await saveWorldUpdate({ worldId, updateId: item.id, title: title.trim(), content: content.trim() || null }));
      notifyPublishedWorldUpdate();
      setMode("view");
    } catch {
      setError(t("submitUpdate.saveFailed", { defaultValue: "Couldn't save. Try again." }));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await deleteWorldUpdate({ worldId, updateId: item.id });
      notifyPublishedWorldUpdate();
      onDeleted(item.id);
    } catch {
      setError(t("submitUpdate.deleteFailed", { defaultValue: "Couldn't delete. Try again." }));
      setBusy(false);
    }
  };

  return (
    <TimelineNode dot={item.isMajor ? "major" : "plain"} line={last ? "up" : "through"}>
      {mode === "edit" ? (
        <div className="space-y-2">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={MAX_WORLD_UPDATE_TITLE}
            aria-label={t("submitUpdate.titleLabel", { defaultValue: "Title" })}
            disabled={busy}
            className={cn(FIELD, "font-medium")}
          />
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            maxLength={MAX_WORLD_UPDATE_CONTENT}
            rows={3}
            aria-label={t("submitUpdate.contentLabel", { defaultValue: "Details (optional)" })}
            disabled={busy}
            className={cn(FIELD, "block resize-y leading-relaxed")}
          />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => { setMode("view"); setTitle(item.title); setContent(item.content ?? ""); setError(null); }} disabled={busy}
              className="studio-dlg-ghost rounded-lg px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground">
              {t("submitUpdate.cancel", { defaultValue: "Cancel" })}
            </button>
            <button type="button" onClick={() => void save()} disabled={busy || !title.trim()}
              className="studio-dlg-quiet inline-flex items-center gap-1.5 rounded-lg bg-white/[0.08] px-3 py-1.5 text-xs font-medium text-foreground hover:bg-white/[0.12] disabled:opacity-50">
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {t("submitUpdate.save", { defaultValue: "Save" })}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="flex items-start gap-2">
            <p className="min-w-0 flex-1 break-words text-sm font-medium leading-5 text-foreground">
              {item.title}
              {item.isMajor && <span className="ml-2 inline-block rounded-full border border-amber-200/20 px-2 align-[1px] text-[11px] font-normal leading-[18px] text-amber-200/80">{tl("detail.majorUpdate")}</span>}
            </p>
            {!Number.isNaN(date.getTime()) && (
              <time dateTime={date.toISOString()} className="shrink-0 pt-px text-xs text-muted-foreground">
                {new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(date)}
              </time>
            )}
            {mode === "view" && (
              <div className="-my-1.5 -mr-1.5 flex shrink-0 items-center">
                <button type="button" onClick={() => setMode("edit")} aria-label={t("submitUpdate.edit", { defaultValue: "Edit" })} title={t("submitUpdate.edit", { defaultValue: "Edit" })}
                  className="studio-dlg-ghost inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground">
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button type="button" onClick={() => setMode("delete")} aria-label={t("submitUpdate.delete", { defaultValue: "Delete" })} title={t("submitUpdate.delete", { defaultValue: "Delete" })}
                  className="studio-dlg-ghost inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:text-red-300">
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
          {item.content && (
            <p className="mt-1 line-clamp-3 whitespace-pre-line break-words text-xs leading-relaxed text-muted-foreground">{item.content}</p>
          )}
          {mode === "delete" && (
            <div className="mt-2 flex items-center gap-1 rounded-lg bg-red-500/[0.06] py-1.5 pl-3 pr-1.5">
              <span className="mr-auto min-w-0 text-xs text-red-200/90">{t("submitUpdate.deleteAsk", { defaultValue: "Delete this notice?" })}</span>
              <button type="button" onClick={() => setMode("view")} disabled={busy}
                className="studio-dlg-ghost rounded-lg px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground">
                {t("submitUpdate.cancel", { defaultValue: "Cancel" })}
              </button>
              <button type="button" onClick={() => void remove()} disabled={busy}
                className="studio-dlg-danger inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-red-300 hover:bg-red-500/10">
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t("submitUpdate.delete", { defaultValue: "Delete" })}
              </button>
            </div>
          )}
        </>
      )}
      <FieldError id={`update-row-error-${item.id}`} message={error} />
    </TimelineNode>
  );
}

/**
 * The card's update timeline: the notice being written at its head (with who
 * gets it), then the ones already published, newest first, each editable or
 * deletable in place.
 */
export function UpdateNoticeTimeline({
  worldId,
  note,
  onChange,
  disabled,
}: {
  worldId: string;
  note: HeldNote;
  onChange: Dispatch<SetStateAction<HeldNote>>;
  disabled?: boolean;
}) {
  const { t } = useTranslation("editor");
  const [items, setItems] = useState<WorldUpdateItem[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setItems(null);
    setFailed(false);
    fetchWorldUpdatePage({ worldId, offset: 0, signal: controller.signal })
      .then((page) => setItems(page.items))
      .catch(() => { if (!controller.signal.aborted) { setFailed(true); setItems([]); } });
    return () => controller.abort();
  }, [worldId]);

  const hasPast = items === null || items.length > 0;

  return (
    <ol>
      <TimelineNode dot="new" line={hasPast ? "down" : "none"}>
        <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <p className="text-sm font-semibold text-foreground">{t("submitUpdate.thisOne", { defaultValue: "This update" })}</p>
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Bell className="h-3 w-3 shrink-0" aria-hidden="true" />
            {t("submitUpdate.whoGetsIt", { defaultValue: "Once approved, everyone who played or saved this card is notified." })}
          </p>
        </div>
        <UpdateNoticeEditor worldId={worldId} note={note} onChange={onChange} disabled={disabled} />
      </TimelineNode>

      {items === null ? (
        <TimelineNode dot="plain" line="up">
          <div className="space-y-1.5 pt-0.5" aria-hidden="true">
            <div className="h-3.5 w-2/5 animate-pulse rounded bg-white/[0.06]" />
            <div className="h-3 w-3/5 animate-pulse rounded bg-white/[0.04]" />
          </div>
        </TimelineNode>
      ) : items.length > 0 ? (
        <>
          <TimelineNode dot="none" line="through">
            <h3 className="-mt-0.5 flex items-baseline gap-2 text-xs font-medium text-muted-foreground">
              {t("submitUpdate.published", { defaultValue: "Published notices" })}
              <span className="text-muted-foreground/60">{items.length}</span>
            </h3>
          </TimelineNode>
          {items.map((item, index) => (
            <PublishedUpdateRow
              key={item.id}
              worldId={worldId}
              item={item}
              last={index === items.length - 1}
              onSaved={(saved) => setItems((list) => list?.map((x) => (x.id === saved.id ? saved : x)) ?? list)}
              onDeleted={(id) => setItems((list) => list?.filter((x) => x.id !== id) ?? list)}
            />
          ))}
        </>
      ) : failed ? (
        <p className="mt-3 pl-[1.625rem] text-xs text-muted-foreground">{t("submitUpdate.loadFailed", { defaultValue: "Couldn't load past notices." })}</p>
      ) : null}
    </ol>
  );
}

/**
 * 「写公告再提交」: the update notice for players, written next to the ones
 * the card already published (which can be edited or deleted here), then the
 * changes go to review with it. The notice is saved onto the held edit before
 * it enters the queue, so the reviewer sees it too; players get it on approval.
 */
export function SubmitUpdateDialog({
  worldId,
  worldName,
  onClose,
}: {
  worldId: string;
  worldName: string;
  onClose: () => void;
}) {
  const { t } = useTranslation("editor");
  const pendingEdit = useEditorStore((s) => s.pendingEdit);
  const cover = useEditorStore((s) => s.worldDraft.avatar);
  const submitPendingEdit = useEditorStore((s) => s.submitPendingEdit);
  const [initial] = useState<HeldNote>(() => heldNoteFrom(pendingEdit));
  const [note, setNote] = useState<HeldNote>(initial);
  const [busy, setBusy] = useState<null | "notice" | "skip">(null);
  const [error, setError] = useState<string | null>(null);
  const [coverBroken, setCoverBroken] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const reasons = (pendingEdit?.reasons ?? [])
    .map((r) => t(REASON_KEYS[r]?.key ?? "", { defaultValue: REASON_KEYS[r]?.fallback ?? r }));

  // With the notice, or without one (跳过): a note left over from before is
  // taken off in the second case, so 跳过 never sends an old notice.
  const submit = async (withNotice: boolean) => {
    setBusy(withNotice ? "notice" : "skip");
    setError(null);
    try {
      try {
        const after = withNotice ? note : { title: "", content: "", isMajor: false };
        await syncHeldWorldUpdateNote({ worldId, before: initial, after, apiBase });
      } catch {
        setError(t("updateNotify.failed"));
        return;
      }
      if (await submitPendingEdit()) onClose();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-end justify-center sm:items-center">
      <div className="absolute inset-0 modal-backdrop" onClick={() => { if (!busy) onClose(); }} />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="submit-update-title"
        className="studio-dlg relative flex max-h-[94dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-border bg-card shadow-2xl animate-in fade-in zoom-in-95 duration-200 sm:mx-4 sm:max-h-[88vh] sm:max-w-xl sm:rounded-2xl"
      >
        <header className="flex items-center gap-3.5 border-b border-white/[0.06] px-5 py-4 sm:px-6">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white/[0.06]">
            {cover && !coverBroken
              ? <img src={cover} alt="" className="h-full w-full object-cover" onError={() => setCoverBroken(true)} />
              : <Megaphone className="h-5 w-5 text-muted-foreground" aria-hidden="true" />}
          </div>
          <div className="min-w-0 flex-1">
            <h2 id="submit-update-title" className="studio-dlg-title text-lg font-semibold leading-tight text-foreground">
              {t("submitUpdate.title", { defaultValue: "Update notice" })}
            </h2>
            <p className="mt-0.5 truncate text-sm text-muted-foreground">
              {worldName}
              {reasons.length > 0 && <span className="text-muted-foreground/70">{" · "}{t("review.pendingEdit.changedLabel", { defaultValue: "Changed: {{list}}", list: reasons.join(t("review.pendingEdit.reasonSeparator", { defaultValue: ", " })) })}</span>}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={!!busy}
            aria-label={t("submitUpdate.close", { defaultValue: "Close" })}
            className="studio-dlg-close -mr-1.5 self-start rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6">
          <UpdateNoticeTimeline worldId={worldId} note={note} onChange={setNote} disabled={!!busy} />
          <FieldError id="submit-update-error" message={error} />
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] px-5 py-3.5 sm:px-6">
          <button
            type="button"
            onClick={() => void submit(false)}
            disabled={!!busy}
            className="studio-dlg-quiet inline-flex h-10 items-center gap-2 rounded-lg bg-white/[0.06] px-4 text-sm font-medium text-foreground/85 transition-colors hover:bg-white/[0.1] disabled:opacity-50"
          >
            {busy === "skip" && <Loader2 className="h-4 w-4 animate-spin" />}
            {t("submitUpdate.skip", { defaultValue: "Skip, just submit" })}
          </button>
          <button
            type="button"
            onClick={() => void submit(true)}
            disabled={!!busy || !note.title.trim()}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
          >
            {busy === "notice" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            {t("submitUpdate.submitWithNotice", { defaultValue: "Submit with notice" })}
          </button>
        </footer>
      </div>
    </div>
  );
}
