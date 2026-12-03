// "It's your turn" / "you were mentioned" for a rules table (POST
// /api/internal/rules-notify, from the game server only). The table decides
// who is away and keeps its own window (game-server rules/room.ts); this side
// keeps one more, so a restarted game server can't send them twice: one
// notice per person, table and kind per NOTICE_WINDOW_MS, through the normal
// notification path (bell, live ping, the player's "Games" switch).
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.js";
import { user, worlds } from "../db/schema.js";
import { notify } from "./notify.js";

export const NOTICE_WINDOW_MS = 10 * 60 * 1000;

export const rulesNotifyInputSchema = z.object({
  roomId: z.string().regex(/^rules:[A-Z0-9]{2,10}$/),
  worldId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  userId: z.string().min(1).max(128),
  kind: z.enum(["turn", "mention"]),
  text: z.string().max(200).optional(),
});
export type RulesNotifyInput = z.infer<typeof rulesNotifyInputSchema>;

/** Plain, one line, short: a card's words in someone's notification bell. */
export function cleanNoticeText(raw: string | undefined): string | null {
  if (!raw) return null;
  const text = Array.from(raw.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim()).slice(0, 140).join("");
  return text || null;
}

/** The dedupe key for one window: the same person, table and kind inside one
 *  window lands on the same key, which the notifications table keeps once. */
export function noticeDedupeKey(input: Pick<RulesNotifyInput, "roomId" | "kind">, now = Date.now()): string {
  return `${input.roomId}:${input.kind}:${Math.floor(now / NOTICE_WINDOW_MS)}`;
}

export interface RulesNotifyDeps {
  loadWorld: (worldId: string) => Promise<{ name: string } | null>;
  userActive: (userId: string) => Promise<boolean>;
  send: typeof notify;
  now?: () => number;
}

const defaultDeps: RulesNotifyDeps = {
  loadWorld: async (worldId) => {
    const [w] = await db.select({ name: worlds.name }).from(worlds).where(eq(worlds.id, worldId)).limit(1);
    return w ?? null;
  },
  userActive: async (userId) => {
    const [u] = await db.select({ banned: user.isBanned }).from(user).where(eq(user.id, userId)).limit(1);
    return !!u && !u.banned;
  },
  send: notify,
};

/** True when a notification was written (false: off, already sent, unknown). */
export async function sendRulesNotice(input: RulesNotifyInput, deps: RulesNotifyDeps = defaultDeps): Promise<boolean> {
  const world = await deps.loadWorld(input.worldId);
  if (!world || !(await deps.userActive(input.userId))) return false;
  const code = input.roomId.slice("rules:".length);
  const text = cleanNoticeText(input.text);
  const payload = {
    kind: input.kind,
    worldId: input.worldId,
    worldName: world.name,
    roomCode: code,
    // The card's page with ?table=: the card's UI seats them again (pendingTable).
    tableUrl: `/app/hub/${encodeURIComponent(input.worldId)}?table=${code}`,
    ...(text ? { text } : {}),
  };
  return deps.send(input.userId, "game_turn", payload, { actorUserId: null, dedupeKey: noticeDedupeKey(input, deps.now?.()) });
}
