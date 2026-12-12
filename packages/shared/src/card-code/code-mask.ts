/**
 * The card compiler finds `import … from`, `export default` and friends with
 * regexes. A regex does not know where a string or a comment starts, so text
 * such as `const T = "export default function Story() {}"` used to be taken
 * for the real export (and the real one left behind), or have its words cut
 * out of the string.
 *
 * `maskNonCode` returns a copy of the source of the same length where every
 * string literal, template literal text (not its `${}` code), regex literal
 * and comment is blanked to spaces, newlines kept. `replaceInCode` and
 * `matchInCode` run the caller's regex on the ORIGINAL text, as before (an
 * import's specifier is itself a string, so the regex has to see it), and
 * only skip a match that starts inside one of those blanked spans. Code that
 * has none of these words in a string or comment therefore compiles to the
 * same bytes as before.
 *
 * It is a scanner, not a parser. Where JS is ambiguous it guesses the usual
 * way (a `/` after a value is division, otherwise a regex), and a quote or
 * regex that does not close on its own line is treated as plain code, so a
 * wrong guess (an apostrophe in JSX text, say) costs at most the rest of that
 * line, never the rest of the file.
 *
 * No Sucrase, no DOM: the play sandbox imports it from the package root.
 */

const REGEX_AFTER_WORD = new Set([
  "return", "typeof", "instanceof", "in", "of", "new", "delete", "void",
  "throw", "case", "do", "else", "yield", "await",
]);

/** Punctuation after which a `/` starts a regex rather than dividing. */
const REGEX_AFTER_PUNCT = "(,=:[!&|?{};+-*%<>~^";

function isWordChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 36 || code === 95 || // $ _
    code > 127
  );
}

function isSpace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === "\v" || ch === " " || ch === "﻿" || ch === " " || ch === " ";
}

/** Spans [start, end) of `src` that are not code. Sorted, non-overlapping. */
function nonCodeSpans(src: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const n = src.length;
  let i = 0;
  // Last significant code character, and the word it ended if it was one.
  let prev = "";
  let prevWord = "";
  let braceDepth = 0;
  // Brace depth at which each open `${` of a template literal started.
  const templateStack: number[] = [];

  /** Scan template text from `from` (just after "`" or a closing "}" of
   *  `${}`). Masks through the closing backtick or the next `${`. */
  const scanTemplate = (start: number, from: number): void => {
    let j = from;
    while (j < n) {
      const ch = src[j];
      if (ch === "\\") { j += 2; continue; }
      if (ch === "`") {
        spans.push([start, j + 1]);
        i = j + 1;
        prev = ")"; prevWord = "";
        return;
      }
      if (ch === "$" && src[j + 1] === "{") {
        spans.push([start, j + 2]);
        i = j + 2;
        templateStack.push(braceDepth);
        braceDepth++;
        prev = "{"; prevWord = "";
        return;
      }
      j++;
    }
    // Unclosed template: everything after it is text to a parser too.
    spans.push([start, n]);
    i = n;
  };

  while (i < n) {
    const ch = src[i]!;
    if (isSpace(ch)) { i++; continue; }
    const next = src[i + 1];

    if (ch === "/" && next === "/") {
      let j = src.indexOf("\n", i + 2);
      if (j < 0) j = n;
      spans.push([i, j]);
      i = j;
      continue;
    }

    if (ch === "/" && next === "*") {
      const close = src.indexOf("*/", i + 2);
      if (close < 0) { prev = "/"; prevWord = ""; i++; continue; }
      spans.push([i, close + 2]);
      i = close + 2;
      continue;
    }

    if (ch === "'" || ch === '"') {
      let j = i + 1;
      let closed = false;
      while (j < n) {
        const c = src[j];
        if (c === "\\") { j += 2; continue; }
        if (c === ch) { closed = true; break; }
        if (c === "\n" || c === "\r") break;
        j++;
      }
      if (!closed) { prev = ch; prevWord = ""; i++; continue; }
      spans.push([i, j + 1]);
      i = j + 1;
      prev = ")"; prevWord = "";
      continue;
    }

    if (ch === "`") {
      scanTemplate(i, i + 1);
      continue;
    }

    if (ch === "/") {
      const postfix = (prev === "+" || prev === "-") && src[i - 1] === prev && src[i - 2] === prev;
      const regexAllowed = !postfix && (
        prev === "" ||
        prev === "}" ||
        REGEX_AFTER_PUNCT.includes(prev) ||
        (prevWord !== "" && REGEX_AFTER_WORD.has(prevWord))
      );
      if (regexAllowed) {
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < n) {
          const c = src[j];
          if (c === "\\") { j += 2; continue; }
          if (c === "\n" || c === "\r") break;
          if (inClass) { if (c === "]") inClass = false; }
          else if (c === "[") inClass = true;
          else if (c === "/") { closed = true; break; }
          j++;
        }
        if (closed) {
          j++;
          while (j < n && isWordChar(src.charCodeAt(j))) j++; // flags
          spans.push([i, j]);
          i = j;
          prev = ")"; prevWord = "";
          continue;
        }
      }
      prev = "/"; prevWord = "";
      i++;
      continue;
    }

    if (isWordChar(src.charCodeAt(i))) {
      let j = i + 1;
      while (j < n && isWordChar(src.charCodeAt(j))) j++;
      prevWord = src.slice(i, j);
      prev = "a";
      i = j;
      continue;
    }

    if (ch === "{") {
      braceDepth++;
    } else if (ch === "}") {
      if (templateStack.length && templateStack[templateStack.length - 1] === braceDepth - 1) {
        templateStack.pop();
        braceDepth--;
        scanTemplate(i, i + 1);
        continue;
      }
      if (braceDepth > 0) braceDepth--;
    }
    prev = ch; prevWord = "";
    i++;
  }
  return spans;
}

