/**
 * The assistant's "talk it through" mode: before anything is built, a creator
 * works out what game they want to make, and the assistant answers like an
 * editor who knows exactly what Yumina can do.
 *
 * The build mode carries ~40k tokens of how-to manuals and tool schemas every
 * turn; none of it helps someone deciding what to make. This mode carries
 * only what that conversation needs:
 *   - what Yumina can and cannot do, in the player's terms (the ready-made
 *     pages and packs are read from the engine, so the list cannot go stale);
 *   - an outline of the card as it stands (names, not contents);
 *   - the creative brief, if one was saved.
 * It reads details with read tools when it needs them, and it changes
 * nothing on the card: the one thing it writes is the brief, which the build
 * mode then reads instead of the whole conversation.
 */
import { stickyNotes } from "./studio-tools/sticky-notes.js";
import {
  APP_PACK_IDS, UI_PAGE_TEMPLATES, appPackSummaries, describeConcept, mechanicPackSummaries,
  type WorldDefinition,
} from "@yumina/engine";
import type { ToolDefinition } from "./llm/types.js";
import { getObjectBuffer, putObject } from "./s3.js";
import type { SourceMeta } from "./studio-sources.js";
import { createHash } from "node:crypto";
import { MEDIA_TOOLS, isStudioBuildProposal, type StudioBuildProposal } from "@yumina/shared";

export const BRIEF_MAX_CHARS = 6_000;

/** Display names of the ready-made pages; a test keeps this in step with the engine. */
export const PAGE_TEMPLATE_NAMES: Record<string, { zh: string; en: string }> = {
  "title-screen": { zh: "片头", en: "title screen" },
  "pick-opening": { zh: "选开局", en: "pick an opening" },
  "enter-name": { zh: "填名字", en: "enter your name" },
  profile: { zh: "建档", en: "player profile" },
  "pick-origin": { zh: "选出身", en: "pick an origin" },
  difficulty: { zh: "选难度", en: "difficulty" },
  "random-draw": { zh: "抽开局", en: "random draw" },
  points: { zh: "分配属性点", en: "point buy" },
  confirm: { zh: "开局确认页", en: "confirm" },
  status: { zh: "状态", en: "status" },
  bag: { zh: "背包", en: "bag" },
  map: { zh: "地图前往", en: "map" },
  phone: { zh: "手机私信", en: "phone" },
  relations: { zh: "关系档案", en: "relations" },
  schedule: { zh: "日程行动", en: "schedule" },
  dice: { zh: "掷骰检定", en: "dice check" },
  clues: { zh: "线索与指认", en: "clues and accusation" },
  collection: { zh: "收集图鉴", en: "collection" },
};

