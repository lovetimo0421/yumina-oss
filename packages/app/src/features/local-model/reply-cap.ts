/**
 * How long a reply from a model on the player's own machine may run.
 *
 * The server holds a local reply to 2,048 tokens by default, whatever the
 * player's reply length says: local windows are small, and every token kept
 * for the reply is one the prompt can't use (see LOCAL_MAX_OUTPUT_TOKENS in
 * the server's local-bridge.ts). A player whose model has the room can raise
 * that cap per model here. The server applies the same bound again.
 */

import { LOCAL_CONTEXT } from "./detect";

/** The cap when the player picked none. */
export const LOCAL_REPLY_CAP_DEFAULT = 2048;

const CHOICES = [2048, 4096, 8192, 16_384] as const;

/** The caps a model can be given: none above half the window it runs at. */
export function localReplyCapChoices(contextLength: number | undefined): number[] {
  const window = Math.min(contextLength && contextLength > 0 ? contextLength : LOCAL_CONTEXT, LOCAL_CONTEXT);
  const fitting = CHOICES.filter((n) => n <= window / 2);
  return fitting.length > 0 ? fitting : [LOCAL_REPLY_CAP_DEFAULT];
}

/** The choice to show for a saved cap: itself, or the largest one the model's window still allows. */
export function shownLocalReplyCap(saved: number | undefined, choices: number[]): number {
  const wanted = saved ?? LOCAL_REPLY_CAP_DEFAULT;
  return [...choices].reverse().find((n) => n <= wanted) ?? choices[0]!;
}
