// A person's id on one card, for things other players can see (leaderboard
// rows here, seats at the card's rules tables in the game server): stable for
// that person on that card in every language version, different on every
// other card, and not reversible to their account id.
//
// The game server computes the same id for rules-table seats
// (packages/game-server/src/rules/player-id.ts), keyed by the same ticket
// secret, so a card can match a leaderboard row to a seat. Change both together.
import { createHmac } from "node:crypto";

/** The card key ids are made for: the card's language group, else its id.
 *  A draft and the published card share it (a tester keeps their id). */
export function playerIdCardKey(world: { id: string; languageGroupId?: string | null }): string {
  return world.languageGroupId ?? world.id;
}

function ticketSecret(): string {
  return process.env.GAME_TICKET_SECRET ?? (process.env.NODE_ENV === "production" ? "" : "dev-secret");
}

/** `p` + 12 hex digits of HMAC("rules-player-id\n" + ticket secret, "<cardKey>\n<userId>"). */
export function cardPlayerId(cardKey: string, userId: string, secret: string = ticketSecret()): string {
  return "p" + createHmac("sha256", `rules-player-id\n${secret}`).update(`${cardKey}\n${userId}`).digest("hex").slice(0, 12);
}
