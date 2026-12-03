/**
 * Character.AI characters, as the community tools save them, read into the
 * SillyTavern card shape the card converter already understands.
 *
 * Character.AI has no export of its own. What people bring are:
 *  - CAI Tools (browser extension) "Character (hybrid)" JSON: the old
 *    Pygmalion keys (char_name, char_persona, char_greeting, example_dialogue)
 *    and SillyTavern V1 keys side by side, with `metadata.tool.name` "CAI Tools".
 *    Its "Card" PNG carries the same V1 keys in a `chara` chunk. Both put the
 *    character's tagline (`title`) in `personality`.
 *  - The raw character record from Character.AI's own API, which dumpers save
 *    as is: { character: {...} } (CAI Tools' source), { info: { character } }
 *    (characterai-dumper), or the record itself. Its keys are name, title,
 *    description, greeting, definition, avatar_file_name, external_id.
 *  - The Pygmalion / Oobabooga character JSON (char_name, char_persona,
 *    char_greeting, world_scenario, example_dialogue) older exporters wrote.
 *
 * Only the character comes across. Chats are not imported.
 */

export interface CaiCardShape {
  spec: "chara_card_v2";
  spec_version: "2.0";
  data: {
    name: string;
    description: string;
    personality: string;
    scenario: string;
    first_mes: string;
    mes_example: string;
  };
}

export interface CaiConversion {
  card: CaiCardShape;
  /** The character's one-line tagline on Character.AI, for the card's short description. */
  tagline: string;
  /** Where Character.AI serves the avatar, when the file names one. */
  avatarUrl: string | null;
}

const CAI_AVATAR_BASE = "https://characterai.io/i/400/static/avatars/";

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** The Character.AI record inside a dumper's wrapper, or the object itself. */
function caiRecord(obj: Obj): Obj {
  if (isObj(obj.character)) return obj.character;
  if (isObj(obj.info) && isObj(obj.info.character)) return obj.info.character;
  return obj;
}

function madeByCaiTools(obj: Obj): boolean {
  const tool = isObj(obj.metadata) && isObj(obj.metadata.tool) ? obj.metadata.tool : null;
  return !!tool && /cai[\s-]*tools/i.test(str(tool.name));
}

/** A record shaped like Character.AI's own character API response. */
function isApiRecord(rec: Obj): boolean {
  if (typeof rec.name !== "string") return false;
  // SillyTavern cards never carry these; a card with first_mes is a card.
  if (typeof rec.first_mes === "string" || typeof rec.spec === "string") return false;
  const caiKeys = ["external_id", "avatar_file_name", "definition", "greeting", "title"];
  const hits = caiKeys.filter((k) => k in rec).length;
  return typeof rec.external_id === "string" || (typeof rec.greeting === "string" && hits >= 2);
}

function isPygmalion(obj: Obj): boolean {
  return typeof obj.char_name === "string"
    && (typeof obj.char_persona === "string" || typeof obj.char_greeting === "string" || typeof obj.example_dialogue === "string");
}

export function isCaiCharacter(json: unknown): boolean {
  if (!isObj(json)) return false;
  if (madeByCaiTools(json)) return true;
  const wrapped = isObj(json.character) || (isObj(json.info) && isObj(json.info.character));
  if (wrapped) return isApiRecord(caiRecord(json));
  return isApiRecord(json) || isPygmalion(json);
}

// A line that starts a turn in a Character.AI definition: {{char}}:, {{user}}:,
// {{random_user_1}}:, or END_OF_DIALOG between examples.
const TURN_LINE = /^\s*(\{\{(char|user|random_user_\d+)\}\}\s*:|END_OF_DIALOG\b)/im;

/**
 * Character.AI's definition mixes free description with example chats.
 * Text before the first example turn describes the character; from the first
 * turn on it is example dialogue, written the way SillyTavern reads it.
 */
export function splitCaiDefinition(definition: string): { prose: string; examples: string } {
  const text = definition.replace(/\r\n?/g, "\n");
  const match = TURN_LINE.exec(text);
  const prose = (match ? text.slice(0, match.index) : text).trim();
  const examplesRaw = match ? text.slice(match.index) : "";
  const examples = examplesRaw
    .replace(/\{\{random_user_\d+\}\}/g, "{{user}}")
    .replace(/^\s*END_OF_DIALOG\s*$/gm, "<START>")
    .replace(/(?:\n?<START>\s*)+$/, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { prose, examples: examples ? (examples.startsWith("<START>") ? examples : `<START>\n${examples}`) : "" };
}

/** Hosts Character.AI serves avatars from. A file can name anything; nothing else is fetched. */
const CAI_AVATAR_HOSTS = new Set(["characterai.io", "www.characterai.io"]);

/**
 * The avatar's address on Character.AI's image host, or null. An imported file
 * must not be able to send the player's browser to an address of its choosing,
 * so a full URL counts only on Character.AI's host, and a bare file name must
 * stay under the avatars path once resolved.
 */
export function avatarUrlFor(file: string): string | null {
  const name = file.trim();
  if (!name) return null;
  try {
    if (/^[a-z][a-z0-9+.-]*:/i.test(name)) {
      const url = new URL(name);
      return url.protocol === "https:" && CAI_AVATAR_HOSTS.has(url.hostname.toLowerCase()) && !url.username && !url.password && !url.port
        ? url.href
        : null;
    }
    if (name.startsWith("//")) return null;
    const base = new URL(CAI_AVATAR_BASE);
    const url = new URL(name.replace(/^\/+/, ""), base);
    return url.origin === base.origin && url.pathname.startsWith(base.pathname) ? url.href : null;
  } catch {
    return null;
  }
}

const fix = (s: string) => s.replace(/\{\{random_user_\d+\}\}/g, "{{user}}").trim();

export function convertCaiCharacter(json: unknown): CaiConversion {
  const obj = isObj(json) ? json : {};
  const fromTools = madeByCaiTools(obj);
  const rec = caiRecord(obj);

  const name = str(rec.name) || str(obj.char_name);
  // CAI Tools moved the tagline into personality; the API keeps it in title.
  const tagline = (str(rec.title) || (fromTools ? str(obj.personality) : "")).trim();
  const persona = str(rec.description) || str(obj.char_persona);
  const greeting = str(rec.greeting) || str(obj.char_greeting) || str(obj.first_mes);
  const scenario = str(obj.world_scenario) || str(obj.scenario);
  const definition = str(rec.definition) || str(obj.example_dialogue) || str(obj.mes_example);
  // Pygmalion files that are not from CAI Tools use personality for real traits.
  const personality = !fromTools && !("title" in rec) ? str(obj.personality) : "";

  const { prose, examples } = splitCaiDefinition(definition);
  const description = [fix(persona), fix(prose)].filter(Boolean).join("\n\n");

  return {
    card: {
      spec: "chara_card_v2",
      spec_version: "2.0",
      data: {
        name: name.trim(),
        description,
        personality: fix(personality),
        scenario: fix(scenario),
        first_mes: fix(greeting),
        mes_example: examples,
      },
    },
    tagline,
    avatarUrl: avatarUrlFor(str(rec.avatar_file_name)),
  };
}
