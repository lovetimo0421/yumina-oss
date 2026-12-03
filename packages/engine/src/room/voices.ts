/**
 * The voices of a room: who answers the player after the first voice, what
 * each is told, and what its answer comes to.
 *
 * A situation with several AIs in it, or a card with AIs living on it beside
 * its narrator, is a group: the player says one thing and each voice answers
 * in turn, reading what the earlier ones just said. These are the parts of
 * that with no database in them, shared by yumina.io's chat (server
 * lib/group-reply.ts) and by a world played outside it (game/world-turn.ts).
 */
import type { GameState, WorldDefinition, Worldbook } from "../types/index.js";
import { PromptBuilder, type ChatMessage } from "../prompts/prompt-builder.js";
import { ResponseParser } from "../parser/response-parser.js";
import { applyReplyRules } from "../parser/reply-rules.js";
import { sendsEveryTurn } from "../lorebook/entry-triggers.js";
import { computeActiveWorldbookIds } from "../lorebook/worldbook.js";
import { followingVoices, type ReplyRoom } from "../lorebook/station.js";
import { liveSceneMessage, takeStoryEvents, type LiveScene } from "./live-scene.js";

const promptBuilder = new PromptBuilder();
const responseParser = new ResponseParser();

/** Lines a model writes ABOUT the prompt rather than in the story — an echoed
 *  "[30 seconds pass]", a "(silence)" placeholder — are not narration. */
export function stripStageNotes(text: string): string {
  return text
    .split("\n")
    // A model that echoes its own role name ("assistant") before the line.
    .filter((line, i) => !(i === 0 && /^\s*(assistant|ai|narrator|旁白)\s*[:：]?\s*$/i.test(line)))
    .filter((line) => !/^\s*[[(（【]\s*(\d+\s*(seconds?|s|秒)|silence|沉默|安静|……|\.\.\.)[^\])）】]*[\])）】]\s*$/i.test(line))
    .join("\n")
    .trim();
}

/** The tag a reply's raw text opens with when an AI that lives on the card or
 *  in a situation said it. A situation that is its own AI narrates; it has no
 *  name to put over its lines. */
export function voiceTag(world: WorldDefinition, stationId: string | null | undefined): string {
  if (!stationId) return "";
  const book = (world.worldbooks ?? []).find((b) => b.id === stationId);
  return book && book.host !== undefined && book.name.trim() ? `[speaker: ${book.name.trim()}]\n` : "";
}

interface TurnRow {
  id: string;
  role: string;
  content: string;
  status: string;
  voice: string | null;
}

/**
 * Who answers next, given the messages since the player last spoke. Nobody
 * when the turn has no answer yet (the first voice failed or is still
 * streaming), or when every voice in the room has had its say.
 */
export function nextVoice(args: {
  world: WorldDefinition;
  state: GameState;
  turn: TurnRow[];
}): Worldbook | null {
  const books = args.world.worldbooks ?? [];
  if (books.length === 0) return null;
  if (args.turn.some((m) => m.status === "streaming")) return null;
  const answered = args.turn.filter((m) => m.role === "assistant" && m.status !== "failed");
  if (answered.length === 0) return null;
  const spoke = new Set(answered.map((m) => m.voice).filter((v): v is string => !!v));
  const followers = followingVoices(books, computeActiveWorldbookIds(books, args.state));
  return followers.find((f) => !spoke.has(f.id)) ?? null;
}

const nameOf = (member: Worldbook | null, narrator: string) => (member ? member.name : narrator);

/**
 * What a later voice's raw answer comes to: the words it says, the effects
 * it writes and the story events it fires. 回复处理 applies to every voice,
 * not only the narrator, so a status block a later voice writes is taken out
 * and sent where the card's rules say.
 */
