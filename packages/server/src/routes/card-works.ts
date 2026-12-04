import { Hono } from "hono";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { cardWorkLikes, cardWorks, reports } from "../db/schema.js";
import { authMiddleware } from "../middleware/auth.js";
import { slidingWindowCheck } from "../middleware/rate-limit.js";
import { resolveImageCdn } from "../lib/cdn-url.js";
import { cardKeyFor, cleanBoardName } from "./leaderboards.js";

/**
 * A card's own gallery: what players make inside the card (a tank, a level, a
 * build) and share there for others to use, like and remix. The card decides
 * what a work is (`data`, any JSON) and draws the gallery itself; the platform
 * keeps the works, the likes, who made them, and who may remove them.
 *
 *   GET    /api/card-works/:worldId/:kind?sort=new|top&mine=1&limit=24&offset=0
 *   GET    /api/card-works/:worldId/:kind/:id            (with data)
 *   POST   /api/card-works/:worldId/:kind                { name, data, meta? }
 *   PUT    /api/card-works/:worldId/:kind/:id            { name?, data?, meta? }   (its maker)
 *   DELETE /api/card-works/:worldId/:kind/:id            (its maker, or the card's team)
 *   PUT    /api/card-works/:worldId/:kind/:id/like       { liked }
 *   POST   /api/card-works/:worldId/:kind/:id/report     { reason? }
 *
 * Keyed like leaderboards (routes/leaderboards.ts): every language version
 * shares one gallery, and a card in development keeps its own (`draft:`).
 * Who may see and add works is who may play the card.
 */
export const cardWorkRoutes = new Hono<{ Variables: { user: { id: string } } }>();
cardWorkRoutes.use("*", authMiddleware);

export const WORK_DATA_MAX_CHARS = 64 * 1024;
const WORK_META_MAX_CHARS = 1000;
const WORK_NAME_MAX = 60;
/** Works one person may keep per card and kind. */
export const WORKS_PER_PERSON = 30;
const SAVES_PER_MINUTE = 10;
const LIST_MAX = 50;
/** Reports from this many people hide a work until the card's team looks. */
export const WORK_HIDE_AT_REPORTS = 3;

function cleanName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return name && [...name].length <= WORK_NAME_MAX ? name : null;
}

function cleanJson(raw: unknown, max: number): { ok: true; value: unknown } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  let text: string | undefined;
  try {
    text = JSON.stringify(raw);
  } catch {
    return { ok: false };
  }
  if (!text || text.length > max) return { ok: false };
  return { ok: true, value: JSON.parse(text) };
}

const bad = (code: string, error: string) => ({ error, code });

/** Neither has blocked the other. */
const notBlocked = (me: string) => sql`NOT EXISTS (
  SELECT 1 FROM user_blocks b
  WHERE (b.blocker_id = ${me} AND b.blocked_id = w.user_id) OR (b.blocker_id = w.user_id AND b.blocked_id = ${me}))`;

/** What a player may see or act on: not blocked either way, and not hidden by reports unless it is
 *  theirs or they are on the card's team (who decide what to remove). */
const visible = (me: string, team: boolean) =>
  team ? notBlocked(me) : sql`${notBlocked(me)} AND (w.reports < ${WORK_HIDE_AT_REPORTS} OR w.user_id = ${me})`;

type Row = {
  id: string; name: string; meta: unknown; data?: unknown; likes: number; reports: number;
  userId: string; authorName: string | null; authorImage: string | null;
  liked: boolean; createdAt: Date | string; updatedAt: Date | string;
};

function present(r: Row, me: string, withData: boolean) {
  return {
    id: r.id,
    name: r.name,
    meta: r.meta ?? null,
    ...(withData ? { data: r.data ?? null } : {}),
    author: { name: r.authorName ?? "", image: r.authorImage ? resolveImageCdn(r.authorImage) : null },
    likes: Number(r.likes),
    liked: r.liked === true,
    mine: r.userId === me,
    createdAt: new Date(r.createdAt).toISOString(),
    updatedAt: new Date(r.updatedAt).toISOString(),
  };
}

