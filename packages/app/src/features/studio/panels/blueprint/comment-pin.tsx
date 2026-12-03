import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "@xyflow/react";
import { useTranslation } from "react-i18next";
import { ArrowUp, Check, Trash2, X } from "lucide-react";
import type { GraphLayout, NoteAuthor } from "@yumina/engine";
import { cn } from "@/lib/utils";
import { resolveImageUrl } from "@/lib/asset-url";
import { useEditorStore } from "@/stores/editor";
import { collabApi } from "@/features/collab/collab-api";
import { peerColor, useCollabStore } from "@/features/collab/collab-store";
import {
  COMMENT_PIN, insertMention, makeReply, matchPeople, mentionQueryAt, mentionsInText, shortAgo, splitMentions,
  type MentionPerson,
} from "../../lib/comment-note";

type Note = NonNullable<GraphLayout["notes"]>[number];

/** Who is on each card, fetched once per card while a comment is open. */
const peopleCache = new Map<string, { version: number; people: MentionPerson[] }>();

/** The card's creator and everyone who accepted an invite: who @ can name. */
function useCardPeople(worldId: string | null, enabled: boolean): MentionPerson[] {
  const accessVersion = useCollabStore((s) => s.accessVersion);
  const [people, setPeople] = useState<MentionPerson[]>(() => (worldId ? peopleCache.get(worldId)?.people ?? [] : []));
  useEffect(() => {
    if (!enabled || !worldId) return;
    const cached = peopleCache.get(worldId);
    if (cached && cached.version === accessVersion) { setPeople(cached.people); return; }
    let live = true;
    collabApi.list(worldId).then((list) => {
      const found: MentionPerson[] = [
        ...(list.owner ? [{ id: list.owner.id, name: list.owner.name, username: list.owner.username, image: list.owner.image }] : []),
        ...list.collaborators.filter((c) => c.status === "accepted").map((c) => ({ id: c.userId, name: c.name, username: c.username, image: c.image })),
      ];
      peopleCache.set(worldId, { version: accessVersion, people: found });
      if (live) setPeople(found);
    }).catch(() => { /* no list: @ simply offers no one */ });
    return () => { live = false; };
  }, [worldId, enabled, accessVersion]);
  return people;
}

function Face({ author, size }: { author: NoteAuthor | undefined; size: number }) {
  const name = author?.name || "?";
  // A picture that will not load (a removed avatar) falls back to the initial.
  const [broken, setBroken] = useState(false);
  return author?.image && !broken ? (
    // Profiles store a storage key, not an address.
    <img src={resolveImageUrl(author.image)} alt="" onError={() => setBroken(true)} className="shrink-0 rounded-full object-cover" style={{ width: size, height: size }} />
  ) : (
    <span
      className="flex shrink-0 items-center justify-center rounded-full font-semibold text-white"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.45), background: author ? peerColor(author.id) : "#52525b" }}
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

function Said({ author, at, text, names, lang }: { author: NoteAuthor | undefined; at?: string; text: string; names: string[]; lang: string }) {
  return (
    <div className="flex gap-2 px-3 py-2">
      <Face author={author} size={20} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-1.5">
          <span className="truncate text-[12px] font-semibold text-foreground/90">{author?.name ?? "?"}</span>
          <span className="shrink-0 text-[10px] text-muted-foreground/60">{shortAgo(at, lang)}</span>
        </div>
        <p className="whitespace-pre-wrap break-words text-[12px] leading-[18px] text-foreground/80">
          {splitMentions(text, names).map((part, i) => (
            part.mention ? <span key={i} className="font-medium text-sky-300">{part.text}</span> : <span key={i}>{part.text}</span>
          ))}
        </p>
      </div>
    </div>
  );
}

/**
 * A comment on the board, Figma style: a round pin with the writer's face
 * beside what it is stuck to, and, open, the thread under it: the comment,
 * the replies, a box to answer in (with @ to call someone on the card), and
 * resolve. The pin is carried like a note (the layer gives it `onDragStart`,
 * which opens it on a tap).
 */
