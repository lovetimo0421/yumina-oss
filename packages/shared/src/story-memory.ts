/**
 * Story memory: how much of the conversation is sent word for word.
 *
 * This is the one memory dial a player is asked to set. What a PLAN buys is
 * how much of the WORLD we carry (`memoryCap`), which is charged separately
 * and is never trimmed to make room for chat.
 *
 * ── Why the default is not simply 16,000 ──────────────────────────────
 *
 * Every account that predates this setting is running whatever `maxContext`
 * they have, which for most people is the 200,000 default bounded by their
 * plan. Resolving an absent `storyMemory` to 16,000 would cut those prompts
 * the moment the code deploys: a large, silent quality change to people who
 * never asked for it. Owner decision 2026-09-22: new accounts start at
 * 16,000, everyone else keeps what they have until they move the dial
 * themselves, and the announcement is what invites them to.
 *
 * So an ABSENT value means "not chosen yet" and resolves by account age.
 * An EXPLICIT value always wins, on any account, whatever the flag says —
 * that is what makes the announcement actionable before the flag is flipped.
 */

/** Suggested and new-account default. */
export const SUGGESTED_STORY_MEMORY = 16_000;
export const MIN_STORY_MEMORY = 2_048;
/**
 * The most a player may ask for. It matches the overall limit's own maximum
 * (`maxContext` in ai-generation.ts), so the dial never stops below what a
 * model can read: a turn still caps it at the overall limit in force, which
 * the server has already clamped to the plan and to the model's window.
 * It was 200,000 until 2026-12-05, which cut own-key players on larger
 * models short.
 */
export const MAX_STORY_MEMORY = 2_000_000;

export interface StoryMemoryInput {
  /** What the account has saved, if it has ever chosen. */
  saved?: number | null;
  /** The account's overall per-request ceiling, already clamped to the plan. */
  maxContext: number;
  /** When the account was created. */
  accountCreatedAt?: Date | null;
  /**
   * Accounts created at or after this instant default to the suggestion.
   * `null` (env unset) = nobody is moved by default, so the code can ship
   * dark and the behaviour change is a separate, revertible env flip.
   */
  newAccountsFrom?: Date | null;
  /**
   * The default for accounts that predate `newAccountsFrom` and never chose.
   * `null` (env unset) = they keep their whole window, as before. Owner
   * decision 2026-10-19: a long-context account resends up to its whole plan
   * window every turn (Diamond/Ascendant spend two thirds of their credits on
   * turns over 50k tokens), so carried-over accounts move to 32,000 paired
   * with the story summary folding in what falls out of the window.
   */
  carriedOverDefault?: number | null;
}

export interface StoryMemoryResolution {
  /** Tokens of conversation kept word for word. */
  tokens: number;
  /** How we got there, for logs and for the settings UI to explain itself. */
  source: "chosen" | "new-account-default" | "carried-over-default" | "carried-over";
}

/**
 * Resolve the effective story memory for one turn.
 *
 * Never returns more than `maxContext`: the overall ceiling still wins, so a
 * Free account that chose 2,000,000 is still bounded by its 64,000 plan cap.
 */
export function resolveStoryMemory(input: StoryMemoryInput): StoryMemoryResolution {
  const ceiling = Math.max(MIN_STORY_MEMORY, Math.floor(input.maxContext));
  const cap = (n: number) => Math.min(ceiling, Math.max(MIN_STORY_MEMORY, Math.floor(n)));

  if (typeof input.saved === "number" && Number.isFinite(input.saved) && input.saved > 0) {
    return { tokens: cap(input.saved), source: "chosen" };
  }

  const from = input.newAccountsFrom;
  const created = input.accountCreatedAt;
  const isNewAccount =
    !!from && !!created && Number.isFinite(created.getTime()) && created.getTime() >= from.getTime();

  if (isNewAccount) return { tokens: cap(SUGGESTED_STORY_MEMORY), source: "new-account-default" };
  const carried = input.carriedOverDefault;
  return typeof carried === "number" && Number.isFinite(carried) && carried > 0
    ? { tokens: cap(carried), source: "carried-over-default" }
    : { tokens: ceiling, source: "carried-over" };
}
