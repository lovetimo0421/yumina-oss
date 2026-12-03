/**
 * Which character is "speaking" an assistant message — drives the portrait +
 * name shown above the bubble in the default chat.
 *
 * Order of trust:
 *   1. The speaker tag the AI was asked to open the reply with
 *      (`[speaker: Name]`, see engine `speaker-tag.ts`). Known before any
 *      prose streams in. `narrator` means: no face.
 *   2. No tag (older history, a model that ignored the instruction, a
 *      greeting): a world with exactly one character is that character's
 *      voice, so every line gets their face. With several characters, a
 *      line-start marker like `Mia:` / `【Mia】` / `**Mia**:` names the
 *      speaker; failing that, a name inside the FIRST sentence; failing
 *      that, it is narration and keeps the plain label.
 *   3. A reply tagged narrator (or with no tag and no marker) that still carries
 *      quoted lines: the character the most of them are pinned to by name
 *      (dialogueOwner), or the only character on the card. Never a guess.
 */
import {
  displayCharacterName,
  isPlaceholderCharacterName,
  NARRATOR_SPEAKER,
  parseLeadingSpeakerTag,
  isPartialLeadingSpeakerTag,
} from "@yumina/engine";
import { extractDialogueSpans } from "@yumina/shared";

export { displayCharacterName, isPartialLeadingSpeakerTag };

export interface SpeakerEntry {
  name: string;
  role?: string;
  enabled?: boolean;
  worldbookId?: string | null;
  portrait?: string | null;
  portraitVideo?: { idle: string | null; speaking: string | null } | null;
  /** A live character beside the chat (`@rig:` / `@asset:` ref). */
  portraitLive?: string | null;
  /** The voice the author gave this character (fish.audio reference id). */
  voice?: string | null;
}

export interface Speaker {
  name: string;
  /** null when the tagged character exists but has no portrait — the name
   *  still beats a generic "Narrator" label. */
  portrait: string | null;
  /** Moving portrait clips, when the author made them. */
  video: { idle: string | null; speaking: string | null } | null;
  /** The character's own voice, or null: the readout falls to the narrator's. */
  voice: string | null;
}

