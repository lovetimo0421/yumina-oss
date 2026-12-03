import type { GraphLayout, NoteAuthor } from "@yumina/engine";

/**
 * Comments on the board: people on a card talking to each other about one of
 * its parts, the way Figma pins a comment on a frame. A comment is a sticky
 * note of kind "comment" (so it rides the board layout's save and merge), but
 * it is never an instruction to the AIs that read notes: the server leaves
 * comments out of everything an AI is shown.
 */

type Note = NonNullable<GraphLayout["notes"]>[number];
export type CommentReply = NonNullable<Note["replies"]>[number];

export const isCommentNote = (n: { kind?: string }) => n.kind === "comment";

/** The pin's size on the board, which is all a comment takes up there. */
export const COMMENT_PIN = 28;

const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

/** A comment not written yet, stuck to `targets`. It has words only once sent. */
export function makeComment(targets: string[], author: NoteAuthor): Note {
  return { id: newId("comment"), kind: "comment", x: 0, y: 0, w: COMMENT_PIN, h: COMMENT_PIN, text: "", targets, author };
}

export function makeReply(author: NoteAuthor, text: string, mentions: string[], at = new Date()): CommentReply {
  return { id: newId("reply"), author, text, at: at.toISOString(), ...(mentions.length ? { mentions } : {}) };
}

/** Someone the comment box can call by @name. */
export interface MentionPerson {
  id: string;
  name: string;
  username?: string | null;
  image?: string | null;
}

/**
 * The @name being typed at the caret, if any: an "@" at the start or after a
 * space, and no space between it and the caret yet.
 */
export function mentionQueryAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at < 0 || (at > 0 && !/\s/.test(before[at - 1]!))) return null;
  const query = before.slice(at + 1);
  if (/\s/.test(query) || query.length > 40) return null;
  return { start: at, query };
}

/** The text with the @name being typed replaced by the person's full name. */
export function insertMention(text: string, start: number, caret: number, name: string): { text: string; caret: number } {
  const rest = text.slice(caret);
  // One space after the name, whether or not one was already there.
  const spaced = /^\s/.test(rest);
  const inserted = `@${name}${spaced ? "" : " "}`;
  return { text: text.slice(0, start) + inserted + rest, caret: start + inserted.length + (spaced ? 1 : 0) };
}

/** People whose name or username starts with (then contains) what was typed. */
export function matchPeople(people: readonly MentionPerson[], query: string, limit = 6): MentionPerson[] {
  const q = query.toLowerCase();
  if (!q) return people.slice(0, limit);
  const starts = people.filter((p) => p.name.toLowerCase().startsWith(q) || p.username?.toLowerCase().startsWith(q));
  const contains = people.filter((p) => !starts.includes(p) && (p.name.toLowerCase().includes(q) || p.username?.toLowerCase().includes(q)));
  return [...starts, ...contains].slice(0, limit);
}

/** Of the people picked while writing, those still named in the text as sent. */
export function mentionsInText(text: string, picked: readonly MentionPerson[]): string[] {
  return [...new Set(picked.filter((p) => text.includes(`@${p.name}`)).map((p) => p.id))];
}

/** Splits text so @names of people on the card can be drawn as names. */
export function splitMentions(text: string, names: readonly string[]): Array<{ text: string; mention: boolean }> {
  const sorted = [...new Set(names)].filter(Boolean).sort((a, b) => b.length - a.length);
  if (!sorted.length) return [{ text, mention: false }];
  const escaped = sorted.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`@(?:${escaped.join("|")})`, "g");
  const out: Array<{ text: string; mention: boolean }> = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push({ text: text.slice(last, m.index), mention: false });
    out.push({ text: m[0], mention: true });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), mention: false });
  return out;
}

/** "3 min ago", in the reader's language, from an ISO time. */
export function shortAgo(iso: string | undefined, lang: string, now = Date.now()): string {
  if (!iso) return "";
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "";
  const seconds = Math.round((then - now) / 1000);
  const fmt = new Intl.RelativeTimeFormat(lang || "en", { numeric: "auto", style: "narrow" });
  const abs = Math.abs(seconds);
  if (abs < 60) return fmt.format(0, "second");
  if (abs < 3600) return fmt.format(Math.round(seconds / 60), "minute");
  if (abs < 86400) return fmt.format(Math.round(seconds / 3600), "hour");
  if (abs < 86400 * 30) return fmt.format(Math.round(seconds / 86400), "day");
  return new Date(then).toLocaleDateString(lang || "en");
}

/** Whether this comment shows on the board for `viewerId`: settled ones are
 *  put away, and one still being written is only its writer's. */
export function commentVisible(n: Note, viewerId: string | null | undefined): boolean {
  if (n.resolved) return false;
  return !!n.text.trim() || (!!viewerId && n.author?.id === viewerId);
}