const selectRows = (me: string, withData: boolean) => sql`
  SELECT w.id, w.name, w.meta, ${withData ? sql`w.data,` : sql``} w.likes, w.reports, w.user_id AS "userId",
         u.name AS "authorName", u.image AS "authorImage",
         EXISTS (SELECT 1 FROM card_work_likes l WHERE l.work_id = w.id AND l.user_id = ${me}) AS "liked",
         w.created_at AS "createdAt", w.updated_at AS "updatedAt"
  FROM card_works w JOIN "user" u ON u.id = w.user_id`;

async function cardFor(worldId: string, kindRaw: string, me: string) {
  const kind = cleanBoardName(decodeURIComponent(kindRaw));
  if (!kind) return { error: { status: 400 as const, body: bad("bad-kind", "A kind is 1 to 40 characters") } };
  const card = await cardKeyFor(worldId, me);
  if (!card) return { error: { status: 404 as const, body: bad("not-found", "Card not found") } };
  return { kind, key: card.key, team: card.team };
}

cardWorkRoutes.get("/:worldId/:kind", async (c) => {
  const me = c.get("user").id;
  const card = await cardFor(c.req.param("worldId"), c.req.param("kind"), me);
  if ("error" in card) return c.json(card.error!.body, card.error!.status);
  const sort = c.req.query("sort") === "top" ? "top" : "new";
  const mine = c.req.query("mine") === "1";
  const limit = Math.max(1, Math.min(LIST_MAX, Number(c.req.query("limit")) || 24));
  const offset = Math.max(0, Math.min(10_000, Number(c.req.query("offset")) || 0));
  const result = await db.execute(sql`${selectRows(me, false)}
    WHERE w.card_key = ${card.key} AND w.kind = ${card.kind}
      ${mine ? sql`AND w.user_id = ${me}` : sql`AND ${notBlocked(me)}`}
      ${card.team || mine ? sql`` : sql`AND (w.reports < ${WORK_HIDE_AT_REPORTS} OR w.user_id = ${me})`}
    ORDER BY ${sort === "top" ? sql`w.likes DESC, w.created_at DESC` : sql`w.created_at DESC`}
    LIMIT ${limit + 1} OFFSET ${offset}`);
  const rows = result.rows as Row[];
  c.header("Cache-Control", "no-store");
  return c.json({
    data: {
      works: rows.slice(0, limit).map((r) => present(r, me, false)),
      more: rows.length > limit,
      canModerate: card.team,
    },
  });
});

cardWorkRoutes.get("/:worldId/:kind/:id", async (c) => {
  const me = c.get("user").id;
  const card = await cardFor(c.req.param("worldId"), c.req.param("kind"), me);
  if ("error" in card) return c.json(card.error!.body, card.error!.status);
  const result = await db.execute(sql`${selectRows(me, true)}
    WHERE w.id = ${c.req.param("id")} AND w.card_key = ${card.key} AND w.kind = ${card.kind} AND ${visible(me, card.team)}`);
  const row = result.rows[0] as Row | undefined;
  if (!row) return c.json(bad("no-such-work", "No such work"), 404);
  c.header("Cache-Control", "no-store");
  return c.json({ data: present(row, me, true) });
});

async function readBody(c: { req: { json: () => Promise<unknown> } }) {
  return (await c.req.json().catch(() => null)) as { name?: unknown; data?: unknown; meta?: unknown } | null;
}

