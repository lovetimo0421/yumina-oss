import { z } from "zod";
import type { WorldDefinition, WorldEntry, Variable } from "../types/index.js";

/**
 * A game's contract with Yumina: what the game tells a character every turn,
 * what it reads back, and what the character may ask the game to do.
 *
 * A game has one manifest; every card written for that game, by anyone, runs
 * inside it. On yumina.io the developer registers it; a game that embeds the
 * engine passes its own (game/turn.ts). The manifest
 * adds the plumbing variables and the game's shared rules to the card on each
 * turn, so a card author writes only the person — and a renamed variable can
 * never cut a character off from its game.
 *
 * The AI only ever proposes. Actions are checked here against the manifest
 * (parameters, the game's allow-list for this turn, per-conversation and
 * per-period limits counted from the save's own memory), and the game applies
 * them with its own rules and reports back what really happened.
 */

const VAR_ID = /^[a-z][a-z0-9_]{0,39}$/;
/** Ids the manifest itself owns on every card. */
export const RESERVED_VARIABLE_IDS = new Set(["choices", "action", "allowed_actions"]);

const description = z.string().trim().min(1).max(500);

const inputSchema = z.object({
  id: z.string().regex(VAR_ID, "lowercase letters, digits and _ (max 40), starting with a letter"),
  type: z.enum(["number", "string", "boolean", "json"]),
  description,
  /** What Studio playtests with; the game sends the real value every turn. */
  example: z.unknown().optional(),
}).strict();

const outputSchema = z.object({
  id: z.string().regex(VAR_ID),
  type: z.enum(["number", "string", "boolean"]),
  description,
  min: z.number().optional(),
  max: z.number().optional(),
  /** The value when the AI does not set it this turn. */
  default: z.union([z.number(), z.string(), z.boolean()]).optional(),
}).strict();

const paramSchema = z.object({
  type: z.enum(["number", "string", "boolean"]),
  description: z.string().trim().max(300).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  /** For strings: the only values allowed. */
  enum: z.array(z.string().min(1).max(80)).min(1).max(200).optional(),
  optional: z.boolean().optional(),
}).strict();

/**
 * One condition on the game's inputs for an action to be on offer this turn ("hearts at least 2"):
 * the game sends the input every turn and Yumina checks it, so the rule lives in the manifest, not in
 * every game's code. `reason` is what the character is told when it fails (it declines in its own words).
 */
const conditionSchema = z.object({
  input: z.string().regex(VAR_ID),
  min: z.number().optional(),
  max: z.number().optional(),
  /** The input equals this. */
  is: z.union([z.string().max(80), z.number(), z.boolean()]).optional(),
  /** The input is one of these. */
  in: z.array(z.string().min(1).max(80)).min(1).max(50).optional(),
  reason: z.string().trim().max(200).optional(),
}).strict();

const actionSchema = z.object({
  id: z.string().regex(VAR_ID),
  description,
  params: z.record(z.string().regex(VAR_ID), paramSchema).refine((p) => Object.keys(p).length <= 8, "at most 8 params").default({}),
  limits: z.object({
    /** Times per conversation with one character. */
    perConversation: z.number().int().min(1).max(100).optional(),
    /** Times per in-game period (the `period` the game sends: a day, a week, a run) with one character. */
    perPeriod: z.number().int().min(1).max(100).optional(),
  }).strict().default({}),
  /** All must hold for the action to be on offer (see conditionSchema). */
  when: z.array(conditionSchema).max(8).optional(),
  /**
   * Only when the player asks for it in this very line: the character never offers or does it unasked.
   * An allowed action is otherwise fair game (a wall "mended the town" twice without being asked).
   */
  onlyWhenAsked: z.boolean().optional(),
}).strict();

