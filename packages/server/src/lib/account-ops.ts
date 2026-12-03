import { and, desc, eq, ilike } from "drizzle-orm";
import { db, readOwn } from "../db/index.js";
import { user, worlds } from "../db/schema.js";
import type { ToolDefinition } from "./llm/types.js";
import { callRoute, creator } from "./mcp/in-process.js";
import { syncSearchDocNormalized } from "./normalize-search.js";
import { CARDS_PER_DAY, canCreateCard } from "./outside-ai-guards.js";
import { canEditWorldSql } from "./world-collaborators.js";
import { normalizeWorldLanguage } from "./world-language.js";
import { checkpointWorld } from "./world-version-store.js";

/**
 * Account ops — for an outside AI signed in as the creator (OAuth), not bound
 * to one card. It lists the creator's cards (including cards shared with them
 * as an editor collaborator), starts new ones, and cleans up unpublished draft
 * cards; every card op (lib/world-ops.ts) then names its card with `card_id`.
 */

const CARD_LANGUAGES = ["en", "zh", "ja", "es", "ko", "id", "ru"] as const;

export const ACCOUNT_OPS: ToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "list_my_cards",
      description: "The creator's cards (including cards shared with them as an editor collaborator), most recently edited first: id, name, language, whether published. Pass a card's id as card_id to every other tool.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Optional: filter by words in the card's title." },
          limit: { type: "number", description: "1-100, default 30." },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_card",
      description: "Start a new, empty, unpublished card owned by the creator and return its id. Set `language` (e.g. 'zh', 'en', 'ja', 'es') so language-aware tools like translate_card work right away.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "The card's title." },
          language: { type: "string", enum: [...CARD_LANGUAGES], description: "Primary language of this card (e.g. 'zh', 'en', 'ja', 'es')." },
        },
        required: ["name"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_draft_card",
      description: "Permanently delete an UNPUBLISHED draft card owned by the creator (for example, a throwaway test card). Published or in-review cards are never deleted here. Always ask the creator before deleting.",
      parameters: {
        type: "object",
        properties: {
          card_id: { type: "string", description: "The unpublished draft card id to delete." },
        },
        required: ["card_id"],
        additionalProperties: false,
      },
    },
  },
];

export async function runAccountOp(args: { userId: string; name: string; input: Record<string, unknown> }): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const { userId, name, input } = args;
  if (name === "list_my_cards") {
    const rawLimit = Math.floor(Number(input.limit));
    const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, rawLimit)) : 30;
    const q = typeof input.query === "string" ? input.query.trim().slice(0, 80).replace(/[%_\\]/g, "\\$&") : "";
    const rows = await (await readOwn(userId))
      .select({
        id: worlds.id,
        name: worlds.name,
        status: worlds.status,
        language: worlds.language,
        creatorId: worlds.creatorId,
        updatedAt: worlds.updatedAt,
      })
      .from(worlds)
      .where(and(canEditWorldSql(userId), ...(q ? [ilike(worlds.name, `%${q}%`)] : [])))
      .orderBy(desc(worlds.updatedAt))
      .limit(limit);
    return {
      ok: true,
      result: rows.map((r) => ({
        id: r.id,
        name: r.name,
        language: r.language ?? null,
        published: r.status === "published",
        ...(r.creatorId !== userId ? { collaborator: true } : {}),
        updatedAt: r.updatedAt,
      })),
    };
  }
  if (name === "create_card") {
    const title = typeof input.name === "string" ? input.name.trim().slice(0, 120) : "";
    if (!title) return { ok: false, error: "Give the card a name." };
    const language = typeof input.language === "string" ? normalizeWorldLanguage(input.language) : null;
    const [owner] = await db.select({ isBanned: user.isBanned }).from(user).where(eq(user.id, userId)).limit(1);
    if (!owner || owner.isBanned) return { ok: false, error: "This account cannot create cards." };
    if (!(await canCreateCard(userId))) {
      return { ok: false, error: `Card limit reached: ${CARDS_PER_DAY} new cards a day. Work on an existing card (list_my_cards) or try tomorrow.` };
    }
    const schema = { name: title, entries: [], variables: [], rules: [], reactions: [], components: [], audioTracks: [], customUI: [], settings: {} };
    const [row] = await db.transaction(async (tx) => {
      const inserted = await tx.insert(worlds).values({
        name: title,
        description: "",
        schema,
        creatorId: userId,
        totalTokens: 0,
        ...(language ? { language } : {}),
      }).returning();
      if (inserted[0]) await checkpointWorld(tx, inserted[0].id, "save");
      return inserted;
    });
    if (!row) return { ok: false, error: "Could not create the card." };
    await syncSearchDocNormalized(db, row.id).catch(() => {});
    return { ok: true, result: { card_id: row.id, name: title, ...(row.language ? { language: row.language } : {}) } };
  }
  if (name === "delete_draft_card") {
    const cardId = typeof input.card_id === "string" ? input.card_id.trim() : "";
    if (!/^[0-9a-f-]{36}$/i.test(cardId)) return { ok: false, error: "Pass card_id of the draft card to delete." };
    const [row] = await (await readOwn(userId))
      .select({ id: worlds.id, name: worlds.name, status: worlds.status, isPublished: worlds.isPublished, creatorId: worlds.creatorId })
      .from(worlds)
      .where(eq(worlds.id, cardId))
      .limit(1);
    if (!row || row.creatorId !== userId) {
      return { ok: false, error: "Draft card not found (only a card's owner can delete it)." };
    }
    if (row.isPublished || row.status !== "draft") {
      return { ok: false, error: `Only unpublished draft cards can be deleted here (this card's status is "${row.status ?? "published"}"). Manage published cards in your Library on the website.` };
    }
    const who = await creator(userId);
    if (!who) return { ok: false, error: "Creator not found." };
    const { worldRoutes } = await import("../routes/worlds.js");
    const deleted = await callRoute(worldRoutes, { method: "DELETE", pattern: "/:id", url: `/${cardId}`, who });
    if (deleted.status >= 400) {
      return { ok: false, error: String(deleted.json?.error ?? `Could not delete draft (${deleted.status}).`) };
    }
    return { ok: true, result: { deleted: true, card_id: cardId, name: row.name } };
  }
  return { ok: false, error: `Unknown tool "${name}".` };
}
