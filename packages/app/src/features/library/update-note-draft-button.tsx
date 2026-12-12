import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, Sparkles, Undo2 } from "lucide-react";

const apiBase = import.meta.env?.VITE_API_URL || "";

type DraftError = "noChanges" | "noBaseline" | "tooMany" | "failed";

/** Asks the server for a first draft of the update note, written from what changed. */
export async function requestUpdateNoteDraft(worldId: string, lang: string, signal?: AbortSignal) {
  const response = await fetch(`${apiBase}/api/worlds/${encodeURIComponent(worldId)}/updates/draft`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lang }),
    signal,
  });
  const body = await response.json().catch(() => null) as { data?: { title?: string; content?: string }; code?: string } | null;
  if (response.ok && body?.data) return { ok: true as const, title: body.data.title ?? "", content: body.data.content ?? "" };
  const error: DraftError = response.status === 429 ? "tooMany"
    : body?.code === "NO_CHANGES" ? "noChanges"
      : body?.code === "NO_BASELINE" ? "noBaseline"
        : "failed";
  return { ok: false as const, error };
}

interface Props {
  worldId: string;
  title: string;
  content: string;
  setTitle: (title: string) => void;
  setContent: (content: string) => void;
  disabled?: boolean;
}

/**
 * 「起草更新说明」: fills the note with a draft the creator then edits. Only
 * on request; keeps a title they already typed, and can put back what the
 * box held before.
 */
export function UpdateNoteDraftButton({ worldId, title, content, setTitle, setContent, disabled }: Props) {
  const { t, i18n } = useTranslation();
  const [drafting, setDrafting] = useState(false);
  const [error, setError] = useState<DraftError | null>(null);
  const [before, setBefore] = useState<{ title: string; content: string } | null>(null);
  const requestRef = useRef<AbortController | null>(null);

  useEffect(() => () => requestRef.current?.abort(), []);

  const draft = async () => {
    if (requestRef.current) return;
    const controller = new AbortController();
    requestRef.current = controller;
    setDrafting(true);
    setError(null);
    try {
      const result = await requestUpdateNoteDraft(worldId, i18n.language, controller.signal);
      if (controller.signal.aborted) return;
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setBefore({ title, content });
      if (!title.trim() && result.title) setTitle(result.title);
      setContent(result.content);
    } catch {
      if (!controller.signal.aborted) setError("failed");
    } finally {
      if (!controller.signal.aborted) {
        requestRef.current = null;
        setDrafting(false);
      }
    }
  };

  const undo = () => {
    if (!before) return;
    setTitle(before.title);
    setContent(before.content);
    setBefore(null);
  };

  return (
    <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
      {error && (
        <span role="status" className={`mr-auto text-xs ${error === "failed" || error === "tooMany" ? "text-destructive" : "text-muted-foreground"}`}>
          {t(`updateDraft.${error}`)}
        </span>
      )}
      {before && !drafting && (
        <button type="button" onClick={undo} disabled={disabled} className="inline-flex min-h-8 items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50">
          <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
          {t("updateDraft.undo")}
        </button>
      )}
      <button
        type="button"
        onClick={() => void draft()}
        disabled={disabled || drafting}
        aria-busy={drafting}
        className="inline-flex min-h-8 items-center gap-1 text-xs font-medium text-primary transition-colors hover:text-primary/80 disabled:opacity-50"
      >
        {drafting ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
        {t(drafting ? "updateDraft.working" : before ? "updateDraft.again" : "updateDraft.button")}
      </button>
    </div>
  );
}
