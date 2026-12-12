import { and, eq, like, or, sql } from "drizzle-orm";
import { FIRST_PARTY_GAME_ROOTS } from "@yumina/shared";
import { db } from "../db/index.js";
import { worlds } from "../db/schema.js";
import { appAccessDenial, type OAuthAppClient } from "./oauth-apps.js";
import { canOpenWorldSql } from "./world-collaborators.js";
import { activeWorldTesterSql } from "./world-testers.js";

/**
 * A game still in development signs in only its developer and the testers
 * they name (lib/oauth-apps.ts). A game that plays inside a card has a second
 * list: the people its developer put on that card, as collaborators or as the
 * card's testers. Playing the card means signing in to the game, so they
 * count as the game's testers too. Without this a collaborator who opened the
 * card was refused at the consent page and the game asked them to sign in
 * again, for ever (2026-12-09).
 *
 * The card is tied to the app by its page: the card's `game.path` sits under
 * the same first-party root as one of the app's own return addresses, and the
 * card's creator is the app's developer. A developer can only ever let in
 * people they already invited onto their own card.
 */

/** The first-party game roots this app returns to after sign-in (/senate-hearing, …). */
export function appGameRoots(redirectUris: readonly string[]): string[] {
  const roots = new Set<string>();
  for (const uri of redirectUris) {
    let pathname: string;
    try { pathname = new URL(uri).pathname; } catch { continue; }
    const root = FIRST_PARTY_GAME_ROOTS.find((r) => pathname === r || pathname.startsWith(r + "/"));
    if (root) roots.add(root);
  }
  return [...roots];
}

// Asked on every gateway call such a player makes: remember the answer for a
// moment. Short, so taking someone off the card ends their access promptly.
const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; on: boolean }>();

/** Is `userId` on a card of this app's developer that plays this app's game? */
export async function onGameCardTeam(client: OAuthAppClient, userId: string): Promise<boolean> {
  if (!client.developerApp || !client.ownerId || !userId) return false;
  const roots = appGameRoots(client.redirectUris ?? []);
  if (roots.length === 0) return false;
  const key = `${client.clientId}:${userId}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.on;
  const underRoot = or(...roots.flatMap((root) => [
    eq(worlds.gamePath, root), like(worlds.gamePath, `${root}/%`), like(worlds.gamePath, `${root}?%`),
  ]));
  const [row] = await db.select({ id: worlds.id }).from(worlds)
    .where(and(
      eq(worlds.creatorId, client.ownerId),
      underRoot,
      or(canOpenWorldSql(userId), sql`${activeWorldTesterSql(userId)}`),
    ))
    .limit(1);
  if (cache.size > 5_000) cache.clear();
  cache.set(key, { at: Date.now(), on: Boolean(row) });
  return Boolean(row);
}

/** `appAccessDenial`, with the card's team let into a game in development. */
export async function appAccessDenialFor(
  client: OAuthAppClient,
  userId: string,
): Promise<ReturnType<typeof appAccessDenial>> {
  const denial = appAccessDenial(client, userId);
  if (denial !== "in_development") return denial;
  return (await onGameCardTeam(client, userId)) ? null : denial;
}