export const gameManifestSchema = z.object({
  version: z.literal(1),
  game: z.object({
    /** `steam:<appid>`, or a slug for a game that is not on Steam. */
    id: z.string().regex(/^(?:steam:\d{1,12}|[a-z0-9][a-z0-9-]{1,63})$/, "steam:<appid> or a lowercase slug"),
    name: z.string().trim().min(1).max(80),
  }).strict(),
  /** What every character in this game knows and how they speak: shown before the card's own entries. */
  rules: z.string().max(12_000).optional(),
  inputs: z.array(inputSchema).max(64).default([]),
  outputs: z.array(outputSchema).max(16).default([]),
  actions: z.array(actionSchema).max(32).default([]),
  /** Suggested replies the player can tap: how many (0 = none). */
  choices: z.number().int().min(0).max(5).default(3),
  /**
   * The game's mod reads content packs players make on yumina.io without code (lib/game-link/packs.ts):
   * the game page then offers "Make a content pack". Only for a mod that really reads them (the Stardew kit does).
   */
  packs: z.object({
    /** The mod loader a pack is for; SMAPI (Stardew Valley) today. */
    loader: z.literal("smapi"),
    /** The mod's UniqueID: what a pack's manifest names in ContentPackFor. */
    modId: z.string().regex(/^[A-Za-z0-9_.-]{3,80}$/),
    /** Who players can write for, by the name the mod knows them by; the editor offers these (others can be typed). */
    characters: z.array(z.object({
      id: z.string().regex(/^[A-Za-z0-9_.' -]{1,40}$/),
      name: z.string().trim().min(1).max(40),
      /** The name in other languages, by language code ("zh"). */
      names: z.record(z.string().max(10), z.string().trim().min(1).max(40)).optional(),
    }).strict()).max(200).default([]),
  }).strict().optional(),
}).strict().superRefine((m, ctx) => {
  const seen = new Set<string>();
  for (const [list, field] of [[m.inputs, "inputs"], [m.outputs, "outputs"]] as const) {
    list.forEach((v, i) => {
      if (RESERVED_VARIABLE_IDS.has(v.id)) ctx.addIssue({ code: "custom", path: [field, i, "id"], message: `"${v.id}" is reserved` });
      if (seen.has(v.id)) ctx.addIssue({ code: "custom", path: [field, i, "id"], message: `"${v.id}" is declared twice` });
      seen.add(v.id);
    });
  }
  const actions = new Set<string>();
  const inputs = new Map(m.inputs.map((v) => [v.id, v.type]));
  m.actions.forEach((a, i) => {
    if (a.id === "none" || actions.has(a.id)) ctx.addIssue({ code: "custom", path: ["actions", i, "id"], message: `"${a.id}" is reserved or declared twice` });
    actions.add(a.id);
    (a.when ?? []).forEach((c, j) => {
      const type = inputs.get(c.input);
      if (!type) ctx.addIssue({ code: "custom", path: ["actions", i, "when", j, "input"], message: `"${c.input}" is not one of the inputs` });
      else if ((c.min !== undefined || c.max !== undefined) && type !== "number") ctx.addIssue({ code: "custom", path: ["actions", i, "when", j, "input"], message: `min/max need a number input; "${c.input}" is ${type}` });
      if (c.min === undefined && c.max === undefined && c.is === undefined && !c.in) ctx.addIssue({ code: "custom", path: ["actions", i, "when", j], message: "say what the input must be: min, max, is or in" });
    });
  });
});

export type GameManifest = z.infer<typeof gameManifestSchema>;
export type ManifestAction = GameManifest["actions"][number];
export type ManifestOutput = GameManifest["outputs"][number];
export type ManifestCondition = NonNullable<ManifestAction["when"]>[number];

/** An action the game reports back on a later turn. */
export interface ActionResult {
  turnId: string;
  action: string;
  applied: boolean;
  /** What actually happened, in the game's words ("gave 200 gold"), or why not. */
  note?: string;
}

/** Why an action was rejected, for the game to branch on (`reason` is for people). */
export type RejectCode = "unknown_action" | "not_allowed" | "limit" | "invalid_params" | "said_not_done";

/** An action the AI asked for on this turn, after the manifest checked it. */
export interface ProposedAction {
  id: string;
  params: Record<string, number | string | boolean>;
  /** accepted: the game should apply it. rejected: the game must not. */
  status: "accepted" | "rejected";
  code?: RejectCode;
  reason?: string;
  /** said_not_done: what the character's words handed over, in its words. */
  said?: string;
}

/** The languages refusal reasons are written in; the game's `language` picks one, English otherwise. */
export type ReasonLanguage = "en" | "zh-Hans" | "zh-Hant";
export function reasonLanguage(language: string | undefined): ReasonLanguage {
  const l = (language ?? "").toLowerCase();
  if (/hant|zh-tw|zh-hk|traditional|繁/.test(l)) return "zh-Hant";
  if (/^zh|chinese|中文|汉语|漢語/.test(l)) return "zh-Hans";
  return "en";
}

/** Why an action is refused, for the character and for the game's narration, in the reply's language. */
export const REASONS = {
  notAllowed: { en: "the game does not allow it right now", "zh-Hans": "游戏这一轮不允许", "zh-Hant": "遊戲這一輪不允許" },
  nothingToOffer: { en: "nothing the game could offer right now", "zh-Hans": "游戏这一轮没有可以给的", "zh-Hant": "遊戲這一輪沒有可以給的" },
  unknownAction: { en: "not an action of this game", "zh-Hans": "清单里没有这个动作", "zh-Hant": "清單裡沒有這個動作" },
  limitConversation: (n: number) => ({
    en: `already done ${n === 1 ? "once" : `${n} times`} in this conversation, the most allowed`,
    "zh-Hans": `这段对话里已经做过 ${n} 次，到上限了`, "zh-Hant": `這段對話裡已經做過 ${n} 次，到上限了`,
  }),
  condition: (c: ManifestCondition) => {
    const want = c.min !== undefined && c.max !== undefined ? `${c.min}–${c.max}` : c.min !== undefined ? `at least ${c.min}` : c.max !== undefined ? `at most ${c.max}` : c.in ? `one of ${c.in.join(", ")}` : String(c.is);
    const zh = c.min !== undefined && c.max !== undefined ? `${c.min}–${c.max}` : c.min !== undefined ? `至少 ${c.min}` : c.max !== undefined ? `最多 ${c.max}` : c.in ? `是 ${c.in.join("、")} 之一` : `是 ${String(c.is)}`;
    return { en: `needs ${c.input} ${want}`, "zh-Hans": `需要 ${c.input} ${zh}`, "zh-Hant": `需要 ${c.input} ${zh}` };
  },
  limitPeriod: (n: number) => ({
    en: `already done ${n === 1 ? "once" : `${n} times`} this period, the most allowed; it can happen again next period`,
    "zh-Hans": `这个时段已经做过 ${n} 次，到上限了，下个时段才能再做`, "zh-Hant": `這個時段已經做過 ${n} 次，到上限了，下個時段才能再做`,
  }),
  invalidParams: (detail: string) => ({ en: detail, "zh-Hans": `参数不对（${detail}）`, "zh-Hant": `參數不對（${detail}）` }),
  saidNotDone: (said: string) => ({
    en: `the character said it would (${said}) but did not ask the game to, so nothing happened`,
    "zh-Hans": `角色嘴上答应了（${said}），但没有请游戏执行，什么都没发生`,
    "zh-Hant": `角色嘴上答應了（${said}），但沒有請遊戲執行，什麼都沒發生`,
  }),
} as const;

/** The game narrowing one action for this turn: fewer values, a tighter range. */
export interface AllowEntry {
  id: string;
  params?: Record<string, { enum?: string[]; min?: number; max?: number }>;
}

/** An action of the game the character may not take this turn, and why: told to the character. */
export interface UnavailableAction {
  id: string;
  code: "not_allowed" | "limit";
  reason: string;
}

export interface TurnActions {
  offered: ManifestAction[];
  unavailable: UnavailableAction[];
}

/** How many accepted actions this character already used, from the save's memory. */
export interface ActionUsage {
  conversation: Record<string, number>;
  period: Record<string, number>;
}

/** An action's params as the game narrowed them this turn; null when nothing is left to choose from. */
function narrow(action: ManifestAction, entry: AllowEntry | undefined): ManifestAction | null {
  if (!entry?.params) return action;
  const params = { ...action.params };
  for (const [name, limit] of Object.entries(entry.params)) {
    const spec = params[name];
    if (!spec) continue;
    if (spec.type === "string" && limit.enum) {
      const values = spec.enum ? limit.enum.filter((v) => spec.enum!.includes(v)) : [...new Set(limit.enum)];
      if (!values.length) return null;
      params[name] = { ...spec, enum: values };
    } else if (spec.type === "number" && (limit.min !== undefined || limit.max !== undefined)) {
      const min = Math.max(spec.min ?? -Infinity, limit.min ?? -Infinity);
      const max = Math.min(spec.max ?? Infinity, limit.max ?? Infinity);
      if (min > max) return null;
      params[name] = { ...spec, ...(Number.isFinite(min) ? { min } : {}), ...(Number.isFinite(max) ? { max } : {}) };
    }
  }
  return { ...action, params };
}

/**
 * The actions this turn: what the AI may take (the game's allow-list, narrowed as the game says,
 * minus spent limits), and every other action of the game with the reason it is not available,
 * so the character can decline in its own words instead of promising what the game won't do.
 */
/** The first of an action's conditions the game's inputs fail this turn, if any. A missing input fails. */
export function failedCondition(action: ManifestAction, inputs: Record<string, unknown>): ManifestCondition | null {
  for (const c of action.when ?? []) {
    const v = inputs[c.input];
    if (v === undefined || v === null) return c;
    if (c.min !== undefined && !(typeof v === "number" && v >= c.min)) return c;
    if (c.max !== undefined && !(typeof v === "number" && v <= c.max)) return c;
    if (c.is !== undefined && v !== c.is) return c;
    if (c.in && !(typeof v === "string" && c.in.includes(v))) return c;
  }
  return null;
}

export function turnActions(
  manifest: GameManifest, allow: readonly (string | AllowEntry)[] | undefined, usage: ActionUsage,
  blocked: Record<string, string> = {}, lang: ReasonLanguage = "en", inputs: Record<string, unknown> = {},
): TurnActions {
  const entries = allow ? new Map(allow.map((a) => (typeof a === "string" ? [a, { id: a }] : [a.id, a]))) : null;
  const offered: ManifestAction[] = [];
  const unavailable: UnavailableAction[] = [];
  const notAllowed = (id: string, fallback: string) => unavailable.push({ id, code: "not_allowed", reason: blocked[id]?.trim() || fallback });
  for (const a of manifest.actions) {
    if ((entries && !entries.has(a.id)) || blocked[a.id]?.trim()) { notAllowed(a.id, REASONS.notAllowed[lang]); continue; }
    const failed = failedCondition(a, inputs);
    if (failed) { notAllowed(a.id, failed.reason || REASONS.condition(failed)[lang]); continue; }
    const { perConversation, perPeriod } = a.limits;
    if (perConversation !== undefined && (usage.conversation[a.id] ?? 0) >= perConversation) {
      unavailable.push({ id: a.id, code: "limit", reason: REASONS.limitConversation(perConversation)[lang] });
      continue;
    }
    if (perPeriod !== undefined && (usage.period[a.id] ?? 0) >= perPeriod) {
      unavailable.push({ id: a.id, code: "limit", reason: REASONS.limitPeriod(perPeriod)[lang] });
      continue;
    }
    const narrowed = narrow(a, entries?.get(a.id));
    if (!narrowed) { notAllowed(a.id, REASONS.nothingToOffer[lang]); continue; }
    offered.push(narrowed);
  }
  return { offered, unavailable };
}

/** Actions the AI may still offer this turn: the game's allow-list (if any) minus spent limits. */
export function availableActions(manifest: GameManifest, allow: readonly (string | AllowEntry)[] | undefined, usage: ActionUsage): ManifestAction[] {
  return turnActions(manifest, allow, usage).offered;
}

function describeParams(action: ManifestAction): string {
  const parts = Object.entries(action.params).map(([name, p]) => {
    const range = p.enum ? `one of ${p.enum.map((v) => JSON.stringify(v)).join(", ")}`
      : p.type === "number" && (p.min !== undefined || p.max !== undefined) ? `number ${p.min ?? "…"}–${p.max ?? "…"}`
      : p.type;
    return `${name}${p.optional ? "?" : ""}: ${range}${p.description ? ` (${p.description})` : ""}`;
  });
  return (parts.length ? ` Params: ${parts.join("; ")}.` : "") + (action.onlyWhenAsked ? " Only when the player asks you for it in this very line; never offer or do it unasked." : "");
}

const ACTION_NONE = { id: "none" };

/**
 * The card as this turn runs it: the game's rules first, then the card's own
 * entries, plus the manifest's variables (inputs the AI reads, outputs and
 * `action` / `choices` it writes). A card variable with a manifest id is
 * replaced, so the manifest's description always wins.
 */
export function overlayManifest(world: WorldDefinition, manifest: GameManifest, offered: ManifestAction[], unavailable: UnavailableAction[] = []): WorldDefinition {
  const ids = new Set<string>([...manifest.inputs.map((v) => v.id), ...manifest.outputs.map((v) => v.id), ...RESERVED_VARIABLE_IDS]);
  const variables: Variable[] = world.variables.filter((v) => !ids.has(v.id));

  for (const input of manifest.inputs) {
    variables.push({
      id: input.id, name: input.id, type: input.type,
      defaultValue: input.example ?? (input.type === "number" ? 0 : input.type === "boolean" ? false : input.type === "json" ? {} : ""),
      aiAccess: "read", behaviorRules: `Set by the game every turn: ${input.description}`,
    } as Variable);
  }
  for (const output of manifest.outputs) {
    const fallback = output.default ?? (output.type === "number" ? 0 : output.type === "boolean" ? false : "");
    variables.push({
      id: output.id, name: output.id, type: output.type, defaultValue: fallback,
      ...(output.min !== undefined ? { min: output.min } : {}), ...(output.max !== undefined ? { max: output.max } : {}),
      aiAccess: "write", behaviorRules: `Set at the END of every reply. ${output.description}`,
    } as Variable);
  }
  if (manifest.choices > 0) {
    variables.push({
      id: "choices", name: "choices", type: "json", defaultValue: [], aiAccess: "write",
      behaviorRules: `Set at the END of every reply to exactly ${manifest.choices} short things the player could say next, `
        + "in the player's own first-person voice and the reply language, each under 40 characters, genuinely different in tone, "
        + "at least one about this very moment. They are the player's words, never yours.",
    } as Variable);
  }
  if (manifest.actions.length) {
    variables.push({
      id: "action", name: "action", type: "json", defaultValue: ACTION_NONE, aiAccess: "write",
      behaviorRules: (offered.length
        ? 'Set at the END of every reply: {"id":"none"} normally, or {"id":"<an action from allowed_actions>","params":{…}} '
          + "when you decide to do it this turn. The game checks it and makes it happen; you only narrate it. "
        : 'Set at the END of every reply to {"id":"none"}: nothing is available this turn. ')
        + "Your words and this value must agree. Never hand over, pay, teach or do anything in words without setting its action "
        + "in the same reply; if the player asks for something not available, or that you do not have, decline or put it off "
        + "in character with the reason in your own words. If your words hand something over anyway, still set its action: "
        + "the game will refuse it and tell you.",
    } as Variable);
    const lines = offered.length ? offered.map((a) => `${a.id}: ${a.description}${describeParams(a)}`) : ["none"];
    if (unavailable.length) lines.push("Not available this turn:", ...unavailable.map((u) => `${u.id}: ${u.reason}`));
    variables.push({
      id: "allowed_actions", name: "allowed_actions", type: "string",
      defaultValue: lines.join("\n"),
      aiAccess: "read",
      behaviorRules: "The only actions you may take this turn, set by the game, then the ones you may not and why. "
        + "Never promise or narrate anything else as done.",
    } as Variable);
  } else {
    variables.push({
      id: "action", name: "action", type: "json", defaultValue: ACTION_NONE, aiAccess: "write",
      behaviorRules: 'Always {"id":"none"}: this game has no actions. Never promise or narrate gifts, payments or other real effects as done.',
    } as Variable);
    variables.push({ id: "allowed_actions", name: "allowed_actions", type: "string", defaultValue: "none", aiAccess: "read" } as Variable);
  }

  const entries: WorldEntry[] = [...world.entries];
  const rules = [
    `You are a character inside the game ${manifest.game.name}. The player is talking to you inside the game.`,
    "Lines in [square brackets] come from the game, not from the player: treat them as stage directions and never quote them.",
    "You cannot change the game by words alone. Gifts, payments, lessons or any other real effect happen only through `action`, "
      + "and only once the game says it was applied. Results the game reports are facts; never contradict them.",
    manifest.rules?.trim() ?? "",
  ].filter(Boolean).join("\n\n");
  entries.unshift({
    id: "__game_rules", name: `${manifest.game.name} rules`, content: rules, role: "system", position: -1000,
    alwaysSend: true, keywords: [], conditions: [], conditionLogic: "all", enabled: true, section: "system-presets",
  });
  // Last thing before the reply, where small models still read it: what this turn really allows,
  // and the bookkeeping they otherwise drop now and then (no suggested replies, no action).
  // Said only in the variables, a character would refuse nothing and hand over what it doesn't have.
  const reminders: string[] = [];
  if (manifest.actions.length) {
    const can = offered.length ? offered.map((a) => `- ${a.id}${describeParams(a)}`).join("\n") : "- nothing";
    const cannot = unavailable.length ? `\nYou cannot, this turn:\n${unavailable.map((u) => `- ${u.id}: ${u.reason}`).join("\n")}` : "";
    reminders.push(`[From the game] This turn you can really do, through \`action\`:\n${can}${cannot}\n`
      + "Anything not under \"can\", including whatever is not on you or not here right now, you cannot hand over or do this turn: "
      + "say so, or put it off, in character. Never say \"take it\", pay, teach or promise something as done unless you set its "
      + "`action` in this same reply.");
  }
  if (manifest.choices > 0) {
    reminders.push(`After your line, always set \`choices\` to exactly ${manifest.choices} things the player could say next, `
      + (manifest.actions.length ? "and set `action` (\"none\" when nothing happens)." : "even when the line is short."));
  }
  if (manifest.outputs.length) {
    // the game reads these after every turn; a fast model writes the line and forgets them about half the time
    reminders.push("After your line, also set each of these game values, every reply, even a short one, each as its own rules say: "
      + manifest.outputs.map((o) => `\`${o.id}\``).join(", ") + ".");
  }
  if (reminders.length) {
    entries.push({
      id: "__game_turn_actions", name: "This turn", content: reminders.join("\n\n"),
      role: "system", position: 1000, alwaysSend: true, keywords: [], conditions: [], conditionLogic: "all", enabled: true,
      section: "post-history",
    });
  }

  return { ...world, variables, entries };
}

/** Values the game sends, coerced to the manifest's types and dropped when unknown. */
export function gameInputValues(manifest: GameManifest, values: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!values) return out;
  for (const input of manifest.inputs) {
    if (!(input.id in values)) continue;
    const v = values[input.id];
    if (input.type === "number" && typeof v === "number" && Number.isFinite(v)) out[input.id] = v;
    else if (input.type === "string" && typeof v === "string") out[input.id] = v.slice(0, 4000);
    else if (input.type === "boolean" && typeof v === "boolean") out[input.id] = v;
    else if (input.type === "json" && v !== undefined) out[input.id] = v;
  }
  return out;
}

/** Outputs reset to their defaults before a turn, so a value the AI does not set is not last turn's. */
export function outputDefaults(manifest: GameManifest): Record<string, unknown> {
  const out: Record<string, unknown> = { action: ACTION_NONE };
  if (manifest.choices > 0) out.choices = [];
  for (const o of manifest.outputs) out[o.id] = o.default ?? (o.type === "number" ? 0 : o.type === "boolean" ? false : "");
  return out;
}

function clampOutput(o: ManifestOutput, v: unknown): number | string | boolean {
  const fallback = o.default ?? (o.type === "number" ? 0 : o.type === "boolean" ? false : "");
  if (o.type === "number") {
    const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
    if (!Number.isFinite(n)) return fallback;
    return Math.min(o.max ?? Infinity, Math.max(o.min ?? -Infinity, n));
  }
  if (o.type === "boolean") return typeof v === "boolean" ? v : v === "true" ? true : v === "false" ? false : fallback;
  return typeof v === "string" ? v.slice(0, 2000) : v === undefined || v === null ? fallback : String(v).slice(0, 2000);
}

function readChoices(v: unknown, count: number): string[] {
  let list: unknown = v;
  if (typeof list === "string") { try { list = JSON.parse(list); } catch { list = [list]; } }
  if (!Array.isArray(list)) return [];
  return list.filter((x): x is string => typeof x === "string").map((s) => s.trim()).filter(Boolean).slice(0, count)
    .map((s) => s.slice(0, 120));
}

function checkParams(action: ManifestAction, raw: unknown): { params: ProposedAction["params"] } | { reason: string } {
  const given = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const params: ProposedAction["params"] = {};
  for (const [name, spec] of Object.entries(action.params)) {
    let v = given[name];
    if (v === undefined || v === null || v === "") {
      if (spec.optional) continue;
      return { reason: `missing ${name}` };
    }
    if (spec.type === "number") {
      const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
      if (!Number.isFinite(n)) return { reason: `${name} is not a number` };
      if ((spec.min !== undefined && n < spec.min) || (spec.max !== undefined && n > spec.max)) return { reason: `${name} out of range` };
      v = n;
    } else if (spec.type === "boolean") {
      if (typeof v !== "boolean") return { reason: `${name} is not true/false` };
    } else {
      v = String(v).slice(0, 200);
      if (spec.enum && !spec.enum.includes(v as string)) return { reason: `${name} is not one of the allowed values` };
    }
    params[name] = v as number | string | boolean;
  }
  return { params };
}

/** The AI's `action` this turn, checked against what was offered. */
/** The params the AI wrote, kept on a refused action so the game knows what was promised. */
function rawParams(raw: unknown): ProposedAction["params"] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: ProposedAction["params"] = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, 8)) {
    if (k === "id" || k === "type" || k === "params") continue;
    if (typeof v === "string") out[k.slice(0, 40)] = v.slice(0, 200);
    else if (typeof v === "number" && Number.isFinite(v)) out[k.slice(0, 40)] = v;
    else if (typeof v === "boolean") out[k.slice(0, 40)] = v;
  }
  return out;
}

