import { DEFAULT_BACKGROUND_MODEL, DEFAULT_SUMMARY_RUN_MODEL } from "@yumina/shared";

// Models for background AIs nobody picked a model for. Their own module so
// role-model.ts can read them without importing the jobs that use them.

// Cheap, fast, CJK-aware background summarizer. Aligns its tokenizer with the
// default CJK-aware play model (anthropic/claude-sonnet-4.6) so the compaction
// window and the prompt budget agree on Chinese token counts. (Was
// x-ai/grok-4.1-fast, now deprecated → silently redirected to the ~20x-pricier
// x-ai/grok-4.20; see DEPRECATED_MODEL_REDIRECTS in routes/messages.ts.)
export const DEFAULT_STORY_SUMMARY_MODEL = DEFAULT_BACKGROUND_MODEL;

// See DEFAULT_STORY_SUMMARY_MODEL: cheap, CJK-aware, and not the deprecated
// x-ai/grok-4.1-fast (which redirects to the ~20x-pricier x-ai/grok-4.20).
export const DEFAULT_SESSION_MEMORY_MODEL = DEFAULT_BACKGROUND_MODEL;

/** What a chat's memory and summary AIs run on when neither the chat nor the
 *  player picked one (see DEFAULT_SUMMARY_RUN_MODEL). The two constants above
 *  stay Flash Lite: they are what the session columns hold, the model a pick
 *  above the player's plan falls back to, and the fallback when this one fails. */
export { DEFAULT_SUMMARY_RUN_MODEL };

/** Every value a chat's memory or summary column holds when nobody picked a
 *  model: the run default, and Flash Lite, which jobs wrote into the columns. */
export const SUMMARY_PLATFORM_DEFAULTS: readonly string[] = [DEFAULT_SUMMARY_RUN_MODEL, DEFAULT_BACKGROUND_MODEL];

/** Models that write longer recaps and memories than the prompts ask for and get
 *  one extra line asking them to be brief. Inkling 2 Mini wrote recaps about 3x
 *  and memories about 2x Flash Lite's length; the line cut that by about a fifth
 *  and was preferred as often (2026-11-26, 20 live chats). */
const BRIEF_SUMMARY_MODELS: ReadonlySet<string> = new Set([DEFAULT_SUMMARY_RUN_MODEL]);

export const BRIEF_RECAP_LINE = "Length: keep this snippet to about 100 words (about 200 characters in Chinese or Japanese). Keep only the facts that change what can happen next.";
export const BRIEF_MEMORY_LINE = "Length: be economical. A new memory should be about 2,000 characters (about 1,000 in Chinese or Japanese); when updating, grow it only by what the new exchanges truly add. One short clause per bullet; drop minor detail.";

/** The prompt with the brevity line added to its system message, for a model that needs it. */
export function withBrevityLine<T extends { role: string; content: unknown }>(model: string, prompt: T[], line: string): T[] {
  if (!BRIEF_SUMMARY_MODELS.has(model)) return prompt;
  let done = false;
  return prompt.map((message) => {
    if (done || message.role !== "system" || typeof message.content !== "string") return message;
    done = true;
    return { ...message, content: `${message.content}
${line}` };
  });
}
