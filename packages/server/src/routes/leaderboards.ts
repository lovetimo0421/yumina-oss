import { Hono } from "hono";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { cardLeaderboardEntries, cardLeaderboards, worlds } from "../db/schema.js";
import { authMiddleware } from "../middleware/auth.js";
import { slidingWindowCheck } from "../middleware/rate-limit.js";
import { cardPlayerId } from "../lib/player-id.js";
import { listFriends } from "../lib/friends.js";
import { resolveImageCdn } from "../lib/cdn-url.js";
import { rulesPlayAccessSql } from "../lib/rules-room.js";
import { canEditWorldSql } from "../lib/world-collaborators.js";

/**
 * A card's own high-score boards, the way Steam does leaderboards: the card
 * names a board and submits scores from its own interface; the platform keeps
 * each player's best, ranks them, and hands back slices (top, around me,
 * friends). How a board looks is the card's business.
 *
 *   POST   /api/leaderboards/:worldId/:board   { score, details?, order? }
 *   GET    /api/leaderboards/:worldId/:board?range=top|around|friends&limit=10
 *   DELETE /api/leaderboards/:worldId/:board/entries/:playerId   (the card's team)
 *   DELETE /api/leaderboards/:worldId/:board                     (the card's team: reset)
 *
 * Each row carries a `playerId`: stable for one player on one card, the same
 * on every board of it, and meaningless anywhere else (a salted hash, never
 * the account id). A card tells two players with one name apart by it, and
 * its team removes a row by it.
 */
export const leaderboardRoutes = new Hono<{ Variables: { user: { id: string } } }>();
leaderboardRoutes.use("*", authMiddleware);

export const LEADERBOARD_MAX_BOARDS = 20;
const SCORE_LIMIT = 1e15;
const DETAILS_MAX_CHARS = 500;
const SUBMITS_PER_MINUTE = 30;
const LIST_MAX = 50;

/** A board's name: 1–40 characters, no control characters. */
export function cleanBoardName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return name && [...name].length <= 40 ? name : null;
}

/**
 * The board's owner: the card's language group, so every language version
 * shares one board. A card still in development keeps its boards apart
 * (`draft:`), so test scores never land on the boards players see once it is
 * published. Who may use them is who may play the card: everyone on a
 * published card, the creator, editors and testers on a draft.
 */
export async function cardKeyFor(worldId: string, userId: string): Promise<{ key: string; idKey: string; team: boolean } | null> {
  const [w] = await db
    .select({
      id: worlds.id, group: worlds.languageGroupId, status: worlds.status, isPublished: worlds.isPublished,
      mayPlay: rulesPlayAccessSql(userId), team: sql<boolean>`(${canEditWorldSql(userId)})`,
    })
    .from(worlds)
    .where(eq(worlds.id, worldId))
    .limit(1);
  if (!w || !w.mayPlay) return null;
  const published = w.status === "published" || w.isPublished === true;
  const group = w.group ?? w.id;
  // Player ids use the group alone: a tester keeps theirs from the draft to
  // the published card, and it matches their seat at the card's rules tables.
  return { key: published ? group : `draft:${group}`, idKey: group, team: w.team === true };
}

/** A row's player id: the same id the card's rules tables give this person (lib/player-id.ts). */
export const playerIdFor = (idKey: string, userId: string) => cardPlayerId(idKey, userId);

type Row = { userId: string; name: string | null; image: string | null; score: number; details: unknown; rank: number };

function present(rows: readonly Row[], meId: string, idKey: string) {
  return rows.map((r) => ({
    rank: Number(r.rank),
    playerId: playerIdFor(idKey, r.userId),
    name: r.name ?? "",
    image: r.image ? resolveImageCdn(r.image) : null,
    score: Number(r.score),
    details: r.details ?? null,
    me: r.userId === meId,
  }));
}

/** Every entry on the board with its rank (ties share one), best first. */
const ranked = (cardKey: string, board: string, ascending: boolean) => sql`
  SELECT e.user_id AS "userId", u.name AS "name", u.image AS "image", e.score AS "score", e.details AS "details",
         rank() OVER (ORDER BY ${ascending ? sql`e.score ASC` : sql`e.score DESC`}) AS "rank", e.updated_at
  FROM card_leaderboard_entries e
  JOIN "user" u ON u.id = e.user_id
  WHERE e.card_key = ${cardKey} AND e.board = ${board}`;

