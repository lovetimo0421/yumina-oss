/**
 * Comments on the board (graphLayout notes with kind "comment") say who
 * wrote them, and a save is only the client's word for that. The server
 * decides: a comment or reply that is new in this save was written by the
 * person saving it; one already stored keeps the author it was stored with,
 * and its words, unless that person wrote it. Removing a comment is left to
 * the editor (the board offers it to its writer and the card's owner).
 */

export interface CommentAuthor { id: string; name: string; image?: string | null }

type Reply = { id?: unknown; author?: unknown; text?: unknown; mentions?: unknown } & Record<string, unknown>;
type Note = { id?: unknown; kind?: unknown; author?: unknown; text?: unknown; mentions?: unknown; replies?: unknown } & Record<string, unknown>;

const authorId = (author: unknown): string | null =>
  author && typeof author === "object" && typeof (author as { id?: unknown }).id === "string" ? (author as { id: string }).id : null;

function notesOf(schema: unknown): Note[] {
  const notes = (schema as { graphLayout?: { notes?: unknown } } | null | undefined)?.graphLayout?.notes;
  return Array.isArray(notes) ? (notes as Note[]) : [];
}

export function stampCommentAuthors<T extends Record<string, unknown>>(stored: unknown, next: T, me: CommentAuthor): T {
  const nextNotes = notesOf(next);
  if (!nextNotes.some((n) => n?.kind === "comment")) return next;
  const self: CommentAuthor = { id: me.id, name: me.name, ...(me.image ? { image: me.image } : {}) };
  const before = new Map(notesOf(stored).filter((n) => n?.kind === "comment" && typeof n.id === "string").map((n) => [n.id as string, n]));
  const notes = nextNotes.map((n) => {
    if (n?.kind !== "comment") return n;
    const old = typeof n.id === "string" ? before.get(n.id) : undefined;
    const oldMine = !old || authorId(old.author) === me.id;
    const oldReplies = new Map((Array.isArray(old?.replies) ? (old!.replies as Reply[]) : [])
      .filter((r) => typeof r?.id === "string").map((r) => [r.id as string, r]));
    const replies = Array.isArray(n.replies)
      ? (n.replies as Reply[]).map((r) => {
          const prev = typeof r?.id === "string" ? oldReplies.get(r.id) : undefined;
          if (!prev) return { ...r, author: self };
          // Someone else's reply stays as they left it.
          if (authorId(prev.author) !== me.id) return { ...r, author: prev.author, text: prev.text, ...(prev.mentions ? { mentions: prev.mentions } : {}) };
          return { ...r, author: prev.author };
        })
      : n.replies;
    const head = old
      ? (oldMine ? { author: old.author ?? self } : { author: old.author, text: old.text, ...(old.mentions ? { mentions: old.mentions } : {}) })
      : { author: self };
    return { ...n, ...head, ...(replies !== undefined ? { replies } : {}) };
  });
  const layout = (next as { graphLayout?: Record<string, unknown> }).graphLayout ?? {};
  return { ...next, graphLayout: { ...layout, notes } };
}

/** The stored words of a comment, or of one reply under it, if `writerId` wrote them. */
export function storedCommentText(schema: unknown, noteId: string, replyId: string | null, writerId: string): string | null {
  const note = notesOf(schema).find((n) => n?.kind === "comment" && n.id === noteId);
  if (!note) return null;
  if (!replyId) return authorId(note.author) === writerId && typeof note.text === "string" ? note.text : null;
  const reply = (Array.isArray(note.replies) ? (note.replies as Reply[]) : []).find((r) => r?.id === replyId);
  return reply && authorId(reply.author) === writerId && typeof reply.text === "string" ? reply.text : null;
}
