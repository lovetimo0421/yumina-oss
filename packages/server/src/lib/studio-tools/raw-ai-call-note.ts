/**
 * A nudge, not a gate: when interface code calls a model directly (`api.ai.complete`) for something
 * a declared AI does, the save's answer says how to declare it.
 *
 * Why: an AI the card declares is one its creator can see on the canvas, retune without code, and
 * that runs the same on yumina.io, a self-hosted server and inside an outside game. A raw call is
 * a prompt hidden in code. The skills say to declare; this is the check that the instruction was
 * followed. Two days after the skills changed (2026-12-03 to 12-05), 16 of 17 new cards that
 * called an AI still hand-wrote the call, so telling alone was not enough.
 *
 * It never blocks: the file is saved either way. A raw call is left alone when it is one of the
 * three things a declared AI cannot do (text streamed into the UI, an image handed to the model),
 * or when it implements a custom AI slot the creator declared (`worldbookIds`).
 */

const RAW_CALL = /\bai\s*\.\s*complete\s*\(/g;

/** Comments and string contents are not calls. Strings keep their length so offsets still line up. */
function codeOnly(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => " ".repeat(m.length))
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (m, lead: string) => lead + " ".repeat(m.length - lead.length));
}

/** The text of one call's arguments: from its opening parenthesis to the matching close. */
function callArguments(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length && i < open + 6000; i += 1) {
    const ch = source[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") { depth -= 1; if (depth === 0) return source.slice(open, i + 1); }
  }
  return source.slice(open, open + 6000);
}

/** A raw call that has a reason to be raw. */
const HAS_REASON = /\bonDelta\b|\battachments\b|\bimage_url\b|\bworldbookIds\b/;

/** How many raw model calls in this file a declared AI could do instead. */
export function undeclaredAiCalls(source: string): number {
  const code = codeOnly(source);
  let count = 0;
  for (const match of code.matchAll(RAW_CALL)) {
    const open = match.index! + match[0].length - 1;
    if (!HAS_REASON.test(callArguments(code, open))) count += 1;
  }
  return count;
}

export const RAW_AI_CALL_FIX =
  'Declare the AI on the card and call it by name: write_worldbook { name, host: "card", station: { kind: "worker", trigger: { on: "ui" }, task, sees, output, onError } }, '
  + "then `api.callAi(name, input)` in the code. Its job, its model and its answer fields then live on the card, where the creator can see and change them, and the answer is checked before the code gets it. "
  + "Keep `api.ai.complete` only when the reply must stream into your own UI (`onDelta`), the player hands the AI an image, or the code builds the whole message list itself.";

/** What a save of interface code adds to its answer when the file calls a model directly. Empty when there is nothing to say. */
export function rawAiCallNote(filename: string, source: string | undefined): string {
  if (!source) return "";
  const calls = undeclaredAiCalls(source);
  if (calls === 0) return "";
  return ` Saved. Note: "${filename}" calls a model directly with api.ai.complete (${calls} call${calls === 1 ? "" : "s"}) where a declared AI would do. ${RAW_AI_CALL_FIX}`;
}