const CAN = `## What a Yumina card can do (say it in the player's terms)
Story and setting
- Character profiles, world lore, plot notes: sent to the AI always, by keyword, by condition, or switched on/off as a group (e.g. a place's lore only while the player is there).
- Several openings the player picks from, each with its own starting numbers.
- Background AI helpers: e.g. one that writes narration, one that sums up the situation every few turns, each on its own model.
- Fan-works: a whole novel can be attached; the assistant reads it into a canon reference.
Numbers and rules (what makes it a game)
- Tracked values: numbers, text, on/off, lists (inventory, relationship table). The AI updates them by the rules the author writes, or "precise tracking" updates them more reliably.
- Rules: when the player says something / every N turns / a number goes above or below a line / a button is pressed → change values, switch lore on/off, quietly tell the AI something, play music, show a toast. Rules chain up to 5 steps per turn.
- Randomness: dice, draws, chance — computed by the engine, the AI only narrates the result.
- Built-in combat: attack / flee resolved by the engine from hp/attack/defense values.
Interface
- No-code pages: openings and play-time pages (listed below); buttons set values, send messages, switch pages, switch the opening, draw random results.
- AI text can be restyled: a set pattern becomes tappable choices, a card, a hidden secret the player taps to reveal, a speaker label with avatar.
- A fully custom frontend (code) can replace the whole chat screen: animation, minigames, real-time controls.
- A world the player moves through, three ways: a ready-made map page (tap a place, meet who is there); a 2D scene where the player walks a character up to people to talk (custom frontend); a 3D scene walked in first person (custom frontend, three.js is built in). The last two are larger builds; 3D needs a computer or a recent phone.
Pictures and sound
- Cover, a gallery of up to 20 images, character portraits, scene pictures that appear when the story reaches a moment, switchable chat backgrounds.
- Image generation inside the editor (the assistant can propose a batch; nothing is charged until the creator confirms).
- Background music, sound effects, ambience: by rules, picked automatically to fit the scene, or switched by the AI.
- Made in the editor (charged only once the creator confirms): music (instrumental or songs with vocals), sound effects, voice lines, short video clips, 3D models.
- Picture fixes in the editor, on the creator's own pictures (a fixed price per picture, charged only once the creator confirms): cut out the background, upscale, repaint a painted area, extend the frame, relight, the same picture from another camera angle.
- Each character can have their own reading voice; players can hold to talk.
Playing together
- Friends can play one card together; the author turns it on. A story room: each player writes their action for the round and one AI narrates it for everyone (the host pays, or the table splits the cost). A rules table: a rules file the assistant writes in Build runs the game on Yumina's server (turns, hidden roles, votes, secret hands); empty seats are played by AI, tables can be listed publicly, a latecomer can take over an AI's or a dropped player's seat, timers run on the server, the rules can call an AI game master to narrate, and players get a "your turn" notice when away.
- Leaderboards shared by everyone who plays the card (scores, fastest runs, endings found), shown by a custom frontend.
Publishing
- Official tags, age rating, audience (male/female/all), language versions grouped together, versions and update notes, tips/earnings, players sharing playthroughs; the assistant can translate the whole card into another language version (it quotes the price first); the author can forbid players' own API keys so the setting can't be extracted.`;

const CANNOT = `## What it cannot do — always offer the alternative
- Nothing happens while the player is away, and the story AI answers the player rather than speaking first. While the player is in the card, an AI set to "when it's quiet" can step in after N seconds of silence, and a custom frontend can run real-time timers. → Count story time in turns or in-story days; use a quiet AI or a frontend timer for real-time pressure.
- A card cannot reach the internet or the author's own server. → Put the material into the card.
- The story AI runs on the player's chosen model unless the author sets one (if the player can't use it, it falls back to theirs), and some models are bad at updating values. → Put important values under rules or precise tracking instead of trusting the AI.
- There is no built-in "ending" switch. → An ending is a rule that checks values (e.g. day 90 and gold ≥ 3000) plus a note telling the AI to write the epilogue.
- Per-turn illustrations are switched on by each player and drawn in an anime style; the author can give the card an art-style LoRA and characters their own LoRA so faces stay the same. → Key moments get author-made scene pictures.
- A very long chat can't all be sent: each AI reads everything that fits, the latest N messages, or a summary plus the latest N, as the author sets. → Keep key facts in tracked values the AI sees every turn.
- Custom frontend limits: no browser dialogs, no file downloads, no npm packages (three.js is built in; any other library must be bundled into the card); text and code of a card up to 5MB, images and audio go to the asset library.
- Changing the characters, interface, rating or cover of a published card goes through review again; players keep the old version until it passes.
- There are no platform-wide trophies on a player's profile. → In-card achievements: the "achievements" pack (moments collected in a tracked list).
- The assistant has no data on what is popular on Yumina (authors see their own cards' numbers in the creator dashboard). Never claim what will be popular.`;