export function readVoiceAnswer(world: WorldDefinition, raw: string, name: string, scene: LiveScene | null) {
  // A thinking model can hand back its thoughts before the answer; only what
  // follows the last </think> is said in the story.
  const parsed = responseParser.parse(raw.includes("</think>") ? raw.slice(raw.lastIndexOf("</think>") + "</think>".length) : raw, undefined, { world });
  const ruled = applyReplyRules(world, parsed.cleanText);
  parsed.effects.push(...ruled.effects);
  const storyEvents = takeStoryEvents(parsed.effects, world, scene);
  storyEvents.push(...ruled.events);
  const says = stripOwnName(stripStageNotes(ruled.text), name);
  return { parsed, ruled, storyEvents, says };
}

export function buildGroupReplyPrompt(args: {
  world: WorldDefinition;
  state: GameState;
  voice: Worldbook;
  room: ReplyRoom;
  /** Oldest first; `voice` is the AI that said an assistant line, if one did. */
  history: Array<{ role: string; content: string; voice?: string | null }>;
  scene?: LiveScene | null;
}): ChatMessage[] {
  const books = args.world.worldbooks ?? [];
  const entriesOf = (bookId: string, cap: number) =>
    (args.world.entries ?? [])
      .filter((e) => e.worldbookId === bookId && e.enabled !== false && e.role !== "greeting")
      .map((e) => e.content)
      .filter(Boolean)
      .join("\n\n")
      .slice(0, cap);
  const persona = entriesOf(args.voice.id, 6000);
  // The card's own world, and the place the room is in: a voice in a group
  // has to know whose story it is and where it is standing.
  const worldLore = (args.world.entries ?? [])
    .filter((e) => !e.worldbookId && e.role !== "greeting" && sendsEveryTurn(e, args.state.ruleState?.toggledEntries, args.world.loreUiBindings, args.state))
    .map((e) => e.content)
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 4000);
  const placeLore = args.room.id !== "card" ? entriesOf(args.room.id, 3000) : "";
  const narrator = "the narrator";
  const others = args.room.members.filter((m) => m?.id !== args.voice.id).map((m) => nameOf(m, narrator));
  const directives = promptBuilder.buildStaticFormatBlock(args.world, {});
  const values = promptBuilder.buildFormatBlock(args.world, args.state, []);
  const name = args.voice.name.trim() || "you";
  const system = [
    `You are ${name}, one of several voices in an interactive story${others.length ? ` — the others here are ${others.join(", ")}` : ""}. The player has just spoken and the voices answer one after another. It is your turn now.`,
    worldLore ? `The story:\n${worldLore}` : "",
    placeLore ? `Where this happens:\n${placeLore}` : "",
    persona ? `Who you are:\n${persona}` : "",
    directives ?? "",
    values ?? "",
    args.scene ? liveSceneMessage(args.scene).content : "",
    `Answer as ${name} only: what you say and do, in the story's own language, in one to three short paragraphs. React to the player and to what was just said. Never speak or act for the player, never write another voice's lines, and do not repeat what was already said this turn. Value directives, if any, go after your words.`,
  ].filter(Boolean).join("\n\n");
  const byId = new Map(books.map((b) => [b.id, b]));
  const firstVoice = args.room.members[0] ?? null;
  return [
    { role: "system", content: system },
    ...args.history.map((m): ChatMessage => {
      if (m.role === "user") return { role: "user", content: m.content };
      // Who said each line: the stored text has no names, and a voice that
      // cannot tell its own lines from the others' answers for them.
      const speaker = m.voice ? byId.get(m.voice)?.name : firstVoice?.name;
      return { role: "assistant", content: speaker ? `${speaker}: ${m.content}` : m.content };
    }),
    { role: "user", content: `(${name})` },
  ];
}

/** A reply that opens with its own name — `Name:` or a speaker tag — loses it:
 *  the chat puts the name over the bubble. */
export function stripOwnName(text: string, name: string): string {
  const escaped = name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!escaped) return text;
  return text
    .replace(/^\s*\[speaker:[^\]]*\]\s*/i, "")
    .replace(new RegExp(`^\\s*(?:\\*\\*)?${escaped}(?:\\*\\*)?\\s*[:：]\\s*`), "")
    .trim();
}