/** The text a bubble should render: the leading tag never reaches the player. */
export function stripLeadingSpeakerTag(text: string): string {
  return parseLeadingSpeakerTag(text).text;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toSpeaker(e: SpeakerEntry): Speaker {
  return {
    name: displayCharacterName(e.name),
    portrait: typeof e.portrait === "string" && e.portrait.length > 0 ? e.portrait : null,
    video: e.portraitVideo && (e.portraitVideo.idle || e.portraitVideo.speaking) ? e.portraitVideo : null,
    voice: typeof e.voice === "string" && e.voice.length > 0 ? e.voice : null,
  };
}

/** Frames with an AI of their own. Their characters belong to that AI: on
 *  such a card the model names who is talking (engine `speakerRoster`), and
 *  no untagged line is ever theirs by default. */
export function aiFrameIds(worldbooks: ReadonlyArray<{ id: string; station?: unknown }> | null | undefined): ReadonlySet<string> {
  return new Set((worldbooks ?? []).filter((b) => !!b.station).map((b) => b.id));
}

function firstSentence(text: string): string {
  const t = text.trimStart();
  const m = /[.!?。！？\n]/.exec(t);
  return m ? t.slice(0, m.index) : t;
}

/** Where a sentence ends: a speaker named before a quote is in the same sentence as it. */
const SENTENCE_END = /[。！？!?.…\n」”』"»]/;

function nameMarker(name: string): RegExp {
  return new RegExp(`^\\s*(?:\\*\\*|【|\\[|「|\\()?\\s*${escapeRegExp(name)}\\s*(?:\\*\\*|】|\\]|」|\\))?\\s*[:：]`, "i");
}

/**
 * Whose lines a reply mostly carries, among `characters`: each quoted line goes to the character named in its own
 * sentence (right before the quote, else right after it), each `Name:` line to that name; with `solo`, a line nobody
 * is named for is hers. The character with the most dialogue (by length; the first to speak on a tie). Null when
 * no line can be pinned to one of them: a name is never guessed.
 */
export function dialogueOwner(text: string, characters: ReadonlyArray<SpeakerEntry>, solo?: SpeakerEntry | null): SpeakerEntry | null {
  const named = characters
    .map((c) => ({ c, name: displayCharacterName(c.name) }))
    .filter((x) => x.name.length > 0 && !isPlaceholderCharacterName(x.c.name));
  if (named.length === 0 && !solo) return null;
  const said = new Map<SpeakerEntry, { chars: number; first: number }>();
  const credit = (c: SpeakerEntry, chars: number, at: number) => {
    const cur = said.get(c);
    if (cur) cur.chars += chars;
    else said.set(c, { chars, first: at });
  };
  // `Name:` lines (no quote needed): the rest of the line is theirs.
  const markerLines = new Set<number>();
  let lineStart = 0;
  for (const line of text.split("\n")) {
    const hit = named.filter((x) => nameMarker(x.name).test(line)).sort((a, b) => b.name.length - a.name.length)[0];
    if (hit) {
      markerLines.add(lineStart);
      credit(hit.c, Math.max(1, line.replace(nameMarker(hit.name), "").trim().length), lineStart);
    }
    lineStart += line.length + 1;
  }
  const lineOf = (i: number) => text.lastIndexOf("\n", i - 1) + 1;
  const lastNamed = (clause: string) => {
    let best: { c: SpeakerEntry; at: number; len: number } | null = null;
    for (const x of named) {
      const at = clause.toLowerCase().lastIndexOf(x.name.toLowerCase());
      if (at >= 0 && (!best || at > best.at || (at === best.at && x.name.length > best.len))) best = { c: x.c, at, len: x.name.length };
    }
    return best?.c ?? null;
  };
  const firstNamed = (clause: string) => {
    let best: { c: SpeakerEntry; at: number; len: number } | null = null;
    for (const x of named) {
      const at = clause.toLowerCase().indexOf(x.name.toLowerCase());
      if (at >= 0 && (!best || at < best.at || (at === best.at && x.name.length > best.len))) best = { c: x.c, at, len: x.name.length };
    }
    return best?.c ?? null;
  };
  for (const span of extractDialogueSpans(text, { paragraph: "single" }).spans) {
    const body = span.text.trim();
    if (body.length === 0 || markerLines.has(lineOf(span.index))) continue;
    // the sentence around the quote: back to the last sentence end, forward to the next
    const open = span.index - 1;
    let from = open - 1;
    while (from >= 0 && !SENTENCE_END.test(text[from]!)) from--;
    const before = text.slice(from + 1, Math.max(from + 1, open));
    const close = span.index + span.text.length + 1;
    let to = close;
    while (to < text.length && !SENTENCE_END.test(text[to]!)) to++;
    const after = text.slice(close, to);
    const who = lastNamed(before) ?? firstNamed(after) ?? solo ?? null;
    if (who) credit(who, body.length, span.index);
  }
  let best: { c: SpeakerEntry; chars: number; first: number } | null = null;
  for (const [c, v] of said) {
    if (!best || v.chars > best.chars || (v.chars === best.chars && v.first < best.first)) best = { c, ...v };
  }
  return best?.c ?? null;
}

/** An AI of a group chat, as the bubble needs it: one that lives on the card
 *  or in a situation answers under its own name. */
export interface SpeakerVoice {
  id: string;
  name: string;
  host?: string;
  station?: unknown;
}

export function resolveSpeaker(
  entries: ReadonlyArray<SpeakerEntry> | null | undefined,
  rawContent: string,
  aiFrames?: ReadonlySet<string>,
  voices?: ReadonlyArray<SpeakerVoice>,
): Speaker | null {
  const characters = (entries ?? []).filter(
    (e) => e.role === "character" && e.enabled !== false && displayCharacterName(e.name).length > 0,
  );
  const tag = parseLeadingSpeakerTag(rawContent);
  // 0. One of the room's AIs: its own name, and the face of a character that
  // lives in it when it has one.
  if (tag.speaker && tag.speaker !== NARRATOR_SPEAKER) {
    const wanted = tag.speaker.trim().toLowerCase();
    const ai = voices?.find((v) => v.host !== undefined && !!v.station && v.name.trim().toLowerCase() === wanted);
    if (ai) {
      const face = characters.find((c) => c.worldbookId === ai.id);
      return face ? toSpeaker(face) : { name: ai.name.trim(), portrait: null, video: null, voice: null };
    }
  }
  if (characters.length === 0) return null;

  // 1. The tag. Narrator, but the reply carries a character's lines (it opened with narration): theirs.
  if (tag.speaker === NARRATOR_SPEAKER) {
    const solo = characters.length === 1 && !isPlaceholderCharacterName(characters[0]!.name) ? characters[0]! : null;
    const owner = dialogueOwner(tag.text, characters, solo);
    return owner ? toSpeaker(owner) : null;
  }
  if (tag.speaker) {
    const wanted = tag.speaker.toLowerCase();
    const hit =
      characters.find((c) => displayCharacterName(c.name).toLowerCase() === wanted) ??
      characters.find((c) => c.name.trim().toLowerCase() === wanted);
    if (hit) return toSpeaker(hit);
    // Unknown name: fall through and let the text decide.
  }

  // 2. Heuristics on the prose, over the card's own characters: one that
  // lives in an AI's frame speaks only through its tag, so adding an AI to a
  // one-character card leaves that character the voice of every other line.
  const own = aiFrames?.size
    ? characters.filter((c) => !c.worldbookId || !aiFrames.has(c.worldbookId))
    : characters;
  if (own.length === 0) return null;
  // One character is the voice of every line, face or no face — once the
  // author has named them: a card whose only character had no portrait
  // labelled all of its replies 「旁白」, and the template's own 「角色」 is no
  // name to show either.
  if (own.length === 1) {
    return isPlaceholderCharacterName(own[0]!.name) ? null : toSpeaker(own[0]!);
  }
  // Whose lines the reply carries, when its lines are pinned to names.
  const owner = dialogueOwner(tag.text, own);
  if (owner) return toSpeaker(owner);
  const candidates = own.filter((c) => (typeof c.portrait === "string" && c.portrait.length > 0) || !!c.portraitVideo?.idle || !!c.portraitLive);
  if (candidates.length === 0) return null;

  const text = tag.text;
  const firstLine = (text.trimStart().split("\n")[0] ?? "").trim();
  let best: SpeakerEntry | null = null;
  let bestName = "";
  for (const c of candidates) {
    const name = displayCharacterName(c.name);
    const marker = new RegExp(
      `^\\s*(?:\\*\\*|【|\\[|「|\\()?\\s*${escapeRegExp(name)}\\s*(?:\\*\\*|】|\\]|」|\\))?\\s*[:：]`,
      "i",
    );
    if (marker.test(firstLine) && name.length > bestName.length) {
      best = c;
      bestName = name;
    }
  }
  if (best) return toSpeaker(best);

  const sentence = firstSentence(text).toLowerCase();
  let bestIdx = Number.POSITIVE_INFINITY;
  for (const c of candidates) {
    const name = displayCharacterName(c.name);
    const idx = sentence.indexOf(name.toLowerCase());
    if (idx === -1) continue;
    if (idx < bestIdx || (idx === bestIdx && name.length > bestName.length)) {
      best = c;
      bestName = name;
      bestIdx = idx;
    }
  }
  return best ? toSpeaker(best) : null;
}
