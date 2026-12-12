import { and, eq, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { userLibrary } from "../db/schema.js";

/**
 * A card that left Discover after being live (status "unpublished").
 *
 * The platform stops serving it: nobody starts a game on it, and the saves on it can only be reread. What its
 * author offered every player while it was up, taking a copy of their own, stays open to the players who already
 * had the card in their library, as a file or as a copy in My Projects. The copy is the player's own project. It
 * keeps its link to the original, so it cannot be published (lib/remix-publish.ts).
 *
 * Closed: a card whose author did not let others copy it ("let others edit" off), and a banned creator's cards.
 * A card nobody should hold a copy of is deleted by an admin, which removes it for everyone.
 */
export function removedCardOpenToHolders(world: {
  status: string | null;
  allowEdit: boolean | null;
  moderationAction?: string | null;
}): boolean {
  return world.status === "unpublished" && world.allowEdit !== false && world.moderationAction !== "ban_creator";
}

/** Did this player have the card in their library? Primary read: it guards a write. */
export async function holdsInLibrary(userId: string, worldId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: userLibrary.id })
    .from(userLibrary)
    .where(and(eq(userLibrary.userId, userId), eq(userLibrary.worldId, worldId)))
    .limit(1);
  return Boolean(row);
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Per-player rows that name the card beside the save rows. Some are installed by hand, so each is looked for first. */
const BESIDE_A_SAVE = ["world_memories", "player_world_state", "user_world_personas", "user_world_prompts"] as const;
const BY_SESSION = ["story_rooms", "character_life"] as const;

/**
 * The player's saves on a taken-down card follow their copy of it, since on the original they can no longer be
 * played. Moves the save rows and the player's own settings for the card (memories, values kept across
 * playthroughs, persona pin, prompt switches). Returns how many saves moved. A save's state is left as it is: the
 * `worldId` inside it is the card's own id from its definition, which a copy shares, and the engine writes it again
 * on every load (GameStateManager.normalizeState).
 * `copyId` must be a card made in this transaction: nothing of the player's is on it yet, so no row can clash.
 */
export async function moveSavesToCopy(tx: Tx, userId: string, sourceId: string, copyId: string): Promise<number> {
  const names = [...BESIDE_A_SAVE, ...BY_SESSION];
  const present = new Set((await tx.execute(sql`SELECT c.relname AS name FROM pg_class c
    WHERE c.relnamespace = current_schema()::regnamespace AND c.relkind IN ('r','p')
      AND c.relname IN (${sql.join(names.map((n) => sql`${n}`), sql`,`)})`)).rows.map((r) => String(r.name)));

  const moved = await tx.execute(sql`
    UPDATE play_sessions
    SET world_id = ${copyId}
    WHERE user_id = ${userId} AND world_id = ${sourceId} AND NOT ephemeral
    RETURNING id`);
  const saveIds = moved.rows.map((r) => String(r.id));

  for (const table of BESIDE_A_SAVE) {
    if (!present.has(table)) continue;
    await tx.execute(sql`UPDATE ${sql.raw(table)} SET world_id = ${copyId} WHERE user_id = ${userId} AND world_id = ${sourceId}`);
  }
  if (saveIds.length > 0) {
    for (const table of BY_SESSION) {
      if (!present.has(table)) continue;
      await tx.execute(sql`UPDATE ${sql.raw(table)} SET world_id = ${copyId}
        WHERE world_id = ${sourceId} AND session_id IN (${sql.join(saveIds.map((id) => sql`${id}`), sql`,`)})`);
    }
  }
  return saveIds.length;
}