/** `src` with strings, template text, regex literals and comments replaced by
 *  spaces of the same length (newlines kept). */
export function maskNonCode(src: string): string {
  const spans = nonCodeSpans(src);
  if (!spans.length) return src;
  let out = "";
  let at = 0;
  for (const [start, end] of spans) {
    out += src.slice(at, start);
    out += src.slice(start, end).replace(/[^\n\r]/g, " ");
    at = end;
  }
  return out + src.slice(at);
}

/** Whether `index` falls inside one of the (sorted) non-code spans. */
function inSpan(spans: Array<[number, number]>, index: number): boolean {
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [start, end] = spans[mid]!;
    if (index < start) hi = mid - 1;
    else if (index >= end) lo = mid + 1;
    else return true;
  }
  return false;
}

type Replacer = string | ((match: string, ...rest: any[]) => string);

function expandReplacement(template: string, m: RegExpExecArray): string {
  return template.replace(/\$(\$|&|\d{1,2})/g, (whole, key: string) => {
    if (key === "$") return "$";
    if (key === "&") return m[0];
    const idx = Number(key);
    if (idx >= 1 && idx < m.length) return m[idx] ?? "";
    return whole;
  });
}

/** Every match of `pattern` in `src` that starts in code (not in a string,
 *  template text, regex literal or comment). Matches are searched on the
 *  original text, so a pattern that spans a string (an import's specifier)
 *  still works. */
export function matchInCode(src: string, pattern: RegExp): RegExpExecArray[] {
  const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g");
  const global = pattern.flags.includes("g");
  const out: RegExpExecArray[] = [];
  let spans: Array<[number, number]> | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    if (m[0] === "") { re.lastIndex++; continue; }
    spans ??= nonCodeSpans(src);
    if (inSpan(spans, m.index)) {
      re.lastIndex = m.index + 1;
      continue;
    }
    out.push(m);
    if (!global) break;
  }
  return out;
}

/** `src.replace(pattern, replacer)`, except a match that starts inside a
 *  string, template text, regex literal or comment is left alone and the
 *  search goes on past it. Non-global patterns replace the first match in
 *  code. Output is identical to `String.prototype.replace` whenever no match
 *  starts outside code. */
export function replaceInCode(src: string, pattern: RegExp, replacer: Replacer): string {
  const matches = matchInCode(src, pattern);
  if (!matches.length) return src;
  let out = "";
  let at = 0;
  for (const m of matches) {
    out += src.slice(at, m.index);
    out += typeof replacer === "string"
      ? expandReplacement(replacer, m)
      : replacer(m[0], ...m.slice(1), m.index, src);
    at = m.index + m[0].length;
  }
  return out + src.slice(at);
}
