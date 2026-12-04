import { eq } from "drizzle-orm";
import { resolveRequestedMaxContext, type WorldSettings } from "@yumina/engine";
import { aiGenerationConfigSchema, resolveStoryMemory } from "@yumina/shared";
import { readOwn } from "../../db/index.js";
import { user } from "../../db/schema.js";
import { ensureWallet } from "../credit-service.js";
import { env } from "../env.js";
import { clampMaxContextToModel } from "../llm/context-window.js";

/**
 * How much a game turn may carry, by the same rule a chat on yumina.io follows (routes/messages.ts):
 *
 *   maxContext   the card's or the player's context setting (the card's when its author locked it),
 *                capped by the plan's memory on Yumina's models, then by the model's own window;
 *   storyMemory  the player's story-memory dial: how much conversation is sent word for word.
 *
 * A game does not choose either: they are the player's settings on Yumina (Settings → AI) and the card's.
 */
export async function turnMemorySize(args: {
  userId: string;
  settings: Pick<WorldSettings, "maxContext" | "contextPolicy" | "maxTokens"> | undefined;
  model: string;
  /** The player plays on their own key: the plan's cap is not theirs to hit. */
  ownKey: boolean;
}): Promise<{ maxContext: number; storyMemory: number }> {
  const [row] = await (await readOwn(args.userId)).select({ preferences: user.preferences, createdAt: user.createdAt })
    .from(user).where(eq(user.id, args.userId)).limit(1);
  const saved = aiGenerationConfigSchema.partial().safeParse((row?.preferences as { aiConfig?: unknown } | null)?.aiConfig ?? {});
  const config = saved.success ? saved.data : {};
  const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

  const requested = clamp(resolveRequestedMaxContext(args.settings, config.maxContext), 4096, 2_000_000);
  // No account row (a test, a deleted account mid-request): nothing to cap by.
  const cap = args.ownKey || !row ? null : (await ensureWallet(args.userId)).memoryCap;
  const allowed = cap ? Math.min(requested, cap) : requested;
  const maxContext = clampMaxContextToModel(
    allowed, args.model, clamp(config.maxTokens ?? args.settings?.maxTokens ?? 4096, 256, 32768), config.reasoningEffort,
  );
  const at = env.STORY_MEMORY_DEFAULT_AT ? Date.parse(env.STORY_MEMORY_DEFAULT_AT) : Number.NaN;
  const storyMemory = resolveStoryMemory({
    saved: config.storyMemory, maxContext, accountCreatedAt: row?.createdAt ?? null,
    newAccountsFrom: Number.isFinite(at) ? new Date(at) : null, carriedOverDefault: env.STORY_MEMORY_CARRIED_OVER_DEFAULT ?? null,
  }).tokens;
  return { maxContext, storyMemory };
}
