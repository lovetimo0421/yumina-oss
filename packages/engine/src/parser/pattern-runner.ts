/**
 * Patterns a card's author wrote (`/regex/` lorebook keywords, reply rules) run
 * on text that players and the AI produce. A pattern can take exponential time
 * on some text: on a shared server that one call holds every player on the
 * process. The host decides how such a pattern runs; the default runs it here,
 * as before (the browser, tests, the local edition).
 *
 * - `test`: the answer of `re.test(text)` (lastIndex reset to 0), or undefined
 *   when the host would not or could not get one in time. Undefined counts as
 *   no match.
 * - `probe`: whether every match of `re` (a global pattern) in `text` can be
 *   found in time, so the caller can then run it itself. False means skip it.
 */
export interface PatternRunner {
  test(re: RegExp, text: string): boolean | undefined;
  probe(re: RegExp, text: string): boolean;
}

const inline: PatternRunner = {
  test(re, text) {
    re.lastIndex = 0;
    return re.test(text);
  },
  probe() {
    return true;
  },
};

let runner: PatternRunner = inline;

/** Install the host's runner; null restores running patterns inline. */
export function setPatternRunner(next: PatternRunner | null): void {
  runner = next ?? inline;
}

export function authorPatternTest(re: RegExp, text: string): boolean {
  return runner.test(re, text) === true;
}

export function authorPatternProbe(re: RegExp, text: string): boolean {
  return runner.probe(re, text);
}
