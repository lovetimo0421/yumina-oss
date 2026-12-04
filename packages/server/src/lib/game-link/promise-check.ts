import { REASONS, type GameManifest, type ManifestAction, type ProposedAction, type ReasonLanguage } from "./manifest.js";

/**
 * "Said, not done": a character whose words hand something over ("take it") without asking
 * the game to, so the player believes they got what they never will. Prompting alone does not
 * stop small models from doing it, so after such a turn a cheap model reads the line once and,
 * when it promised one of the game's actions, the game gets a refused action with code
 * `said_not_done` to narrate around, and the character's next line is told it did not happen.
 *
 * Runs only when the game has actions and the turn proposed none (a proposed action, accepted
 * or refused, already tells the game what happened). Billed to the player like the turn.
 */

/** The model that reads the line: the cheapest one that follows a JSON instruction reliably. */
export const PROMISE_CHECK_MODEL = "google/gemini-3.1-flash-lite";
export const PROMISE_CHECK_MAX_TOKENS = 120;

export function needsPromiseCheck(manifest: GameManifest, action: ProposedAction | null, reply: string): boolean {
  return manifest.actions.length > 0 && action === null && reply.trim().length > 0;
}

export function promiseCheckMessages(manifest: GameManifest, playerText: string, reply: string): { role: "system" | "user"; content: string }[] {
  const actions = manifest.actions.map((a) => `- ${a.id}: ${a.description}`).join("\n");
  return [
    {
      role: "system",
      content: "You read one exchange from a video game and decide whether the character's line, right now, hands the player "
        + "something or does something for them that only the game can make real.\n"
        + `The game's actions:\n${actions}\n\n`
        + "Answer with JSON only: {\"promised\": \"<action id>\" or \"none\", \"what\": \"<the thing, in the line's own words, under 30 characters>\"}.\n"
        + "\"promised\" is an action id only when the line gives, pays, teaches or hands it over now, or tells the player to take it now. "
        + "Refusing, putting it off, offering later, talking about it, asking a question, or saying it is somewhere else is \"none\".\n"
        + "Pick an action only when what the line hands over is what that action does: money only for an action about money, an item only "
        + "for an action about items. Something none of the actions cover (a drink poured, a potion sold in a shop, a story told) is \"none\". "
        + "Kind words, listening, agreeing or showing a feeling are \"none\" too, even when an action is about how the character feels about the player.",
    },
    { role: "user", content: `Player: ${playerText.slice(0, 1000)}\nCharacter: ${reply.slice(0, 2000)}` },
  ];
}

/**
 * The checker's answer as a refused action, or null when the line promised nothing. `offered` are
 * this turn's actions as the game narrowed them: what the line named ("fish soup") is matched to
 * one of their values ("Song's fish soup") so the game knows which item it was.
 */
export function readPromiseCheck(manifest: GameManifest, text: string, lang: ReasonLanguage, offered: ManifestAction[] = []): ProposedAction | null {
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  if (!json) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(json); } catch { return null; }
  if (!parsed || typeof parsed !== "object") return null;
  const { promised, what } = parsed as { promised?: unknown; what?: unknown };
  const action = offered.find((a) => a.id === promised) ?? manifest.actions.find((a) => a.id === promised);
  if (typeof promised !== "string" || !action) return null;
  const said = typeof what === "string" && what.trim() ? what.trim().slice(0, 60) : promised;
  return { id: promised, params: matchParams(action, said), status: "rejected", code: "said_not_done", reason: REASONS.saidNotDone(said)[lang], said };
}

/** The one allowed value each text param could mean, when exactly one fits what was said. */
function matchParams(action: ManifestAction, said: string): ProposedAction["params"] {
  const out: ProposedAction["params"] = {};
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, "");
  const words = norm(said);
  for (const [name, spec] of Object.entries(action.params)) {
    if (spec.type !== "string" || !spec.enum?.length) continue;
    const hits = spec.enum.filter((v) => { const value = norm(v); return value.includes(words) || words.includes(value); });
    if (hits.length === 1) out[name] = hits[0]!;
  }
  return out;
}
