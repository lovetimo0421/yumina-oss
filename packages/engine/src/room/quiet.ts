import { PromptBuilder } from "../prompts/prompt-builder.js";
import { computeActiveWorldbookIds } from "../lorebook/worldbook.js";
import { resolveStation, workerModules } from "../lorebook/station.js";
import { sendsEveryTurn } from "../lorebook/entry-triggers.js";
import type { GameState, WorldDefinition, Worldbook } from "../types/index.js";
import { liveSceneMessage, type LiveScene } from "./live-scene.js";

/**
 * Quiet AIs: the AIs on a card that speak when nothing has happened.
 *
 * Every other AI call hangs off the player doing something. A card that says
 * "every moment you stay in the mine, the corrosion rises" needs a voice whose
 * trigger is time: while its module is active and the story has been still for
 * N seconds, it is asked whether this moment is worth a line. It answers with
 * narration (and value directives) or with `[silent]`.
 *
 * This is the part every host shares: who can speak up, who is due, and what
 * each is asked. The clock is the host's: a site asks every few seconds while
 * the page is open, a game whenever its own loop says the player is idle.
 */

/** Room for a quiet AI's answer. */
export const MAX_QUIET_TOKENS = 900;
/** The same story event from a quiet AI is delivered once per this long. */
export const QUIET_EVENT_REPEAT_MS = 120_000;
/** Lines of the conversation a quiet AI reads. */
export const QUIET_HISTORY_TAIL = 12;
/** The answer that means "nothing to say". */
export const QUIET_SILENT = /^\s*\[?\s*silent\s*\]?\s*$/i;

const promptBuilder = new PromptBuilder();

export interface QuietSpeaker {
  book: Worldbook;
  seconds: number;
  task: string;
  /** Called by the player's screen (trigger { on: "ui" }) rather than woken
   *  by silence: it runs now, and its prompt says it was asked. */
  called?: boolean;
}

/** Active quiet stations that have a job. A module that is off is not in the room. */
export function quietSpeakers(world: WorldDefinition, state: GameState): QuietSpeaker[] {
  const books = world.worldbooks ?? [];
  const active = computeActiveWorldbookIds(books, state);
  const out: QuietSpeaker[] = [];
  for (const book of workerModules(books)) {
    if (!active.has(book.id)) continue;
    const station = resolveStation(book);
    const trigger = station?.trigger;
    const task = station?.task?.trim();
    if (trigger?.on !== "quiet" || !task) continue;
    out.push({ book, seconds: trigger.seconds, task });
  }
  return out;
}

/** The AI the player's screen just called, if it is in play and has a job.
 *  Matched by id or by name: card code writes whichever it knows. */
export function calledSpeaker(world: WorldDefinition, state: GameState, call: string): QuietSpeaker | null {
  const books = world.worldbooks ?? [];
  const active = computeActiveWorldbookIds(books, state);
  const book = workerModules(books).find((b) => (b.id === call || b.name === call) && resolveStation(b)?.trigger?.on === "ui");
  // An AI on the card or in a situation is in play while that place is.
  const host = book?.host;
  const inPlay = !!book && (host === undefined ? active.has(book.id) : host === "card" || active.has(host));
  const task = book ? resolveStation(book)?.task?.trim() : "";
  if (!book || !inPlay || !task || book.enabled === false) return null;
  return { book, seconds: 0, task, called: true };
}

/** Does this card have any quiet station at all — the client's cue to keep a clock. */
export function worldHasQuietStations(world: WorldDefinition): boolean {
  return workerModules(world.worldbooks ?? []).some((b) => resolveStation(b)?.trigger?.on === "quiet");
}

/**
 * Which speaker is due. "Quiet" is measured from the later of the last message
 * and this speaker's own last turn, so a speaker that just said nothing waits
 * a full interval before being asked again, and a player who is talking is
 * never interrupted.
 */
export function dueQuietSpeaker(args: {
  speakers: QuietSpeaker[];
  lastRuns: Record<string, string>;
  lastMessageAt: number;
  now: number;
}): { speaker: QuietSpeaker; quietFor: number } | null {
  let best: { speaker: QuietSpeaker; quietFor: number; overdue: number } | null = null;
  for (const speaker of args.speakers) {
    const ran = Date.parse(args.lastRuns[speaker.book.id] ?? "") || 0;
    const since = Math.max(ran, args.lastMessageAt);
    const quietFor = args.now - since;
    const overdue = quietFor - speaker.seconds * 1000;
    if (overdue < 0) continue;
    if (!best || overdue > best.overdue) best = { speaker, quietFor, overdue };
  }
  return best ? { speaker: best.speaker, quietFor: best.quietFor } : null;
}

export function buildQuietPrompt(args: {
  world: WorldDefinition;
  state: GameState;
  speaker: QuietSpeaker;
  history: Array<{ role: string; content: string }>;
  quietSeconds: number;
  scene?: LiveScene | null;
}): Array<{ role: "system" | "user" | "assistant"; content: string }> {
  const persona = (args.world.entries ?? [])
    .filter((e) => e.worldbookId === args.speaker.book.id && e.enabled !== false && e.role !== "greeting")
    .map((e) => e.content)
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 6000);
  // The card's own world: a voice that steps into the story has to know
  // whose story it is. Always-sent card entries only, never another
  // situation's lore.
  const worldLore = (args.world.entries ?? [])
    .filter((e) => !e.worldbookId && e.role !== "greeting" && sendsEveryTurn(e, args.state.ruleState?.toggledEntries, args.world.loreUiBindings, args.state))
    .map((e) => e.content)
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 4000);
  const directives = promptBuilder.buildStaticFormatBlock(args.world, {});
  const values = promptBuilder.buildFormatBlock(args.world, args.state, []);
  // Order matters to a cheap model: what is true now first, the job last,
  // and the decision spelled out — a trailing "or stay silent" alone is the
  // path of least effort, and it takes it every time.
  const called = args.speaker.called === true;
  const system = [
    called
      ? "You are a voice inside an interactive story. The player just called on you from the game's screen (a button, a panel) — answer that call now, inside the story."
      : "You are a voice inside an interactive story that may step in on its own between the player's messages. Nobody asked you anything: time has simply passed.",
    worldLore ? `The story:\n${worldLore}` : "",
    persona ? `Who you are:\n${persona}` : "",
    directives ?? "",
    values ?? "",
    args.scene ? liveSceneMessage(args.scene).content : "",
    called ? "" : `Time: nothing has happened for ${args.quietSeconds} seconds — the player has not said or done anything since the last message.`,
    `Your job:\n${args.speaker.task}`,
    "Decide now. Check your job against the live scene, the values and the time above. If any of its conditions holds, do exactly what it says: a line of narration, value directives, an [event: …] line — whatever it asks for. Only if none of them holds, answer with exactly [silent] and nothing else.",
    "When you speak: one or two short sentences in the story's own language and voice, continuing from the last message. Never speak for the player. Directives go after the narration.",
  ].filter(Boolean).join("\n\n");
  return [
    { role: "system", content: system },
    ...args.history.map((m) => ({ role: (m.role === "user" ? "user" : "assistant") as "user" | "assistant", content: m.content })),
    // The silence itself, as the player's turn. Not a sentence: a sentence in
    // brackets is what small models copy back into the story.
    { role: "user", content: "……" },
  ];
}