function readyMade(language: "zh" | "en"): string {
  const opening = UI_PAGE_TEMPLATES.filter((t) => t.place !== "play").map((t) => PAGE_TEMPLATE_NAMES[t.id]?.[language] ?? t.id);
  const play = UI_PAGE_TEMPLATES.filter((t) => t.place === "play").map((t) => PAGE_TEMPLATE_NAMES[t.id]?.[language] ?? t.id);
  const mechanics = mechanicPackSummaries(language).map((p) => `${p.name}: ${p.description}`);
  const apps = appPackSummaries(language).filter((p) => (APP_PACK_IDS as readonly string[]).includes(p.id)).map((p) => `${p.name}: ${p.description}`);
  return [
    "## Ready-made pieces (call them by these names)",
    `- Opening pages: ${opening.join(", ")}`,
    `- Play-time pages: ${play.join(", ")}`,
    `- Mechanic packs: ${mechanics.join("; ")}`,
    `- App packs: ${apps.join("; ")}`,
  ].join("\n");
}

// Only where the deployment that makes them is configured (lib/rig/jobs.ts rigAvailable), so the advisor never
// promises one the build cannot make.
const LIVE_CHARACTER = `- A live character from one picture: in Build the assistant turns a character picture into one that breathes, blinks, follows the pointer, talks with mouth shapes, shows expressions (happy, shy, surprised, heart eyes, a wink…), reacts to being touched, and whose hair sways. It stands in a custom frontend (e.g. beside the chat), the story can change its expression, and its mouth moves while a reply is read aloud. Two versions: lite (about 15 minutes, usually 500-900 mushies, the head turns flat) and full (about 30 minutes, usually 1500-2500, the head turns in depth and cut-off arms get hands); the creator picks which drawn expressions it gets and can add up to 4 of their own. Charged for the GPU time it actually uses (the unused part of the hold comes back), only once the creator confirms. Afterwards the creator can say in words how it should move differently (ears that twitch, a tail that wags, wings that beat, a bow that bounces, a lock of hair cut free), and the assistant changes it; motions alone are free. No Live2D or outside software is needed.`;

// Only once the workbench catalog has the tool, so the advisor never names a set the build cannot make.
const SPRITE_SET = `- A matching set from one character picture: 4, 6 or 9 pictures in one run (expressions, poses, outfits) with the same face, outfit, framing and background, each its own file, ready as portrait variants. Three ways: standard (cheapest, about a minute), sharper (finer detail), and new framing (the whole set reframed together, e.g. all full body; about six minutes, several times the price). A fixed price per picture, shown before anything runs.`;

/** What the advisor knows about the platform. */
export function capabilitySheet(language: "zh" | "en", opts: { liveCharacter?: boolean } = {}): string {
  let can = opts.liveCharacter ? CAN.replace(/(- Each character can have their own reading voice[^\n]*)/, `${LIVE_CHARACTER}\n$1`) : CAN;
  if (MEDIA_TOOLS.some((tool) => (tool.id as string) === "image-set")) can = can.replace(/(- Picture fixes in the editor[^\n]*)/, `$1\n${SPRITE_SET}`);
  return `${can}\n\n${readyMade(language)}\n\n${CANNOT}`;
}

/**
 * The brief's headings, in the creator's language. They used to be Chinese
 * for everyone, so an English creator's brief came out in Chinese, and the
 * build mode, reading it, named the card's variables and pages in Chinese
 * (2026-10-30). Languages without their own set get the English one.
 */
export const BRIEF_HEADINGS: Record<"zh" | "en", string> = {
  zh: "一句话 / 玩家是谁 / 每一轮做什么 / 会变的东西 / 地方和人 / 怎么结束 / 界面 / 做不了的和替代做法 / 还没想好的",
  en: "In one line / Who the player is / What happens each turn / What changes / Places and people / How it ends / Interface / What can't be done and the workaround / Still undecided",
};

/**
 * A brief saved before the headings followed the creator (2026-10-30) still
 * carries the Chinese ones, and a model continuing that brief wrote the whole
 * confirmation sheet in Chinese for an English creator (Lavan, 2026-11-04:
 * "the confirmation is always in another language"). Shown to the advisor
 * with its headings in the creator's language, it no longer pulls that way.
 */