leaderboardRoutes.post("/:worldId/:board", async (c) => {
  const me = c.get("user").id;
  const board = cleanBoardName(decodeURIComponent(c.req.param("board")));
  if (!board) return c.json({ error: "Board names are 1 to 40 characters", code: "bad-board" }, 400);
  const body = (await c.req.json().catch(() => null)) as { score?: unknown; details?: unknown; order?: unknown } | null;
  const score = typeof body?.score === "number" ? body.score : Number.NaN;
  if (!Number.isFinite(score) || Math.abs(score) > SCORE_LIMIT) return c.json({ error: "The score must be a number", code: "bad-score" }, 400);
  let details: unknown = null;
  if (body?.details !== undefined && body.details !== null) {
    const text = JSON.stringify(body.details);
    if (!text || text.length > DETAILS_MAX_CHARS) return c.json({ error: `Details must be JSON under ${DETAILS_MAX_CHARS} characters`, code: "bad-details" }, 400);
    details = JSON.parse(text);
  }
  const card = await cardKeyFor(c.req.param("worldId"), me);
  if (!card) return c.json({ error: "Card not found", code: "not-found" }, 404);
  const cardKey = card.key;
  const limited = await slidingWindowCheck(`leaderboard:${me}`, SUBMITS_PER_MINUTE, 60_000);
  if (limited) return c.json({ error: "Too many scores at once", code: "rate-limited" }, 429);

  // The board's order is set by its first score and never changes.
  let [meta] = await db.select().from(cardLeaderboards).where(and(eq(cardLeaderboards.cardKey, cardKey), eq(cardLeaderboards.board, board))).limit(1);
  if (!meta) {
    const boards = Number(((await db.execute(sql`SELECT count(*)::int AS boards FROM card_leaderboards WHERE card_key = ${cardKey}`)).rows[0] as { boards?: number } | undefined)?.boards ?? 0);
    if (boards >= LEADERBOARD_MAX_BOARDS) return c.json({ error: `A card has at most ${LEADERBOARD_MAX_BOARDS} boards`, code: "too-many-boards" }, 409);
    await db.insert(cardLeaderboards).values({ cardKey, board, ascending: body?.order === "asc" }).onConflictDoNothing();
    [meta] = await db.select().from(cardLeaderboards).where(and(eq(cardLeaderboards.cardKey, cardKey), eq(cardLeaderboards.board, board))).limit(1);
  }
  const ascending = meta!.ascending;

  const [prev] = await db
    .select({ score: cardLeaderboardEntries.score })
    .from(cardLeaderboardEntries)
    .where(and(eq(cardLeaderboardEntries.cardKey, cardKey), eq(cardLeaderboardEntries.board, board), eq(cardLeaderboardEntries.userId, me)))
    .limit(1);
  const better = !prev || (ascending ? score < prev.score : score > prev.score);
  if (better) {
    await db
      .insert(cardLeaderboardEntries)
      .values({ cardKey, board, userId: me, score, details, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: [cardLeaderboardEntries.cardKey, cardLeaderboardEntries.board, cardLeaderboardEntries.userId],
        set: { score, details, updatedAt: new Date() },
        where: ascending ? sql`${cardLeaderboardEntries.score} > ${score}` : sql`${cardLeaderboardEntries.score} < ${score}`,
      });
  }
  const best = better ? score : prev!.score;
  const result = await db.execute(sql`
    SELECT
      (SELECT count(*)::int FROM card_leaderboard_entries WHERE card_key = ${cardKey} AND board = ${board}
        AND ${ascending ? sql`score < ${best}` : sql`score > ${best}`}) + 1 AS rank,
      (SELECT count(*)::int FROM card_leaderboard_entries WHERE card_key = ${cardKey} AND board = ${board}) AS total`);
  const row = result.rows[0] as { rank: number; total: number };
  return c.json({ data: { best, improved: better, rank: Number(row.rank), total: Number(row.total), order: ascending ? "asc" : "desc", playerId: playerIdFor(card.idKey, me) } });
});