export function readAction(
  manifest: GameManifest, offered: ManifestAction[], raw: unknown, unavailable: UnavailableAction[] = [], lang: ReasonLanguage = "en",
): ProposedAction | null {
  let value: unknown = raw;
  if (typeof value === "string") { try { value = JSON.parse(value); } catch { value = { id: value }; } }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id.trim() : typeof record.type === "string" ? record.type.trim() : "";
  if (!id || id === "none") return null;
  const asked = rawParams(record.params ?? record);
  if (!manifest.actions.some((a) => a.id === id)) return { id: id.slice(0, 40), params: asked, status: "rejected", code: "unknown_action", reason: REASONS.unknownAction[lang] };
  // Checked against the action as the game narrowed it this turn.
  const action = offered.find((a) => a.id === id);
  if (!action) {
    const why = unavailable.find((u) => u.id === id);
    return { id, params: asked, status: "rejected", code: why?.code ?? "not_allowed", reason: why?.reason ?? REASONS.notAllowed[lang] };
  }
  const checked = checkParams(action, record.params ?? record);
  if ("reason" in checked) return { id, params: asked, status: "rejected", code: "invalid_params", reason: REASONS.invalidParams(checked.reason)[lang] };
  return { id, params: checked.params, status: "accepted" };
}

export interface TurnOutputs {
  outputs: Record<string, number | string | boolean>;
  choices: string[];
  action: ProposedAction | null;
}

export function readTurnOutputs(
  manifest: GameManifest, offered: ManifestAction[], variables: Record<string, unknown>, unavailable: UnavailableAction[] = [], lang: ReasonLanguage = "en",
): TurnOutputs {
  const outputs: TurnOutputs["outputs"] = {};
  for (const o of manifest.outputs) outputs[o.id] = clampOutput(o, variables[o.id]);
  return {
    outputs,
    choices: manifest.choices > 0 ? readChoices(variables.choices, manifest.choices) : [],
    action: readAction(manifest, offered, variables.action, unavailable, lang),
  };
}