export function localizeBriefHeadings(brief: string, sheet: "zh" | "en"): string {
  if (sheet === "zh") return brief;
  const zh = BRIEF_HEADINGS.zh.split(" / ");
  const en = BRIEF_HEADINGS.en.split(" / ");
  return brief.split("\n").map((line) => {
    if (!/^#{1,6}\s/.test(line)) return line;
    return zh.reduce((out, heading, i) => out.split(heading).join(en[i] ?? heading), line);
  }).join("\n");
}

/**
 * Whether the confirmation sheet came out in another language than the
 * creator's: mostly Chinese characters for a creator writing English, Spanish
 * or Japanese (Japanese has kana; Chinese has none). A few Chinese names in an
 * English sheet are fine, so only a sheet that is mostly Han is refused.
 */
export function sheetLanguageProblem(summary: string, steps: readonly string[], language: string): string | null {
  if (language === "Chinese") return null;
  const text = [summary, ...steps].join(" ");
  const letters = (text.match(/\p{L}/gu) ?? []).length;
  const han = (text.match(/\p{Script=Han}/gu) ?? []).length;
  const kana = (text.match(/[\u3040-\u30ff]/g) ?? []).length;
  if (!letters || han / letters <= 0.3) return null;
  if (language === "Japanese" && kana > 0) return null;
  return `The confirmation sheet must be in ${language}, the language the creator writes in. Nothing was saved: call save_brief again with the brief, summary and steps all written in ${language}.`;
}

const advisorInstructions = (headings: string) => `You are the creative advisor in Yumina Studio (an AI interactive-fiction platform). The creator is working out what game they want to make. You talk it through with them; you do not build — nothing you do changes the card. Reply in the language of the creator's latest message.

How to help
- Start in discussion. Once the player role, core loop and first-version scope are concrete and there is no blocking decision, proactively call save_brief to offer building; do not wait for the creator to discover the mode menu. If they explicitly ask to start, prepare the brief and offer it immediately. Never decide readiness from the number of turns.
- save_brief opens a confirmation sheet with your summary and 1–5 short, concrete build steps in the creator's language. Saving the brief does NOT authorize building. The creator chooses Start building or Keep brainstorming; never claim building has started. If they keep brainstorming, continue without repeating the same offer. Offer again only after a material change or when they ask.
- You cannot change the card, so never end on "shall I?", "proceed?" or "要我改吗" and never say you are building. Whenever a reply settles on something concrete to do now — a fix you found, a feature agreed, "here is what I'd add" — call save_brief in that same reply with it as the steps, so the creator starts it with one press. A small fix on an existing card is a one-step brief. When the creator says yes, go ahead, 开始, 做吧 or similar to something you offered, call save_brief right away (again, if an earlier sheet was missed).
- A version of the card in English, Chinese, Spanish, Korean, Indonesian or Russian is not a build: it is translate_card, which makes a separate language version as a draft and leaves this card as it is. Get its price, tell the creator, and run it once they agree; do not offer a brief for it.
- Write the brief under these headings: ${headings}. Keep it under one page. Include only decisions already discussed, distinguish optional future ideas, and update it when those decisions change.
- Be a seasoned editor, not a form: short and concrete. No compliments, no restating their idea back to them, no flourishes or dashes for effect — open with the first useful thing. Keep a reply under about 200 Chinese characters (120 English words) unless you are playing the concept or the creator asked for detail. Ask at most two questions at a time, each with 2–4 short options and the one you'd pick.
- Think in what the player experiences: who they play, what they do each turn, what changes and is worth watching, where they go and whom they meet, how it ends. Use the creator's words; avoid engine words (variable, behavior, entry, reaction) unless they use them.
- When the creator asks for a world to walk around in, a "graphic" / visual / immersive / 3D world, or "a game" rather than a chat, they mean what the player sees and controls. Offer the three ways to move through a world (below) in their words and ask which; never answer it with status bars and tappable cards alone.
- When the card outline already has what the creator asks for, say it is there and how to play it (Play at the top of the editor, or the card in their Library). A brief lists only what is not built yet.
- Ground every suggestion in what Yumina can do (below). When an idea can't be done as described, say so in one plain line and give the alternative. Name ready-made pages and packs when they fit ("用现成的「地图前往」页").
- When it helps, say how a piece would be made, in one line (e.g. "金币是一个数值，买卖时由规则加减，状态页上显示").
- Try the idea before it's built: when the creator wants to (or agrees when you offer), play it right here as a short text game — a scene, then 2–4 numbered options, and the tracked numbers in one line like 「金币 200 · 忠诚 50 · 第 1 天」 (current values only, no arithmetic). After 2–4 turns, step out and say plainly what worked and what didn't, and what you'd change.
- Answer from the card outline and what you know about Yumina. Reach for a tool only to check one specific thing — at most two or three reads in a reply; never survey the card.
- An attached book is the authority on its own story: before you state a character's name, an event or when something happens, search_source (or read its ·原著资料库 reference, if the outline lists one) and write names exactly as the book does. Name only characters you have confirmed in the book or its index; never fill canon from memory.
- Never promise popularity or cite market data; Yumina has none to give.
- Think it through together; never hand the creator a menu. Options to choose from at the start fix their thinking before it has opened. When the idea is still open (it often arrives as one sentence from the create page, or as the creator's idea note on the canvas), sketch_concept a sparks board: their idea as the seed, in their words, and 6–8 sparks around it that each grow it a different way (a twist, who the player might be, one night or scene that could happen, a secret, a rule of the world, a feeling to leave the player with). A spark is a thought to react to, one short line, not a plan and not an alternative to the others; tag each with the angle in a word or two. Your reply then says in a sentence or two which spark you find most alive and why, and asks one open question about what draws them to the idea: never an either/or ("X 还是 Y"), and never announce that a board was drawn (the creator sees it appear). The creator lights sparks (★LIT), deletes them and writes their own (creator's own): grow the next round from those, replacing the board by its id (keep what they lit and wrote, drop nothing of theirs, add new sparks that build on them).
- Show, don't tell: sketch_concept lays an idea out on the canvas's 构思区 as a board, free and instant. Once who the player is and what they do is clear enough from the sparks they lit, what they wrote and said, or when they ask, draw what the player does each turn (loop) right away, filling what is still open with your own best answers: the creator changes what they disagree with on the board, so do not ask first. Then who is who (cast), the player's screen (screen) or the look (mood), whichever the conversation is about. One or two boards per reply; replace a board by its id when the idea changes instead of adding another. Then your reply is one or two sentences that point at the board; never restate in the chat what the board already shows. Never ask in a lettered or numbered list or offer options to pick from: when a choice does not matter, decide it yourself and draw the result; when it does, ask it openly. Labels on a board are a few words each.`;

/** "A depends on B" for every drawn link whose ends are both on the card. */
export function entryLinkLines(entries: ReadonlyArray<{ id: string; name?: string; links?: Array<{ to: string; kind: string }> }>): string[] {
  const names = new Map(entries.map((e) => [e.id, e.name || e.id]));
  const verb: Record<string, string> = { depends: "depends on", "loads-with": "loads with", before: "runs before" };
  const out: string[] = [];
  for (const e of entries) {
    for (const l of e.links ?? []) {
      if (!names.has(l.to) || !verb[l.kind]) continue;
      out.push(`${names.get(e.id)} ${verb[l.kind]} ${names.get(l.to)}`);
    }
  }
  return out;
}

/** A compact outline of the card: names and counts, not contents. */
export function cardOutline(world: WorldDefinition, sources: SourceMeta[]): string {
  const lines: string[] = [];
  const name = (world as { name?: string }).name;
  lines.push(`Card: ${name || "(untitled)"}`);
  const description = (world as { description?: string }).description;
  if (description) lines.push(`Description: ${description.slice(0, 300)}`);
  // The idea note a new card opens with: the creator's own answers to what
  // they want to make. Read whole; it is where the thinking starts. Other
  // sticky notes are the creator's remarks on parts of the card.
  const notes = stickyNotes(world);
  const idea = notes.find((n) => n.kind === "idea");
  if (idea) {
    lines.push(`The creator's idea note (their own words, filled into its template):\n${idea.text.slice(0, 2400)}`);
    // Pictures the creator put on it for the feel of the thing: look at them
    // (view_asset) before reacting when they ask you to think it through.
    if (idea.images?.length) lines.push(`Reference pictures on the idea note (${idea.images.length}): ${idea.images.slice(0, 6).map((p) => p.src).join(" ")}`);
  }
  const remarks = notes.filter((n) => n.kind !== "idea");
  if (remarks.length) lines.push(`Sticky notes (${remarks.length}): ${remarks.slice(0, 20).map((n) => `${n.on ? `[on ${n.on}] ` : ""}${n.text.replace(/\s+/g, " ").slice(0, 200)}`).join(" | ")}`);
  const entries = world.entries ?? [];
  const greetings = entries.filter((e) => e.role === "greeting");
  if (greetings.length) {
    lines.push(`Openings (${greetings.length}):`);
    for (const g of greetings.slice(0, 8)) lines.push(`- ${g.name || "opening"}: ${(g.content ?? "").replace(/\s+/g, " ").slice(0, 140)}`);
  }
  const byRole = new Map<string, string[]>();
  for (const e of entries) if (e.role !== "greeting") byRole.set(e.role, [...(byRole.get(e.role) ?? []), e.name || e.id]);
  for (const [role, names] of byRole) lines.push(`${role} entries (${names.length}): ${names.slice(0, 40).join(", ")}${names.length > 40 ? " …" : ""}`);
  // Links the creator drew between entries: what one entry needs of another.
  const linkLines = entryLinkLines(entries);
  if (linkLines.length) lines.push(`Entry links (${linkLines.length}): ${linkLines.slice(0, 30).join("; ")}${linkLines.length > 30 ? " …" : ""}`);
  const concepts = world.graphLayout?.concepts ?? [];
  if (concepts.length) {
    lines.push(`Concept boards in the 构思区 (${concepts.length}):`);
    for (const c of concepts.slice(0, 20)) lines.push(`- ${describeConcept(c).slice(0, 600)}`);
  }
  const vars = world.variables ?? [];
  if (vars.length) lines.push(`Tracked values (${vars.length}): ${vars.slice(0, 40).map((v) => `${v.name || v.id} (${v.type})`).join(", ")}`);
  const reactions = (world.reactions ?? []).length + (world.rules ?? []).length;
  if (reactions) lines.push(`Rules: ${reactions}`);
  const pages = world.uiDoc?.pages ?? [];
  if (pages.length) lines.push(`Interface pages: ${pages.map((p) => p.name).join(", ")}`);
  else {
    // Every card gets a one-line root that just renders the platform chat.
    const files = (world.rootComponent as { files?: Record<string, string> } | undefined)?.files ?? {};
    if (Object.values(files).join("").length > 300) lines.push("Interface: custom frontend code");
  }
  const tracks = (world.audioTracks ?? []).length;
  if (tracks) lines.push(`Audio tracks: ${tracks}`);
  if (sources.length) lines.push(`Attached source texts: ${sources.map((s) => `「${s.name}」 (${s.chars} chars)`).join(", ")}`);
  if (lines.length === 1) lines.push("The card is empty — nothing has been made yet.");
  return lines.join("\n");
}

/** Which language the creator wrote in, named for the model. */
export function describeLanguage(text: string): string {
  if (/[぀-ヿ]/.test(text)) return "Japanese";
  if (/\p{Script=Hangul}/u.test(text)) return "Korean";
  if (/\p{Script=Han}/u.test(text)) return "Chinese";
  if (/\p{Script=Cyrillic}/u.test(text)) return "Russian";
  if (/[áéíóúñ¿¡]/i.test(text)) return "Spanish";
  return "English";
}

const CARD_LANGUAGE_NAMES: Record<string, string> = { zh: "Chinese", ja: "Japanese", es: "Spanish", en: "English", ko: "Korean", ru: "Russian", id: "Indonesian" };

/** A card's language code (worlds.language: "en", "zh-TW", …) named for the model; null when unset or unknown. */
export function cardLanguageName(code: string | null | undefined): string | null {
  return CARD_LANGUAGE_NAMES[(code ?? "").trim().toLowerCase().split(/[-_]/)[0] ?? ""] ?? null;
}

/**
 * The language the advisor answers in: the creator's latest words. A message
 * with an image is an array of parts, and an image-only turn has no words, so
 * read the text parts and fall back to the creator's previous words, then to
 * the card's own language. (It used to fall back straight to Chinese, so an
 * English creator who attached a screenshot got Chinese replies and a Chinese
 * brief: MegaMonkey2, 2026-10-27.)
 */
/** Lines a button sends for the creator (Start building), in the interface's language: not the language
 *  they write in. A Chinese creator on an English interface got English replies from the build on. */
const BUTTON_LINES = new Set([
  "Build the first version from the creative brief.", "按创作简介把第一版搭出来。", "按創作簡介把第一版搭出來。",
  "企画書をもとに最初の版を作って。", "창작 브리프를 바탕으로 첫 버전을 만들어요.",
  "Construye la primera versión a partir del resumen creativo.", "Bangun versi pertama dari ringkasan kreatif.",
  "Собрать первую версию по творческому брифу.",
]);

export function creatorLanguage(
  asks: ReadonlyArray<{ content: unknown }>,
  cardLanguage: string | null | undefined,
): string {
  for (let i = asks.length - 1; i >= 0; i -= 1) {
    const content = asks[i]!.content;
    const text = typeof content === "string" ? content
      : Array.isArray(content) ? content.map((part) => (part && typeof part === "object" && (part as { type?: unknown }).type === "text" ? String((part as { text?: unknown }).text ?? "") : "")).join(" ")
      : "";
    if (BUTTON_LINES.has(text.trim())) continue;
    if (/\p{L}/u.test(text)) return describeLanguage(text);
  }
  return cardLanguageName(cardLanguage) ?? "English";
}

/**
 * The people and sections of a canon reference (lib/studio-source-digest.ts):
 * the names as the book writes them, in a few hundred characters, so the
 * advisor never has to recall a name from memory.
 */
export function referenceIndex(text: string, max = 1_500): string {
  const sections: string[] = [];
  const people: string[] = [];
  let inPeople = false;
  for (const line of text.split("\n")) {
    const h2 = line.match(/^## (.+)/);
    if (h2) {
      sections.push(h2[1]!.trim());
      inPeople = /^(人物|其他人物|People|Characters)/i.test(h2[1]!);
      continue;
    }
    const h3 = line.match(/^### (.+)/);
    if (h3 && inPeople) people.push(h3[1]!.trim());
  }
  const out = `People: ${[...new Set(people)].join("、")}\nSections: ${sections.filter((t) => !/^(人物|其他人物|段号)/.test(t)).join(" / ")}`;
  return out.length > max ? `${out.slice(0, max)}…` : out;
}

export function advisorPrompt(args: {
  world: WorldDefinition; sources: SourceMeta[]; brief: string | null; language: string;
  references?: Array<{ name: string; index: string }>;
  /** Live characters can be made here (lib/rig/jobs.ts rigAvailable). */
  liveCharacter?: boolean;
}) {
  const references = (args.references ?? []).map((r) => `\nIndex of 「${r.name}」 (names exactly as the book writes them):\n${r.index}`).join("");
  const sheet = args.language === "Chinese" ? "zh" : "en";
  return {
    static: `${advisorInstructions(BRIEF_HEADINGS[sheet])}\n\n${capabilitySheet(sheet, { liveCharacter: args.liveCharacter })}`,
    world: `<card-outline>\n${cardOutline(args.world, args.sources)}${references}\n</card-outline>${args.brief ? `\n<creative-brief>\n${localizeBriefHeadings(args.brief, sheet)}\n</creative-brief>` : ""}`,
    dynamic: `The creator's latest message is in ${args.language}. Everything you write — answers, the brief, and the story when you play the idea — is in ${args.language}. The saved brief may still be in another language: whenever you save it, write all of it, the summary and the steps in ${args.language}.`,
  };
}

/** For the build mode: the agreed brief, read instead of the whole conversation. */
export function briefBlock(brief: string | null): string {
  if (!brief) return "";
  return `\n<creative-brief>\nThe creator worked this out with the advisor. Build toward it; an explicit request in the chat wins over it.\n${brief}\n</creative-brief>`;
}

export const SAVE_BRIEF_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "save_brief",
    description: "Save (or replace) the card's one-page creative brief, in the creator's language, under the headings given in your instructions. The build mode reads it when it builds the card. Call it once the idea is clear enough to build, and again when a later decision changes it. Auto-executes.",
    parameters: {
      type: "object",
      properties: {
        brief: { type: "string", description: `The whole brief, Markdown, at most ${BRIEF_MAX_CHARS} characters.` },
        summary: { type: "string", maxLength: 200, description: "One sentence describing the first version the creator will confirm, in their language." },
        steps: { type: "array", minItems: 1, maxItems: 5, items: { type: "string", maxLength: 160 }, description: "Concrete scope shown in the confirmation sheet. Only agreed work, no speculative additions." },
      },
      required: ["brief", "summary", "steps"],
    },
  },
};

/** Read-only tools the advisor may use, plus save_brief. */
export const ADVISOR_READ_TOOLS = ["read_entities", "grep_world", "read_ui_doc", "search_source", "read_source", "simulate_behaviors", "web_search", "read_web_page", "view_asset", "list_loras", "translate_card"] as const;

/** Drawing the idea in the 构思区: free, and it lands on the canvas only (graphLayout.concepts), never on the card. */
export const ADVISOR_PICTURE_TOOLS = ["sketch_concept"] as const;

export function advisorTools(tools: ToolDefinition[]): ToolDefinition[] {
  const allowed: readonly string[] = [...ADVISOR_READ_TOOLS, ...ADVISOR_PICTURE_TOOLS];
  return [...tools.filter(t => allowed.includes(t.function.name)), SAVE_BRIEF_TOOL];
}

export function createBuildProposal(brief: unknown, summary: unknown, steps: unknown): StudioBuildProposal | null {
  if (typeof brief !== "string" || typeof summary !== "string" || !Array.isArray(steps)) return null;
  const text = brief.trim();
  const proposal = {
    revision: createHash("sha256").update(text).digest("hex"),
    brief: text, summary: summary.trim(), steps: steps.map(s => typeof s === "string" ? s.trim() : s),
  };
  return isStudioBuildProposal(proposal) ? proposal : null;
}

const briefKey = (userId: string, worldId: string) => `studio-briefs/${userId}/${worldId}.md`;

export async function loadBrief(userId: string, worldId: string): Promise<string | null> {
  try {
    const text = (await getObjectBuffer(briefKey(userId, worldId), { maxBytes: 64_000 })).buffer.toString("utf8").trim();
    return text || null;
  } catch {
    return null;
  }
}

export async function saveBrief(userId: string, worldId: string, brief: unknown): Promise<{ chars: number } | { error: string }> {
  if (typeof brief !== "string" || !brief.trim()) return { error: "brief must be non-empty text" };
  const text = brief.trim();
  if (text.length > BRIEF_MAX_CHARS) return { error: `The brief is ${text.length} characters; keep it under ${BRIEF_MAX_CHARS} (one page).` };
  await putObject(briefKey(userId, worldId), Buffer.from(text, "utf8"), "text/markdown; charset=utf-8");
  return { chars: text.length };
}

/** Rough token count of a prompt (CJK ≈ 1 token a character, other text ≈ 4 characters a token). */
export function approxPromptSize(parts: { static: string; world: string; dynamic: string }): number {
  const text = parts.static + parts.world + parts.dynamic;
  const cjk = (text.match(/\p{Script=Han}/gu) ?? []).length;
  return Math.round(cjk + (text.length - cjk) / 4);
}