leaderboardRoutes.get("/:worldId/:board", async (c) => {
  const me = c.get("user").id;
  const board = cleanBoardName(decodeURIComponent(c.req.param("board")));
  if (!board) return c.json({ error: "Board names are 1 to 40 characters", code: "bad-board" }, 400);
  const card = await cardKeyFor(c.req.param("worldId"), me);
  if (!card) return c.json({ error: "Card not found", code: "not-found" }, 404);
  const cardKey = card.key;
  const range = c.req.query("range") === "around" ? "around" : c.req.query("range") === "friends" ? "friends" : "top";
  const limit = Math.max(1, Math.min(LIST_MAX, Number(c.req.query("limit")) || 10));
  const [meta] = await db.select().from(cardLeaderboards).where(and(eq(cardLeaderboards.cardKey, cardKey), eq(cardLeaderboards.board, board))).limit(1);
  if (!meta) return c.json({ data: { order: "desc", total: 0, entries: [], me: null, canModerate: card.team } });
  const base = ranked(cardKey, board, meta.ascending);

  const meRow = ((await db.execute(sql`SELECT "rank", "score" FROM (${base}) t WHERE "userId" = ${me}`)).rows[0] ?? null) as { rank: number; score: number } | null;
  const total = Number(((await db.execute(sql`SELECT count(*)::int AS n FROM card_leaderboard_entries WHERE card_key = ${cardKey} AND board = ${board}`)).rows[0] as { n: number }).n);

  let rows: Row[];
  if (range === "friends") {
    const ids = [me, ...(await listFriends(me)).map((f) => f.id)];
    rows = (await db.execute(sql`SELECT * FROM (${base}) t WHERE "userId" IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)}) ORDER BY "rank", updated_at LIMIT ${limit}`)).rows as Row[];
  } else if (range === "around" && meRow) {
    const offset = Math.max(0, Number(meRow.rank) - 1 - Math.floor(limit / 2));
    rows = (await db.execute(sql`SELECT * FROM (${base}) t ORDER BY "rank", updated_at OFFSET ${offset} LIMIT ${limit}`)).rows as Row[];
  } else {
    rows = (await db.execute(sql`SELECT * FROM (${base}) t ORDER BY "rank", updated_at LIMIT ${limit}`)).rows as Row[];
  }
  return c.json({
    data: {
      order: meta.ascending ? "asc" : "desc",
      total,
      entries: present(rows, me, card.idKey),
      me: meRow ? { rank: Number(meRow.rank), score: Number(meRow.score), playerId: playerIdFor(card.idKey, me) } : null,
      canModerate: card.team,
    },
  });
});

/** The card's team (creator and editors) keeps its boards clean. */
async function teamCardKey(worldId: string, me: string): Promise<{ key: string; idKey: string } | { status: 403 | 404 | 429; body: { error: string; code: string } }> {
  const card = await cardKeyFor(worldId, me);
  if (!card) return { status: 404 as const, body: { error: "Card not found", code: "not-found" } };
  if (!card.team) return { status: 403 as const, body: { error: "Only the card's creator and editors can do that", code: "not-team" } };
  if (await slidingWindowCheck(`leaderboard-mod:${me}`, 60, 60_000)) return { status: 429 as const, body: { error: "Too many changes at once", code: "rate-limited" } };
  return { key: card.key, idKey: card.idKey };
}

// DELETE /:worldId/:board/entries/:playerId: remove one player's row (a cheat, a joke name).
leaderboardRoutes.delete("/:worldId/:board/entries/:playerId", async (c) => {
  const me = c.get("user").id;
  const board = cleanBoardName(decodeURIComponent(c.req.param("board")));
  const playerId = c.req.param("playerId");
  if (!board || !/^p[0-9a-f]{12}$/.test(playerId)) return c.json({ error: "Bad board or player", code: "bad-request" }, 400);
  const card = await teamCardKey(c.req.param("worldId"), me);
  if (!("key" in card)) return c.json(card.body, card.status);
  // Ids are an HMAC, not reversible: find the row among the board's players.
  const players = await db.select({ userId: cardLeaderboardEntries.userId }).from(cardLeaderboardEntries)
    .where(and(eq(cardLeaderboardEntries.cardKey, card.key), eq(cardLeaderboardEntries.board, board)));
  const target = players.find((p) => playerIdFor(card.idKey, p.userId) === playerId);
  if (!target) return c.json({ data: { removed: 0 } });
  const result = await db.execute(sql`DELETE FROM card_leaderboard_entries
    WHERE card_key = ${card.key} AND board = ${board} AND user_id = ${target.userId} RETURNING 1`);
  return c.json({ data: { removed: result.rows.length } });
});

// DELETE /:worldId/:board: reset a board. Every row and its order go.
leaderboardRoutes.delete("/:worldId/:board", async (c) => {
  const me = c.get("user").id;
  const board = cleanBoardName(decodeURIComponent(c.req.param("board")));
  if (!board) return c.json({ error: "Board names are 1 to 40 characters", code: "bad-board" }, 400);
  const card = await teamCardKey(c.req.param("worldId"), me);
  if (!("key" in card)) return c.json(card.body, card.status);
  const result = await db.execute(sql`DELETE FROM card_leaderboard_entries WHERE card_key = ${card.key} AND board = ${board} RETURNING 1`);
  await db.delete(cardLeaderboards).where(and(eq(cardLeaderboards.cardKey, card.key), eq(cardLeaderboards.board, board)));
  return c.json({ data: { removed: result.rows.length } });
});
