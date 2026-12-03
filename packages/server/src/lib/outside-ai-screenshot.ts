import { makeSignature } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { playSessions } from "../db/schema.js";
import { auth } from "./auth.js";
import { env } from "./env.js";
import { latestReplyRefusal, refusalNote, refusedByNote, resolvePlaytestModel, runPlaytest } from "./studio-tools/playtest-runner.js";
import { describeReport, lookStuckReason, type ShotReport } from "./studio-tools/screenshot-report.js";
import { SCREENSHOT_UI, SCREENSHOTS_PER_HOUR, SHOT_SECRET, SHOT_URL, isScreenshotEnabled } from "./studio-tools/screenshot-tool.js";
import { PLAYTEST_TURNS_PER_HOUR, playtestTurnsLeft, takePlaytestTurns } from "./outside-ai-guards.js";

/**
 * Eyes for an AI that is not ours: the card's real player screen, rendered by
 * the private shot service (packages/screenshot, Microsoft's Playwright image)
 * as the creator would see it. The shot browser signs in with a session made
 * for this one picture and deleted right after.
 */

export { SCREENSHOT_UI, isScreenshotEnabled, SCREENSHOTS_PER_HOUR };

const shotTimes = new Map<string, number[]>();

function takeShot(userId: string): boolean {
  const now = Date.now();
  const recent = (shotTimes.get(userId) ?? []).filter((t) => now - t < 3600_000);
  if (recent.length >= SCREENSHOTS_PER_HOUR) { shotTimes.set(userId, recent); return false; }
  recent.push(now);
  shotTimes.set(userId, recent);
  return true;
}

const VIEWPORTS = { desktop: { width: 1280, height: 800 }, mobile: { width: 390, height: 844 } } as const;

/** Billed turns the presses of one screenshot may cause. */
const MAX_PAID_PRESSES = 3;

function readReport(header: string | null): ShotReport | null {
  if (!header) return null;
  try {
    const parsed = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as ShotReport;
    return Array.isArray(parsed.actions) ? parsed : null;
  } catch { return null; }
}

/** What a look reports when the playthrough stays open: the card's AI and the words on screen too. */
interface KeptReport extends ShotReport {
  playId?: string;
  meteredWrites?: number;
  ai?: { asked: string; said: string; error?: string }[];
  errors?: string[];
  failedLoads?: number;
  failedList?: string[];
  screen?: string;
}

/** Calls to the card's own AI (its interface asking a model, not a typed turn) one creator's looks may cause per hour. */
export const CARD_AI_CALLS_PER_HOUR = 200;
/** Looks at a playthrough that is already open, per hour: cheaper than a new one, so more. */
export const CONTINUED_LOOKS_PER_HOUR = 120;
const cardAiCalls = new Map<string, number[]>();
const continuedLooks = new Map<string, number[]>();

function left(map: Map<string, number[]>, userId: string, cap: number): number {
  const now = Date.now();
  const recent = (map.get(userId) ?? []).filter((t) => now - t < 3600_000);
  map.set(userId, recent);
  return Math.max(0, cap - recent.length);
}
function take(map: Map<string, number[]>, userId: string, n: number): void {
  const recent = map.get(userId) ?? [];
  for (let i = 0; i < n; i++) recent.push(Date.now());
  map.set(userId, recent);
}

/** "<shot service id>.<playtest session id>", as a kept look hands it back. */
function splitPlayId(raw: unknown): { shotId: string; sessionId: string } | null {
  if (typeof raw !== "string") return null;
  const m = /^(p[a-z0-9]{6,24})\.([0-9a-f-]{36})$/i.exec(raw.trim());
  return m ? { shotId: m[1]!, sessionId: m[2]! } : null;
}

function describeKept(report: KeptReport): string {
  const parts: string[] = [];
  if (report.ai?.length) {
    parts.push(`What the card's own AI was asked and said during this look (${report.ai.length}):\n` +
      report.ai.map((a, i) => `${i + 1}. asked: ${a.asked.replace(/\s+/g, " ").slice(-160)}\n   said: ${a.error ? `ERROR ${a.error}` : a.said.replace(/\s+/g, " ")}`).join("\n"));
  }
  if (report.errors?.length) parts.push(`Errors in the page:\n${report.errors.map((e) => `- ${e}`).join("\n")}`);
  if (report.failedLoads) parts.push(`${report.failedLoads} file(s) the card asked for failed to download, so pictures, sounds or models may be missing${report.failedList?.length ? `: ${report.failedList.join("; ")}` : ""}.`);
  if (report.screen) parts.push(`Words on screen now:\n${report.screen}`);
  return parts.join("\n\n");
}