cardWorkRoutes.post("/:worldId/:kind", async (c) => {
  const me = c.get("user").id;
  const body = await readBody(c);
  const name = cleanName(body?.name);
  if (!name) return c.json(bad("bad-name", `A name is 1 to ${WORK_NAME_MAX} characters`), 400);
  const data = cleanJson(body?.data, WORK_DATA_MAX_CHARS);
  if (!data.ok || data.value === null) return c.json(bad("bad-data", `data must be JSON under ${WORK_DATA_MAX_CHARS} characters`), 400);
  const meta = cleanJson(body?.meta, WORK_META_MAX_CHARS);
  if (!meta.ok) return c.json(bad("bad-meta", `meta must be JSON under ${WORK_META_MAX_CHARS} characters`), 400);
  const card = await cardFor(c.req.param("worldId"), c.req.param("kind"), me);
  if ("error" in card) return c.json(card.error!.body, card.error!.status);
  if (await slidingWindowCheck(`card-works:${me}`, SAVES_PER_MINUTE, 60_000)) return c.json(bad("rate-limited", "Too many at once"), 429);
  const count = Number(((await db.execute(sql`SELECT count(*)::int AS n FROM card_works WHERE card_key = ${card.key} AND kind = ${card.kind} AND user_id = ${me}`)).rows[0] as { n?: number } | undefined)?.n ?? 0);
  if (count >= WORKS_PER_PERSON) return c.json(bad("too-many", `At most ${WORKS_PER_PERSON} per person: remove one first`), 409);
  const [row] = await db.insert(cardWorks).values({ cardKey: card.key, kind: card.kind, userId: me, name, data: data.value, meta: meta.value }).returning();
  const result = await db.execute(sql`${selectRows(me, true)} WHERE w.id = ${row!.id}`);
  return c.json({ data: present(result.rows[0] as Row, me, true) }, 201);
});

cardWorkRoutes.put("/:worldId/:kind/:id", async (c) => {
  const me = c.get("user").id;
  const body = await readBody(c);
  const card = await cardFor(c.req.param("worldId"), c.req.param("kind"), me);
  if ("error" in card) return c.json(card.error!.body, card.error!.status);
  const patch: Partial<typeof cardWorks.$inferInsert> = {};
  if (body?.name !== undefined) {
    const name = cleanName(body.name);
    if (!name) return c.json(bad("bad-name", `A name is 1 to ${WORK_NAME_MAX} characters`), 400);
    patch.name = name;
  }
  if (body?.data !== undefined) {
    const data = cleanJson(body.data, WORK_DATA_MAX_CHARS);
    if (!data.ok || data.value === null) return c.json(bad("bad-data", `data must be JSON under ${WORK_DATA_MAX_CHARS} characters`), 400);
    patch.data = data.value;
  }
  if (body?.meta !== undefined) {
    const meta = cleanJson(body.meta, WORK_META_MAX_CHARS);
    if (!meta.ok) return c.json(bad("bad-meta", `meta must be JSON under ${WORK_META_MAX_CHARS} characters`), 400);
    patch.meta = meta.value;
  }
  if (await slidingWindowCheck(`card-works:${me}`, SAVES_PER_MINUTE, 60_000)) return c.json(bad("rate-limited", "Too many at once"), 429);
  const id = c.req.param("id");
  const updated = await db.update(cardWorks).set({ ...patch, updatedAt: new Date() })
    .where(and(eq(cardWorks.id, id), eq(cardWorks.cardKey, card.key), eq(cardWorks.kind, card.kind), eq(cardWorks.userId, me)))
    .returning();
  if (!updated.length) return c.json(bad("not-yours", "Only its maker can change it"), 403);
  const result = await db.execute(sql`${selectRows(me, true)} WHERE w.id = ${id}`);
  return c.json({ data: present(result.rows[0] as Row, me, true) });
});

cardWorkRoutes.delete("/:worldId/:kind/:id", async (c) => {
  const me = c.get("user").id;
  const card = await cardFor(c.req.param("worldId"), c.req.param("kind"), me);
  if ("error" in card) return c.json(card.error!.body, card.error!.status);
  const id = c.req.param("id");
  const removed = await db.delete(cardWorks)
    .where(and(eq(cardWorks.id, id), eq(cardWorks.cardKey, card.key), eq(cardWorks.kind, card.kind), card.team ? sql`true` : eq(cardWorks.userId, me)))
    .returning();
  if (!removed.length) return c.json(bad("not-yours", "Only its maker or the card's team can remove it"), 403);
  return c.json({ data: { removed: true } });
});