export function CommentPin({
  note, me, readOnly, open, onDragStart, onClose, onSave, onRemove,
}: {
  note: Note;
  me: NoteAuthor | null;
  readOnly: boolean;
  open: boolean;
  onDragStart: (event: React.PointerEvent<HTMLElement>) => void;
  onClose: () => void;
  onSave: (patch: Partial<Note>) => void;
  onRemove: () => void;
}) {
  const { t, i18n } = useTranslation("editor");
  const worldId = useEditorStore((s) => s.serverWorldId);
  const isOwner = useEditorStore((s) => s.access?.role === "owner" || !s.access);
  const draft = !note.text.trim();
  const people = useCardPeople(worldId, open && !readOnly);
  const pickable = useMemo(() => people.filter((p) => p.id !== me?.id), [people, me?.id]);
  const names = useMemo(() => [...people.map((p) => p.name), ...(note.replies ?? []).map((r) => r.author.name), note.author?.name ?? ""], [people, note.replies, note.author?.name]);

  const [value, setValue] = useState("");
  const [picked, setPicked] = useState<MentionPerson[]>([]);
  const [query, setQuery] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const zoom = useStore((st) => st.transform[2]);
  /** Where the thread stands on screen: beside the pin, at reading size
   *  whatever the board's zoom (inside the board it shrank with it). */
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!open) { setAt(null); return; }
    const place = () => {
      const r = root.current?.getBoundingClientRect();
      if (!r) return;
      const width = 280;
      const left = r.right + 8 + width > window.innerWidth - 8 ? Math.max(8, r.left - 8 - width) : r.right + 8;
      setAt({ left, top: Math.max(8, Math.min(r.top, window.innerHeight - 260)) });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);
  const matches = query ? matchPeople(pickable, query.query) : [];

  // The box is on the page once the thread has its place.
  useEffect(() => { if (open && at) box.current?.focus(); }, [open, at]);
  // A click anywhere else puts the thread away; a comment never written goes with it.
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (root.current?.contains(e.target as Node) || thread.current?.contains(e.target as Node)) return;
      if (draft && value.trim()) return;
      if (draft) onRemove(); else onClose();
    };
    document.addEventListener("pointerdown", down, true);
    return () => document.removeEventListener("pointerdown", down, true);
  }, [open, draft, value, onRemove, onClose]);

  const close = () => { if (draft) onRemove(); else onClose(); };

  const send = () => {
    const text = value.trim();
    if (!text || !me || readOnly) return;
    const mentions = mentionsInText(text, picked);
    let replyId: string | undefined;
    if (draft) {
      onSave({ text, at: new Date().toISOString(), author: note.author ?? me, ...(mentions.length ? { mentions } : {}) });
    } else {
      const reply = makeReply(me, text, mentions);
      replyId = reply.id;
      onSave({ replies: [...(note.replies ?? []), reply] });
    }
    setValue("");
    setPicked([]);
    setQuery(null);
    if (box.current) box.current.style.height = "auto";
    if (mentions.length && worldId) {
      // The server quotes the stored comment, so it is saved first (notes
      // otherwise wait a few seconds for their autosave).
      void (async () => {
        const store = useEditorStore.getState();
        if ((store.isDirty || store.layoutDirty) && !store.saving) await store.saveDraft().catch(() => false);
        await collabApi.mention(worldId, { userIds: mentions, noteId: note.id, ...(replyId ? { replyId } : {}) });
      })().catch(() => { /* the comment stands without the notice */ });
    }
  };

  const pick = (person: MentionPerson) => {
    const el = box.current;
    if (!el || !query) return;
    const next = insertMention(value, query.start, el.selectionStart ?? value.length, person.name);
    setValue(next.text);
    setPicked((prev) => (prev.some((p) => p.id === person.id) ? prev : [...prev, person]));
    setQuery(null);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(next.caret, next.caret); });
  };

  const color = note.author ? peerColor(note.author.id) : "#a1a1aa";
  const count = 1 + (note.replies?.length ?? 0);
  const canRemove = !readOnly && (isOwner || (!!me && note.author?.id === me.id));

  return (
    // The pin keeps its size on screen when the board is zoomed out (a 12px
    // face at half zoom could not be told apart or hit); zoomed in it grows.
    <div ref={root} className="relative h-full w-full" style={{ transform: `scale(${Math.max(1, 1 / (zoom || 1))})`, transformOrigin: "right center" }}>
      <div
        data-comment-pin=""
        title={note.text || undefined}
        onPointerDown={onDragStart}
        className={cn("relative flex h-full w-full cursor-pointer items-center justify-center rounded-full rounded-bl-[4px] border-2 bg-[#1c1b22] p-[1px] shadow-[0_4px_12px_rgba(0,0,0,0.5)] transition-transform hover:scale-110", open && "scale-110")}
        style={{ borderColor: color }}
      >
        <Face author={note.author ?? me ?? undefined} size={COMMENT_PIN - 6} />
        {count > 1 && (
          <span className="absolute -right-1.5 -top-1.5 rounded-full border border-black/40 bg-zinc-800 px-1 text-[9px] font-bold leading-[13px] text-white">{count}</span>
        )}
      </div>
      {open && at && createPortal(
        <div
          ref={thread}
          data-comment-thread=""
          className="nodrag nopan nowheel fixed z-[80] w-[280px] overflow-hidden rounded-lg border border-white/10 bg-[#1c1b22] text-left shadow-[0_14px_32px_rgba(0,0,0,0.55)]"
          style={{ left: at.left, top: at.top }}
        >
          <div className="flex items-center gap-0.5 border-b border-white/[0.06] px-2 py-1">
            <span className="flex-1" />
            {!draft && !readOnly && (
              <button type="button" data-comment-resolve="" title={t("blueprint.comments.resolve")} onClick={() => { onSave({ resolved: true }); onClose(); }} className="rounded p-1 text-muted-foreground hover:bg-white/[0.06] hover:text-foreground">
                <Check className="h-3.5 w-3.5" />
              </button>
            )}
            {!draft && canRemove && (
              <button type="button" data-comment-delete="" title={t("blueprint.insp.delete")} onClick={onRemove} className="rounded p-1 text-muted-foreground hover:bg-white/[0.06] hover:text-rose-300">
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
            <button type="button" title={t("blueprint.comments.close")} onClick={close} className="rounded p-1 text-muted-foreground hover:bg-white/[0.06] hover:text-foreground">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {!draft && (
            <div className="max-h-[320px] overflow-y-auto py-1">
              <Said author={note.author} at={note.at} text={note.text} names={names} lang={i18n.language} />
              {(note.replies ?? []).map((r) => (
                <Said key={r.id} author={r.author} at={r.at} text={r.text} names={names} lang={i18n.language} />
              ))}
            </div>
          )}
          {!readOnly && (
            <div className="relative border-t border-white/[0.06] p-2">
              {query && matches.length > 0 && (
                <div data-mention-menu="" className="absolute bottom-full left-2 right-2 mb-1 overflow-hidden rounded-md border border-white/10 bg-[#24232b] py-1 shadow-xl">
                  {matches.map((p, i) => (
                    <button
                      key={p.id}
                      type="button"
                      onMouseDown={(e) => { e.preventDefault(); pick(p); }}
                      onMouseEnter={() => setActive(i)}
                      className={cn("flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[12px] text-foreground/85", i === active && "bg-white/[0.07]")}
                    >
                      <Face author={{ id: p.id, name: p.name, image: p.image }} size={18} />
                      <span className="truncate">{p.name}</span>
                      {p.username && <span className="truncate text-[11px] text-muted-foreground/60">@{p.username}</span>}
                    </button>
                  ))}
                </div>
              )}
              <div className="flex items-end gap-1.5">
                <textarea
                  ref={box}
                  value={value}
                  rows={1}
                  data-comment-input=""
                  placeholder={draft ? t("blueprint.comments.placeholder") : t("blueprint.comments.reply")}
                  onChange={(e) => {
                    setValue(e.target.value);
                    setQuery(mentionQueryAt(e.target.value, e.target.selectionStart ?? e.target.value.length));
                    setActive(0);
                    e.target.style.height = "auto";
                    e.target.style.height = `${Math.min(e.target.scrollHeight, 120)}px`;
                  }}
                  onKeyDown={(e) => {
                    if (query && matches.length > 0) {
                      if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => (a + 1) % matches.length); return; }
                      if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => (a - 1 + matches.length) % matches.length); return; }
                      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(matches[Math.min(active, matches.length - 1)]!); return; }
                      if (e.key === "Escape") { e.preventDefault(); setQuery(null); return; }
                    }
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); return; }
                    if (e.key === "Escape") { e.preventDefault(); close(); }
                  }}
                  className="max-h-[120px] min-h-[28px] min-w-0 flex-1 resize-none rounded-md border border-white/10 bg-black/25 px-2 py-1 text-[12px] leading-[18px] text-foreground placeholder:text-muted-foreground/50 focus:border-white/20 focus:outline-none"
                />
                <button
                  type="button"
                  data-comment-send=""
                  title={t("blueprint.comments.send")}
                  disabled={!value.trim()}
                  onClick={send}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-amber-400 text-black transition-opacity hover:bg-amber-300 disabled:opacity-30"
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}