export async function runScreenshot(args: {
  userId: string;
  worldId: string;
  input: Record<string, unknown>;
  /** The play model the Studio's playtest panel has chosen; `model` in the input overrides it. */
  playtestModel?: string;
}): Promise<{
  ok: boolean;
  result?: unknown;
  error?: string;
  image?: { data: string; mimeType: string };
  /** Why this look got the play nowhere (a refusal, a blocked press), for the stall guard; absent when it did or only watched. */
  stuck?: string;
}> {
  const { userId, worldId, input } = args;
  if (!isScreenshotEnabled()) return { ok: false, error: "Screenshots are not available right now." };
  const chosen = resolvePlaytestModel(input.model);
  if (chosen.error) return { ok: false, error: chosen.error };
  const resume = input.play_id === undefined || input.play_id === null || input.play_id === "" ? null : splitPlayId(input.play_id);
  if (input.play_id && !resume) return { ok: false, error: "That play_id is not one a screenshot handed back. Leave it out to start a new playthrough." };
  const keep = resume !== null || input.keep_playing === true;
  const moves = (Array.isArray(input.moves) ? input.moves : [])
    .filter((m): m is string => typeof m === "string" && m.trim().length > 0)
    .map((m) => m.trim().slice(0, 2000)).slice(0, 3);
  if (resume && moves.length) return { ok: false, error: "moves only start a playthrough. In an open one, type with actions: {\"click\": \"the input box\"}, {\"type\": \"…\"}, {\"key\": \"Enter\"}." };
  // The page itself sends a typed turn with the creator's saved play model, so
  // a model can only be chosen for the moves played before the picture.
  if (chosen.model && moves.length === 0) return { ok: false, error: "model only sets the model of moves (played before the picture). A turn typed by pressing in the page uses the creator's own play model. Give moves, or use playtest with model." };
  if (moves.length && takePlaytestTurns(userId, moves.length) < moves.length) {
    return { ok: false, error: `Playtest limit reached: ${PLAYTEST_TURNS_PER_HOUR} turns per hour. Take the screenshot without moves, or try later.` };
  }
  const actions = (Array.isArray(input.actions) ? input.actions : []).filter((a) => a && typeof a === "object").slice(0, keep ? 20 : 8);
  if (resume) {
    if (left(continuedLooks, userId, CONTINUED_LOOKS_PER_HOUR) <= 0) return { ok: false, error: `Limit reached: ${CONTINUED_LOOKS_PER_HOUR} looks an hour at open playthroughs. Try again later.` };
    take(continuedLooks, userId, 1);
  } else if (!takeShot(userId)) return { ok: false, error: `Screenshot limit reached: ${SCREENSHOTS_PER_HOUR} an hour. Try again later.` };

  let sessionId: string;
  // What the moves before the picture said, when the story model refused or a move failed.
  let movesNote = "";
  let refusedBy: string | undefined;
  let moveError: string | undefined;
  if (resume) {
    const [own] = await db.select({ id: playSessions.id }).from(playSessions)
      .where(and(eq(playSessions.id, resume.sessionId), eq(playSessions.userId, userId),
        eq(playSessions.worldId, worldId), eq(playSessions.ephemeral, true))).limit(1);
    if (!own) return { ok: false, error: "That playthrough is not this card's, or it has ended. Start a new one (leave play_id out)." };
    sessionId = own.id;
  } else {
    try {
      // The moves are playtest turns: the chosen model, billed like the playtest tool's turns.
      const played = await runPlaytest({ userId, worldId, moves, model: chosen.model ?? args.playtestModel });
      sessionId = played.sessionId;
      const refused = played.turns.find((turn) => turn.refusal);
      const failed = played.turns.find((turn) => turn.error);
      if (refused) refusedBy = refused.model ?? played.model ?? "the play model";
      if (failed) moveError = failed.error;
      const note = refusalNote(played);
      movesNote = note ? `\n${note}` : failed ? `\nMove ${played.turns.indexOf(failed) + 1} failed: ${failed.error}` : "";
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  const authContext = await auth.$context;
  // A session for the shot browser: minutes long, and deleted right after
  // unless the playthrough stays open (then it ends with it); the shot
  // browser can only read with it (packages/screenshot). An open playthrough
  // already holds its own.
  const created = resume ? null : await authContext.internalAdapter.createSession(userId, true,
    { expiresAt: new Date(Date.now() + (keep ? 35 : 3) * 60_000), userAgent: "Yumina screenshot" }, true);
  let keepSession = false;
  try {
    const app = new URL(env.APP_URL);
    const cookie = authContext.authCookies.sessionToken;
    const value = created ? `${created.token}.${await makeSignature(created.token, authContext.secret)}` : "";
    const device = input.device === "mobile" ? "mobile" : "desktop";
    const path = (p: string) => `/api/sessions/${sessionId}/${p}`;
    const aiLeft = left(cardAiCalls, userId, CARD_AI_CALLS_PER_HOUR);
    const res = await fetch(`${SHOT_URL}/shot`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-shot-secret": SHOT_SECRET },
      body: JSON.stringify({
        url: `${app.origin}/app/chat/${sessionId}?shot=1`,
        ...(created && { cookies: [{ name: cookie.name, value, url: app.origin, httpOnly: true, secure: app.protocol === "https:", sameSite: "Lax" }] }),
        // An open playthrough keeps the screen it was started on unless a device is named again.
        ...(resume && !input.device ? {} : { viewport: VIEWPORTS[device] }),
        ...(device === "mobile" && { touch: true }),
        waitMs: Math.min(Math.max(Number(input.wait_seconds) || (resume ? 1 : 3), 1), 10) * 1000,
        ...(keep && { keep: true }),
        ...(resume && { playId: resume.shotId }),
        // Presses happen in a throwaway playthrough, and may write to it and nothing
        // else: the turn, the card's own AI calls, a button's action, its variables.
        // A typed turn is a playtest turn; the card's own AI calls have their own allowance.
        ...(actions.length > 0 && {
          actions,
          writes: {
            paths: ["messages", "ai-call", "completions", "execute-action", "state", "player-state"].map(path),
            paid: [path("messages")],
            metered: [path("ai-call"), path("completions")],
            max: keep ? 200 : 16,
            maxPaid: Math.min(MAX_PAID_PRESSES, playtestTurnsLeft(userId)),
            maxMetered: Math.min(keep ? 60 : MAX_PAID_PRESSES, aiLeft),
          },
        }),
      }),
      signal: AbortSignal.timeout(keep ? 600_000 : actions.length > 0 ? 240_000 : 90_000),
    });
    if (res.status === 410) return { ok: false, error: "That playthrough has closed (unused for 6 minutes, or open for 30). Start a new one (leave play_id out)." };
    if (!res.ok) return { ok: false, error: `The screenshot could not be taken (${res.status}).` };
    let data: string;
    let report: KeptReport | null;
    if ((res.headers.get("content-type") ?? "").includes("application/json")) {
      const body = await res.json() as { image?: string; report?: KeptReport };
      data = body.image ?? "";
      report = body.report && Array.isArray(body.report.actions) ? body.report : null;
    } else {
      data = Buffer.from(await res.arrayBuffer()).toString("base64");
      report = readReport(res.headers.get("x-shot-report"));
    }
    // The turns the presses caused count like typed moves; the card's AI calls against their own allowance.
    if (report?.paidWrites) takePlaytestTurns(userId, report.paidWrites);
    if (report?.meteredWrites) take(cardAiCalls, userId, report.meteredWrites);
    // A turn a press sent comes back only as words on screen; its stored reply says whether the model refused.
    if (report?.paidWrites && !refusedBy) {
      const refusal = await latestReplyRefusal(sessionId).catch(() => null);
      if (refusal) {
        // The page sends with the creator's saved play model, not the one chosen for moves.
        refusedBy = refusal.model ?? "the creator's play model";
        movesNote += `\n${refusedByNote(refusedBy, "the turn a press sent")}`;
      }
    }
    const stuck = lookStuckReason({ actions: actions.length, report, refusedBy, moveError }) ?? undefined;
    const pressed = actions.length === 0 ? ""
      : report ? `\nWhat the presses did:\n${describeReport(report)}`
      : "\nThe presses were not carried out (the screenshot service does not support them yet); this is the screen without them.";
    const playId = report?.playId ? `${report.playId}.${sessionId}` : null;
    keepSession = Boolean(playId);
    const kept = report && keep ? `\n\n${describeKept(report)}` : "";
    const next = playId ? `\n\nThe playthrough stays open: call screenshot_ui again with play_id "${playId}" to go on from this screen (it closes after 6 minutes unused, or 30 in all).` : "";
    const where = resume ? "the open playthrough" : moves.length ? `after ${moves.length} move(s)` : "the opening";
    return {
      ok: true,
      result: `Screenshot of the player screen (${device}, ${where}${actions.length && report ? `, after ${report.actions.length} press(es)` : ""}). Playtest session ${sessionId}.${movesNote}${pressed}${kept}${next}`,
      ...(input.picture === false ? {} : { image: { data, mimeType: "image/png" } }),
      ...(stuck && { stuck }),
    };
  } catch (error) {
    return { ok: false, error: `The screenshot could not be taken: ${error instanceof Error ? error.message : String(error)}` };
  } finally {
    if (created && !keepSession) await authContext.internalAdapter.deleteSession(created.token).catch(() => {});
  }
}
