import { and, eq, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { messageReasoning } from "../db/schema.js";

/** Long enough for any real think; a runaway one keeps its start. */
export const MAX_REASONING_CHARS = 60_000;

/** Add streamed thinking to what this reply has so far, within the cap. */
export function addThought(sofar: string, chunk: string): string {
  if (sofar.length >= MAX_REASONING_CHARS) return sofar;
  return (sofar + chunk).slice(0, MAX_REASONING_CHARS);
}

/**
 * Keep a reply's thinking so the player can open it after the reply ends.
 * `append` is for Continue, which extends the same swipe. Best effort: a
 * failure is logged and never fails the turn.
 */
export async function saveReasoning(messageId: string, swipeCreatedAt: string, text: string, append = false): Promise<boolean> {
  const content = text.trim();
  if (!content) return false;
  try {
    await db.insert(messageReasoning)
      .values({ messageId, swipeCreatedAt, content })
      .onConflictDoUpdate({
        target: [messageReasoning.messageId, messageReasoning.swipeCreatedAt],
        set: {
          content: append
            ? sql`left(${messageReasoning.content} || chr(10) || chr(10) || excluded.content, ${MAX_REASONING_CHARS})`
            : sql`excluded.content`,
        },
      });
    return true;
  } catch (err) {
    console.warn(`[Reasoning] could not save for ${messageId}: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

export async function loadReasoning(messageId: string, swipeCreatedAt: string): Promise<string | null> {
  const [row] = await db.select({ content: messageReasoning.content })
    .from(messageReasoning)
    .where(and(eq(messageReasoning.messageId, messageId), eq(messageReasoning.swipeCreatedAt, swipeCreatedAt)))
    .limit(1);
  return row?.content ?? null;
}
