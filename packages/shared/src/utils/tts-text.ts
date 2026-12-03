/**
 * TTS text cleanup shared by the server (what a readout sends to the voice) and the client (whether a streamed
 * slice has anything to say before a synth request goes out).
 *
 * NOTE on square brackets: latin `[whisper]`-style spans are deliberately KEPT: Fish S2.x interprets them as
 * inline emotion/style tags, so a card whose AI writes them gets expressive readouts for free.
 */

/** Strip presentation markup, keep the words. */
export function stripMarkupForTts(raw: string): string {
  let text = raw;

  // Fenced code blocks are never worth hearing.
  text = text.replace(/```[\s\S]*?```/g, " ");
  // HTML tags (custom cards sometimes echo markup into content).
  text = text.replace(/<[^>\n]{1,200}>/g, " ");
  // Unresolved template macros.
  text = text.replace(/\{\{[^}]*\}\}/g, " ");
  // Engine directives that reach RAW streamed text ([hp: -10], [mood: set x])
  // — bracketed spans WITH a colon, which may span lines ([game_state: set
  // "night: 1\nphase: …"]). Fish emotion tags ([whisper], [laughing
  // nervously]) carry no colon and survive.
  text = text.replace(/\[[^\][]*:[^\][]*\]/g, " ");
  // A streaming slice force-cut inside a directive leaves an unterminated
  // head (`…[game_state: set "night`) or an orphan tail (`phase: x]…`).
  // Colon-gated so prose with a stray bracket survives.
  text = text.replace(/\[[^\][]*:[^\][]*$/, " ");
  text = text.replace(/^[^\][]*:[^\][]*\]/, " ");
  // Markdown images/links: keep the label, drop the URL.
  text = text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1");
  // Bare URLs read as garbage.
  text = text.replace(/https?:\/\/\S+/g, " ");
  // Markdown headers, blockquote markers, list bullets, table pipes.
  text = text.replace(/^[ \t]*#{1,6}[ \t]+/gm, "");
  text = text.replace(/^[ \t]*>[ \t]?/gm, "");
  text = text.replace(/^[ \t]*[-*+][ \t]+/gm, "");
  text = text.replace(/^[ \t]*\|.*\|[ \t]*$/gm, " ");
  // Emphasis / strike / inline code: drop the markers, keep the text.
  // (Roleplay `*action*` asterisks land here too — the narration survives.)
  text = text.replace(/[*_~`]+/g, "");
  // Horizontal rules.
  text = text.replace(/^[ \t]*(?:-{3,}|—{2,}|={3,})[ \t]*$/gm, " ");

  // Collapse whitespace, keep sentence-ish line breaks.
  text = text.replace(/[ \t]+/g, " ");
  text = text.replace(/\n{2,}/g, "\n");
  return text.trim();
}

/** Whether text has anything a voice would say once markup, tags and whitespace are gone. */
export function hasSpeakableText(raw: string): boolean {
  return /[\p{L}\p{N}]/u.test(stripMarkupForTts(raw));
}
