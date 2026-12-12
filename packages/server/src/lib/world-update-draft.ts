/**
 * 「起草更新说明」: on request, a first draft of a card's update note, written
 * from what actually changed since the last note (or the last publication).
 * The creator edits it before anything is saved; nothing here posts or stores.
 *
 * Asked for by a creator in the community (12/04) and scoped by Jason: never
 * automatic, a button for when you want it. Free and rate-limited like the
 * voice describe helper: one short call on a cheap model.
 */
import { and, desc, eq, inArray, lte } from "drizzle-orm";
import { diffWorldSchemas, migrateWorldDefinition, type WorldChange } from "@yumina/engine";
import { MAX_WORLD_UPDATE_CONTENT, MAX_WORLD_UPDATE_TITLE } from "@yumina/shared";
import { readOwn } from "../db/index.js";
import { worldPendingEdits, worldUpdates, worldVersions, worlds } from "../db/schema.js";
import { env } from "./env.js";
import { createProvider } from "./llm/provider-factory.js";
import { recordUsageLog } from "./usage-log.js";
import { describeLanguage } from "./tts/voice-describe.js";

export const UPDATE_DRAFT_MODEL = "google/gemini-3-flash-preview";
/** Per account and hour: plenty for drafting and redrafting a few notes. */
export const UPDATE_DRAFT_PER_HOUR = 20;
const TIMEOUT_MS = 30_000;
/** What the model reads about the changes; the rest is counted, not shown. */
const CHANGES_MAX = 14_000;
const FIELD_MAX = 400;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const migrate = (schema: unknown) => migrateWorldDefinition((schema ?? {}) as any);

export type UpdateDraftResult =
  | { ok: true; title: string; content: string }
  | { ok: false; code: "NOT_FOUND" | "NO_BASELINE" | "NO_CHANGES" | "DRAFT_FAILED" };

const KIND_LABEL: Record<WorldChange["kind"], string> = {
  entry: "Entry", variable: "Variable", rule: "Behavior", reaction: "Reaction", audio: "Audio track",
  sceneImage: "Scene image", customUI: "Interface code", meta: "Card info",
};

function clip(text: string, max: number) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

const HAS_WORD = /\p{L}/u;
const CJK = /[぀-ヿ㐀-鿿가-힯]/;
/** Tokens that look like class names, ids, paths or CSS, not words a player reads. */
const CODEY = /^[a-z0-9_:\-\/\[\]\.%#=!?()]+$/;

/** Words the interface shows: JSX text and quoted strings that read like language, not like code. */
export function screenText(code: string): Set<string> {
  const out = new Set<string>();
  const keep = (raw: string) => {
    const text = raw.replace(/\s+/g, " ").trim();
    if (text.length < 2 || text.length > 80 || !HAS_WORD.test(text) || /[{}<>;=]|\$\{|=>|https?:/.test(text)) return;
    if (!CJK.test(text)) {
      const words = text.split(" ");
      if (words.length < 2 && !/^[A-Z][a-z]+[.!?]?$/.test(text)) return;
      if (words.every((w) => CODEY.test(w))) return;
    }
    out.add(text);
  };
  for (const m of code.matchAll(/>([^<>{}]+)</g)) keep(m[1]!);
  for (const m of code.matchAll(/"((?:[^"\\\n]|\\.){2,80})"|'((?:[^'\\\n]|\\.){2,80})'|`([^`$\\\n]{2,80})`/g)) keep(m[1] ?? m[2] ?? m[3] ?? "");
  return out;
}

const TEXT_SHOWN = 12;

/** What a change to interface code put on or took off the screen, as the model reads it. */
function interfaceTextLines(before: string, after: string): string[] {
  const was = screenText(before);
  const now = screenText(after);
  const added = [...now].filter((t) => !was.has(t));
  const removed = [...was].filter((t) => !now.has(t));
  const show = (list: string[]) => list.slice(0, TEXT_SHOWN).map((t) => `"${clip(t, 60)}"`).join(" · ")
    + (list.length > TEXT_SHOWN ? ` (+${list.length - TEXT_SHOWN} more)` : "");
  const lines: string[] = [];
  if (added.length) lines.push(`    new text on screen: ${show(added)}`);
  if (removed.length) lines.push(`    text no longer on screen: ${show(removed)}`);
  if (!lines.length) lines.push("    (code only: no text on screen changed)");
  return lines;
}

/** The change list the model reads: one line per item, with what its fields said before and after. */
export function describeChanges(changes: WorldChange[]): string {
  const lines: string[] = [];
  let used = 0;
  let hidden = 0;
  for (const change of changes) {
    const head = `- ${change.op} ${KIND_LABEL[change.kind] ?? change.kind}${change.name ? ` "${clip(change.name, 80)}"` : ""}`;
    const body = change.kind === "customUI"
      ? (change.fields ?? []).flatMap((f) => interfaceTextLines(f.before, f.after))
      : (change.fields ?? []).map((f) => {
        if (change.op === "added") return `    ${f.field}: ${clip(f.after, FIELD_MAX)}`;
        if (change.op === "removed") return `    ${f.field} was: ${clip(f.before, FIELD_MAX)}`;
        return `    ${f.field}: ${clip(f.before, FIELD_MAX) || "(empty)"} → ${clip(f.after, FIELD_MAX) || "(empty)"}`;
      });
    const block = [head, ...body].join("\n");
    if (used + block.length > CHANGES_MAX) { hidden++; continue; }
    lines.push(block);
    used += block.length + 1;
  }
  if (hidden) lines.push(`(${hidden} more changes not shown)`);
  return lines.join("\n");
}

function draftSystem(language: string) {
  return [
    "You write the update note a game creator posts to their players when their interactive story card changes.",
    "You get the card's name and a list of what changed, item by item. Write what a player will notice: new characters, places, events, endings, systems, fixes to how the story behaves, new music or pictures.",
    "Group small edits together. Leave out internal details players never see (ids, keyword lists, trigger settings, code), unless they change what happens in play.",
    "For interface code you get the text that appeared on or left the screen: name those buttons, panels and labels as what the player now sees. When an interface item says only \"code only\", say at most that the interface was adjusted, or leave it out.",
    "Do not invent anything the list does not show. If a change is unclear, describe it plainly or leave it out.",
    `Write in ${language}, in the creator's voice, short and concrete. A short bullet list with "- " when there are several changes, one or two plain sentences when there are few.`,
    "Start straight with the changes: no greeting, no thanks, no sign-off, no headings. Never claim the game is smoother, better, richer or more stable unless the list shows exactly that; say what changed, not how it will feel, and never add a purpose (\"to improve…\", \"for a better…\").",
    `Answer with JSON only: {"title": "a short title naming the main change, under 40 characters", "content": "the note, under 600 characters"}.`,
  ].join("\n");
}

function parseDraft(raw: string): { title: string; content: string } | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as { title?: unknown; content?: unknown };
    const title = typeof parsed.title === "string" ? parsed.title.replace(/\s+/g, " ").trim().slice(0, MAX_WORLD_UPDATE_TITLE) : "";
    const content = typeof parsed.content === "string" ? parsed.content.trim().slice(0, MAX_WORLD_UPDATE_CONTENT) : "";
    return title || content ? { title, content } : null;
  } catch {
    return null;
  }
}

