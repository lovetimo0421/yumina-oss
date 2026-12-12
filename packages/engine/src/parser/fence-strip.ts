/**
 * Code-fence and wrapper-tag stripping on model output, in one pass each.
 *
 * The regexes these replace (kept in __tests__/fence-strip.test.ts as the
 * reference they are fuzzed against) gave the same results but restarted a
 * whitespace scan at every character of a whitespace run: a reply that opened
 * ```json and then streamed whitespace without closing the fence took 37 s on
 * 4,000 characters, on the thread every player shares.
 */

const WS = /\s/;
const isWs = (c: string | undefined): boolean => c !== undefined && WS.test(c);
/** What `^` and `$` treat as a line break under the m flag. */
const isLineBreak = (c: string | undefined): boolean =>
  c !== undefined && /[\n\r\p{Zl}\p{Zp}]/u.test(c);

/** `text.replace(/\s*```$/i, "")`: a closing fence at the very end, with the whitespace before it. */
export function stripClosingFence(text: string): string {
  if (!text.endsWith("```")) return text;
  let p = text.length - 3;
  while (p > 0 && isWs(text[p - 1])) p--;
  return text.slice(0, p);
}

/** `text.replace(/\n?\s*```\s*$/, "")`: a closing fence, whitespace on both sides of it. */
export function stripClosingFenceLoose(text: string): string {
  let end = text.length;
  while (end > 0 && isWs(text[end - 1])) end--;
  if (end < 3 || text.slice(end - 3, end) !== "```") return text;
  let p = end - 3;
  while (p > 0 && isWs(text[p - 1])) p--;
  return text.slice(0, p);
}

/**
 * The body of a fenced reply: what
 * `trimmed.match(/^```(?:json|JSON)?\s*\n?([\s\S]*?)\n?\s*```\s*$/)?.[1]` gives
 * for an already-trimmed text, or null when it is not fenced.
 */
export function fencedBody(trimmed: string): string | null {
  // Trimmed: the closing fence is the last three characters.
  if (trimmed.length < 6 || !trimmed.startsWith("```") || !trimmed.endsWith("```")) return null;
  const close = trimmed.length - 3;
  let start = 3;
  const tag = trimmed.slice(3, 7);
  if ((tag === "json" || tag === "JSON") && close >= 7) start = 7;
  while (start < close && isWs(trimmed[start])) start++;
  let end = close;
  while (end > start && isWs(trimmed[end - 1])) end--;
  return trimmed.slice(start, end);
}

const WRAPPER_TAG = /<\/?(maintext|option|sum|Analysis|UpdateVariable|JSONPatch|status_current_variable)\s*>/gi;

/**
 * `text.replace(/^\s*<\/?(maintext|option|sum|Analysis|UpdateVariable|JSONPatch|status_current_variable)\s*>\s*$/gim, "")`:
 * a wrapper tag standing on its own line goes, with the blank space around it
 * up to a line start before and a line end after.
 */
export function stripStandaloneWrapperTags(text: string): string {
  let out = "";
  let done = 0;
  WRAPPER_TAG.lastIndex = 0;
  for (let m = WRAPPER_TAG.exec(text); m; m = WRAPPER_TAG.exec(text)) {
    const tagStart = m.index;
    const tagEnd = tagStart + m[0].length;
    if (tagStart < done) continue;
    // Back over the whitespace before the tag, never into what a match already took.
    let q = tagStart;
    while (q > done && isWs(text[q - 1])) q--;
    // The match starts at the first line start in that stretch.
    let start = -1;
    if (q === 0 || isLineBreak(text[q - 1])) start = q;
    else for (let k = q; k < tagStart; k++) if (isLineBreak(text[k])) { start = k + 1; break; }
    if (start < 0) continue;
    // And ends at the last line end in the whitespace after the tag.
    let wsEnd = tagEnd;
    while (wsEnd < text.length && isWs(text[wsEnd])) wsEnd++;
    let end = -1;
    for (let r = wsEnd; r >= tagEnd; r--) if (r === text.length || isLineBreak(text[r])) { end = r; break; }
    if (end < 0) continue;
    out += text.slice(done, start);
    done = end;
    WRAPPER_TAG.lastIndex = Math.max(WRAPPER_TAG.lastIndex, end);
  }
  return out + text.slice(done);
}
