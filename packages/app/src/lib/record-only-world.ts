import type { WorldDefinition } from "@yumina/engine";
import { safeParseWorldDef } from "./utils";

/**
 * The card a read-only save is shown with when the server sends none. A save on a taken-down card comes back
 * with the card's name and cover alone (its content stays on the server), and the chat page cannot draw anything
 * without a card. This is the plainest one: the default interface, no entries, no variables. It shows the
 * messages the player already has and nothing of the card.
 */
export function recordOnlyWorldDef(
  world: { id?: string | null; name?: string | null; schema?: unknown } | null | undefined,
): WorldDefinition | undefined {
  if (!world?.id || world.schema) return undefined;
  return safeParseWorldDef({ version: "19.0.0", id: world.id, name: world.name ?? "", entries: [], variables: [], customUI: [] });
}
