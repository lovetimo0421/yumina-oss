/**
 * TTS input preparation — turn a persisted message's cleanText into something
 * a voice should actually say.
 *
 * The message content is already directive-free (ResponseParser strips
 * `[var: …]` etc. before persistence), but it still carries markdown, HTML,
 * macro remnants and roleplay markup that would be read out literally.
 *
 * NOTE on square brackets: latin `[whisper]`-style spans are deliberately KEPT
 * — Fish S2.x interprets them as inline emotion/style tags, so a card whose AI
 * writes them gets expressive readouts for free.
 */

import { TTS_MAX_TEXT_CHARS, extractDialogueTexts, stripMarkupForTts, type TtsReadingMode } from "@yumina/shared";

export { stripMarkupForTts } from "@yumina/shared";

/** Extract quoted dialogue, in original order of appearance.
 *  Shared scanner (see @yumina/shared tts-dialogue): outermost quotes only,
 *  CJK/curly/guillemet/straight pairs, Spanish raya lines, and salvage of
 *  unterminated quotes. Runs on stripped text, where paragraphs are single
 *  newlines. */
export function extractDialogue(text: string): string[] {
  return extractDialogueTexts(text, { paragraph: "single" });
}

/** Truncate at a sentence-ish boundary so the readout doesn't stop mid-word. */
export function truncateAtBoundary(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const slice = text.slice(0, maxChars);
  const boundary = Math.max(
    slice.lastIndexOf("。"), slice.lastIndexOf("！"), slice.lastIndexOf("？"),
    slice.lastIndexOf("."), slice.lastIndexOf("!"), slice.lastIndexOf("?"),
    slice.lastIndexOf("\n"),
  );
  // Only respect the boundary when it keeps most of the budget — otherwise a
  // single early period would throw away 90% of the readable text.
  return boundary > maxChars * 0.5 ? slice.slice(0, boundary + 1) : slice;
}

/**
 * Full pipeline: markup strip → optional dialogue-only extraction → length cap.
 * Returns "" when nothing speakable remains.
 */
export function prepareTtsText(raw: string, mode: TtsReadingMode): string {
  const stripped = stripMarkupForTts(raw ?? "");
  if (!stripped) return "";

  let text = stripped;
  if (mode === "dialogue") {
    const dialogue = extractDialogue(stripped);
    // No quotes → read everything. Silence would read as a broken button.
    if (dialogue.length > 0) text = dialogue.join("\n");
  }

  return truncateAtBoundary(text, TTS_MAX_TEXT_CHARS).trim();
}