cardWorkRoutes.put("/:worldId/:kind/:id/like", async (c) => {
  const me = c.get("user").id;
  const body = (await c.req.json().catch(() => null)) as { liked?: unknown } | null;
  if (typeof body?.liked !== "boolean") return c.json(bad("bad-request", "liked must be a boolean"), 400);
  const card = await cardFor(c.req.param("worldId"), c.req.param("kind"), me);
  if ("error" in card) return c.json(card.error!.body, card.error!.status);
  const id = c.req.param("id");
  const seen = await db.execute(sql`SELECT w.id FROM card_works w
    WHERE w.id = ${id} AND w.card_key = ${card.key} AND w.kind = ${card.kind} AND ${visible(me, card.team)} LIMIT 1`);
  if (!seen.rows.length) return c.json(bad("no-such-work", "No such work"), 404);
  if (await slidingWindowCheck(`card-works-like:${me}`, 60, 60_000)) return c.json(bad("rate-limited", "Too many at once"), 429);
  if (body.liked) {
    const added = await db.insert(cardWorkLikes).values({ workId: id, userId: me }).onConflictDoNothing().returning();
    if (added.length) await db.update(cardWorks).set({ likes: sql`${cardWorks.likes} + 1` }).where(eq(cardWorks.id, id));
  } else {
    const gone = await db.delete(cardWorkLikes).where(and(eq(cardWorkLikes.workId, id), eq(cardWorkLikes.userId, me))).returning();
    if (gone.length) await db.update(cardWorks).set({ likes: sql`greatest(${cardWorks.likes} - 1, 0)` }).where(eq(cardWorks.id, id));
  }
  const [now] = await db.select({ likes: cardWorks.likes }).from(cardWorks).where(eq(cardWorks.id, id)).limit(1);
  return c.json({ data: { liked: body.liked, likes: now?.likes ?? 0 } });
});

cardWorkRoutes.post("/:worldId/:kind/:id/report", async (c) => {
  const me = c.get("user").id;
  const body = (await c.req.json().catch(() => null)) as { reason?: unknown } | null;
  const reason = typeof body?.reason === "string" && body.reason.trim() ? body.reason.trim().slice(0, 500) : "inappropriate";
  const card = await cardFor(c.req.param("worldId"), c.req.param("kind"), me);
  if ("error" in card) return c.json(card.error!.body, card.error!.status);
  const id = c.req.param("id");
  // A block either way keeps the work out of reach, so its author can't be reported by someone they blocked.
  const found = await db.execute(sql`
    SELECT w.id, w.user_id AS "userId" FROM card_works w
    WHERE w.id = ${id} AND w.card_key = ${card.key} AND w.kind = ${card.kind} AND ${notBlocked(me)} LIMIT 1`);
  const work = found.rows[0] as { id: string; userId: string } | undefined;
  if (!work) return c.json(bad("no-such-work", "No such work"), 404);
  if (work.userId === me) return c.json(bad("own-work", "That is your own"), 400);
  if (await slidingWindowCheck(`card-works-report:${me}`, 10, 60_000)) return c.json(bad("rate-limited", "Too many at once"), 429);
  // One report per person; the count hides the work at WORK_HIDE_AT_REPORTS.
  const added = await db.insert(reports).values({ reporterId: me, targetType: "card_work", targetId: id, reason })
    .onConflictDoNothing().returning();
  if (added.length) await db.update(cardWorks).set({ reports: sql`${cardWorks.reports} + 1` }).where(eq(cardWorks.id, id));
  return c.json({ data: { reported: true } });
});