/**
 * What the note should cover: the content players saw when the last note was
 * written, or, with no note yet, the last publication before the current one.
 */
async function pickBaseline(worldId: string, userId: string, current: ReturnType<typeof migrate>) {
  const database = await readOwn(userId);
  const shown = ["live", "publish"];
  const [lastNote] = await database.select({ createdAt: worldUpdates.createdAt }).from(worldUpdates)
    .where(eq(worldUpdates.worldId, worldId)).orderBy(desc(worldUpdates.createdAt)).limit(1);
  if (lastNote) {
    const [atNote] = await database.select({ schema: worldVersions.schema }).from(worldVersions)
      .where(and(eq(worldVersions.worldId, worldId), inArray(worldVersions.source, shown), lte(worldVersions.createdAt, lastNote.createdAt)))
      .orderBy(desc(worldVersions.createdAt), desc(worldVersions.id)).limit(1);
    if (atNote) return migrate(atNote.schema);
  }
  const recent = await database.select({ schema: worldVersions.schema }).from(worldVersions)
    .where(and(eq(worldVersions.worldId, worldId), inArray(worldVersions.source, shown)))
    .orderBy(desc(worldVersions.createdAt), desc(worldVersions.id)).limit(2);
  for (const row of recent) {
    const schema = migrate(row.schema);
    if (diffWorldSchemas(schema, current).changes.length > 0) return schema;
  }
  return null;
}

export async function draftWorldUpdateNote(input: { userId: string; worldId: string; lang: unknown }): Promise<UpdateDraftResult> {
  const database = await readOwn(input.userId);
  const [world] = await database.select({ name: worlds.name, schema: worlds.schema }).from(worlds)
    .where(and(eq(worlds.id, input.worldId), eq(worlds.creatorId, input.userId))).limit(1);
  if (!world) return { ok: false, code: "NOT_FOUND" };
  const [pending] = await database.select({ schema: worldPendingEdits.schema }).from(worldPendingEdits)
    .where(eq(worldPendingEdits.worldId, input.worldId)).limit(1);
  const current = migrate(pending?.schema ?? world.schema);
  const baseline = await pickBaseline(input.worldId, input.userId, current);
  if (!baseline) return { ok: false, code: "NO_BASELINE" };
  const diff = diffWorldSchemas(baseline, current, { detail: true });
  if (diff.changes.length === 0) return { ok: false, code: "NO_CHANGES" };
  if (!env.YUMINA_OPENROUTER_KEY) return { ok: false, code: "DRAFT_FAILED" };

  const started = Date.now();
  try {
    const provider = createProvider("openrouter", env.YUMINA_OPENROUTER_KEY);
    let out = "";
    let usage: { promptTokens: number; completionTokens: number; totalTokens: number } | undefined;
    for await (const chunk of provider.generateStream({
      model: UPDATE_DRAFT_MODEL,
      messages: [
        { role: "system", content: draftSystem(describeLanguage(input.lang)) },
        { role: "user", content: `Card: ${clip(world.name, 120)}\n\nWhat changed:\n${describeChanges(diff.changes)}` },
      ],
      maxTokens: 900,
      temperature: 0.4,
      responseFormat: { type: "json_object" },
      reasoningEffort: "none",
      disableReasoning: true,
      singleAttempt: true,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })) {
      if (chunk.type === "text") out += chunk.content;
      if (chunk.type === "done" && chunk.usage) usage = chunk.usage;
      if (chunk.type === "error") throw new Error(chunk.content || "update draft failed");
    }
    if (usage) {
      void recordUsageLog({
        userId: input.userId, model: UPDATE_DRAFT_MODEL, endpoint: "update-note-draft",
        promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, totalTokens: usage.totalTokens,
        apiKeyTier: "internal", generationTimeMs: Date.now() - started,
      }).catch(() => { /* logged inside */ });
    }
    const draft = parseDraft(out);
    return draft ? { ok: true, ...draft } : { ok: false, code: "DRAFT_FAILED" };
  } catch (error) {
    console.warn(`[update-draft] failed (${Date.now() - started}ms):`, error instanceof Error ? error.message : error);
    return { ok: false, code: "DRAFT_FAILED" };
  }
}
