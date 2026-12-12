/**
 * Parts an author keeps to themselves on a card others may remix: entries
 * (and whole folders of them), what variables tell the AI, behaviours, and the
 * interface code.
 *
 * Two places say a part is kept:
 *  - on the author's own card, `worlds.retained` (set in the publish dialog)
 *    lists entry, folder, variable and behaviour ids, and `ui` for the
 *    interface;
 *  - on a copy of that card, each kept part carries a `sealed` mark naming the
 *    author (written by `sealCopy` when the copy is made).
 *
 * The stored schema always holds the real thing, so prompts are built and
 * behaviours run as usual. Whatever leaves the server for anyone but the
 * author goes through `redactWorldFor`, and whatever a copy's owner saves goes
 * through `restoreSealed`, which puts the real thing back and refuses edits to
 * it.
 *
 * How far each part is kept, honestly:
 *  - entries and variables' AI text never reach anyone's browser;
 *  - behaviours are hidden from the editor of a copy, but a player's browser
 *    gets them, since guest play and timed behaviours run them there;
 *  - interface code reaches browsers as compiled code only, never as the
 *    source. Someone who digs through the network tab can still read the
 *    compiled code; it stops opening the card in an editor and reading it.
 *
 * A card whose author does not allow derivative works keeps its interface the
 * same way, without asking: once a minified compiled copy of its current
 * source exists (card-code/source.ts compiles one in the background), players
 * get that copy instead of the source. Until then, or when the source will not
 * compile, it goes out as before, so a card nobody chose to keep never loses
 * its interface.
 */
import { compileRuleToReaction, type Rule } from "@yumina/engine";
import { compiledOnly, type RootLike } from "./card-code/compiled-only.js";

export interface RetainedSet {
  entryIds: string[];
  folderIds: string[];
  /** Variables whose AI text (description, rules, hints) is kept. */
  variableIds?: string[];
  /** Behaviours (reactions, and legacy rules) kept. */
  behaviorIds?: string[];
  /** The interface code is kept. */
  ui?: boolean;
}

interface SealedMark { by: string; from?: string }
type Part = Record<string, unknown> & { id: string; sealed?: SealedMark };
type Entry = Part;
type Folder = Part;
type Schema = Record<string, unknown>;
type Root = RootLike & Record<string, unknown> & { sealed?: SealedMark };

/** What a kept entry or folder is called where its name may not be shown. The
 *  app prints its own wording whenever `sealed` is present. */
export const SEALED_NAME = "🔒";

const MAX_RETAINED = 2000;

/** An interface this small is the stock chat or close to it: nothing worth
 *  keeping, and the app reads small roots to tell the stock chat apart. */
export const MIN_KEPT_UI_CHARS = 1000;

/** What a variable tells the AI. Its name, type and values stay: the
 *  interface shows them and the player sees them change. */
const VARIABLE_AI_TEXT = ["description", "behaviorRules", "updateHints"] as const;

export function parseRetained(value: unknown): RetainedSet | null {
  if (!value || typeof value !== "object") return null;
  const ids = (list: unknown) =>
    Array.isArray(list) ? [...new Set(list.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 200))].slice(0, MAX_RETAINED) : [];
  const raw = value as RetainedSet;
  const set: RetainedSet = { entryIds: ids(raw.entryIds), folderIds: ids(raw.folderIds) };
  const variableIds = ids(raw.variableIds);
  const behaviorIds = ids(raw.behaviorIds);
  if (variableIds.length > 0) set.variableIds = variableIds;
  if (behaviorIds.length > 0) set.behaviorIds = behaviorIds;
  if (raw.ui === true) set.ui = true;
  const any = set.entryIds.length + set.folderIds.length + variableIds.length + behaviorIds.length > 0 || set.ui === true;
  return any ? set : null;
}

const listOf = (schema: unknown, key: string): Part[] => {
  const list = (schema as Schema | null)?.[key];
  return Array.isArray(list) ? (list as Part[]) : [];
};
const entriesOf = (schema: unknown): Entry[] => listOf(schema, "entries");
const foldersOf = (schema: unknown): Folder[] => listOf(schema, "entryFolders");
const variablesOf = (schema: unknown): Part[] => listOf(schema, "variables");
const reactionsOf = (schema: unknown): Part[] => listOf(schema, "reactions");
const rulesOf = (schema: unknown): Part[] => listOf(schema, "rules");
const rootOf = (schema: unknown): Root | null => {
  const rc = (schema as Schema | null)?.rootComponent;
  return rc && typeof rc === "object" && !Array.isArray(rc) ? (rc as Root) : null;
};

/** An opening is shown to every player as the first message, so it cannot be kept. */
const keepable = (entry: Entry) => entry.role !== "greeting";

const foreign = (mark: SealedMark | undefined, viewerId: string | null | undefined): mark is SealedMark =>
  !!mark && typeof mark.by === "string" && mark.by !== viewerId;

interface Kept {
  entries: Set<string>;
  folders: Set<string>;
  variables: Set<string>;
  behaviors: Set<string>;
  ui: boolean;
}
const nothingKept = (): Kept => ({ entries: new Set(), folders: new Set(), variables: new Set(), behaviors: new Set(), ui: false });

/** The author's own card: which parts `retained` covers right now. */
function retainedOnSource(schema: unknown, retained: RetainedSet | null): Kept {
  const kept = nothingKept();
  if (!retained) return kept;
  const folderIds = new Set(retained.folderIds);
  const entryIds = new Set(retained.entryIds);
  for (const folder of foldersOf(schema)) if (folderIds.has(folder.id)) kept.folders.add(folder.id);
  for (const entry of entriesOf(schema)) {
    if (!keepable(entry)) continue;
    if (entryIds.has(entry.id) || (typeof entry.folderId === "string" && kept.folders.has(entry.folderId))) kept.entries.add(entry.id);
  }
  const variableIds = new Set(retained.variableIds ?? []);
  for (const variable of variablesOf(schema)) if (variableIds.has(variable.id)) kept.variables.add(variable.id);
  const behaviorIds = new Set(retained.behaviorIds ?? []);
  for (const behavior of [...reactionsOf(schema), ...rulesOf(schema)]) if (behaviorIds.has(behavior.id)) kept.behaviors.add(behavior.id);
  kept.ui = retained.ui === true && rootOf(schema) !== null;
  return kept;
}

function blank(entry: Entry, mark: SealedMark, view: "play" | "edit"): Entry {
  const out: Entry = {
    ...entry,
    // A character's name is spoken in the story and the chat needs it to find
    // the speaker's portrait, so a player keeps it; an editor never does.
    name: view === "play" && entry.role === "character" && typeof entry.name === "string" ? entry.name : SEALED_NAME,
    content: "",
    keywords: [],
    conditions: [],
    sealed: mark,
  };
  if ("secondaryKeywords" in out) out.secondaryKeywords = [];
  delete out.tags;
  delete out.initialVariables;
  return out;
}

/** A variable without what it tells the AI. Everyone gets this, players too. */
function blankVariable(variable: Part, mark: SealedMark): Part {
  const out: Part = { ...variable, sealed: mark };
  for (const key of VARIABLE_AI_TEXT) if (key in out) out[key] = "";
  return out;
}

/** A behaviour as a copy's editor sees it: there, switched on or off, nothing
 *  else. A player's browser gets the whole behaviour (it runs it). */
function blankBehavior(behavior: Part, mark: SealedMark, kind: "reaction" | "rule"): Part {
  const out: Part = { ...behavior, name: SEALED_NAME, conditions: [], sealed: mark };
  delete out.description;
  delete out.code;
  delete out.elseMessage;
  if (kind === "reaction") {
    const when = behavior.when as { eventType?: unknown } | undefined;
    out.when = { eventType: typeof when?.eventType === "string" ? when.eventType : "turn:end" };
    out.then = [];
    if ("stopConditions" in out) out.stopConditions = [];
  } else {
    const trigger = behavior.trigger as { type?: unknown } | undefined;
    out.trigger = { type: typeof trigger?.type === "string" ? trigger.type : "every-turn" };
    out.actions = [];
  }
  return out;
}

/** A card that does not allow derivative works keeps its interface only when
 *  doing so costs nothing: a minified compiled copy of the current source is
 *  already there to stand in for it. */
export function minifiedStandInReady(worldId: string, rc: RootLike | null | undefined): boolean {
  const stamp = rc?.compiled as { sourceOmitted?: unknown; minified?: unknown } | undefined;
  if (!rc || stamp?.minified !== true) return false;
  const files = rc.files as Record<string, unknown> | undefined;
  if (stamp.sourceOmitted === true && (!files || Object.keys(files).length === 0)) return true;
  const result = compiledOnly(worldId, rc);
  return result.kind === "ok" && result.size >= MIN_KEPT_UI_CHARS;
}

/** The interface with its compiled code only, minified. Without a minified
 *  compiled copy of the current source (the reads compile one first: card-code/source.ts
 *  compileKeptUiFor, so this means the compile failed) it goes out with
 *  neither: the card falls back to the default screen rather than hand out
 *  what its author kept. null: too small to be kept. */
function blankRoot(worldId: string, rc: Root, mark: SealedMark): Root | null {
  const stamp = rc.compiled as { sourceOmitted?: unknown; minified?: unknown } | undefined;
  const files = rc.files as Record<string, unknown> | undefined;
  if (stamp?.sourceOmitted === true && (!files || Object.keys(files).length === 0)) {
    // Its source was already left out (card-code/source.ts): only a minified
    // copy may go on standing in for it.
    const out: Root = { ...rc, files: {}, sealed: mark };
    if (stamp.minified !== true) delete out.compiled;
    delete out.generatedFrom;
    return out;
  }
  const result = compiledOnly(worldId, rc);
  if (result.size < MIN_KEPT_UI_CHARS) return null;
  let out: Root;
  if (result.kind === "ok" && (rc.compiled as { minified?: unknown } | undefined)?.minified === true) {
    out = { ...(result.root as Root), sealed: mark };
  } else {
    out = { ...rc, files: {}, sealed: mark };
    delete out.compiled;
  }
  // Its document is not sent either, so nothing may regenerate files from it.
  delete out.generatedFrom;
  return out;
}

export interface SealedWorldRow {
  id: string;
  creatorId: string | null;
  schema: unknown;
  retained?: unknown;
  /** false: the author does not allow derivative works (worlds.allow_edit). */
  allowEdit?: boolean | null;
  /** The viewer works on this card with its creator (an editor collaborator):
   *  the creator's own choice does not hide anything from them. Marks on a
   *  copy still do. */
  team?: boolean;
}

/**
 * The schema to send `viewerId`. Returns the same object when nothing in it is
 * kept from this viewer.
 */
export function redactSchemaFor<S>(row: SealedWorldRow, schema: S, viewerId: string | null | undefined, view: "play" | "edit"): S {
  if (!schema || typeof schema !== "object") return schema;
  const isAuthor = (!!viewerId && viewerId === row.creatorId) || row.team === true;
  const own = isAuthor ? nothingKept() : retainedOnSource(schema, parseRetained(row.retained));
  if (!isAuthor && !own.ui && row.allowEdit === false) own.ui = minifiedStandInReady(row.id, rootOf(schema));
  const ownMark: SealedMark = { by: row.creatorId ?? "", from: row.id };
  const markFor = (part: { sealed?: SealedMark }, ownKept: boolean): SealedMark | null =>
    foreign(part.sealed, viewerId) ? part.sealed : ownKept ? ownMark : null;

  const out: Schema = { ...(schema as Schema) };
  let touched = false;

  const entries = entriesOf(schema);
  if (entries.length > 0) {
    let changed = false;
    const nextEntries = entries.map((entry) => {
      const mark = markFor(entry, own.entries.has(entry.id));
      if (!mark) return entry;
      changed = true;
      return blank(entry, mark, view);
    });
    const nextFolders = foldersOf(schema).map((folder) => {
      const mark = markFor(folder, own.folders.has(folder.id));
      if (!mark) return folder;
      changed = true;
      return { ...folder, name: SEALED_NAME, sealed: mark };
    });
    if (changed) {
      touched = true;
      out.entries = nextEntries;
      out.entryFolders = nextFolders;
    }
  }

  const variables = variablesOf(schema);
  if (variables.length > 0) {
    let changed = false;
    const next = variables.map((variable) => {
      const mark = markFor(variable, own.variables.has(variable.id));
      if (!mark) return variable;
      changed = true;
      return blankVariable(variable, mark);
    });
    if (changed) { touched = true; out.variables = next; }
  }

  if (view === "edit") {
    for (const [key, kind] of [["reactions", "reaction"], ["rules", "rule"]] as const) {
      const list = listOf(schema, key);
      if (list.length === 0) continue;
      let changed = false;
      const next = list.map((behavior) => {
        const mark = markFor(behavior, own.behaviors.has(behavior.id));
        if (!mark) return behavior;
        changed = true;
        return blankBehavior(behavior, mark, kind);
      });
      if (changed) { touched = true; out[key] = next; }
    }
  }

  const rc = rootOf(schema);
  if (rc) {
    const mark = markFor(rc, own.ui);
    const kept = mark ? blankRoot(row.id, rc, mark) : null;
    if (kept) {
      touched = true;
      out.rootComponent = kept;
      // The visual editor's document is the same interface in another form.
      delete out.uiDoc;
    }
  }

  return touched ? (out as S) : schema;
}

/** Shorthand for a row whose own `schema` is what is being sent. */
export function redactWorldFor<R extends SealedWorldRow>(row: R, viewerId: string | null | undefined, view: "play" | "edit"): R {
  const schema = redactSchemaFor(row, row.schema, viewerId, view);
  return schema === row.schema ? row : { ...row, schema };
}

/**
 * The schema a copy of `source` starts with: what the author kept gets a mark
 * naming them, and marks already on the source (a copy of a copy) stay.
 */
export function sealCopy(schema: Schema, source: { id: string; creatorId: string | null; retained?: unknown }): Schema {
  const kept = retainedOnSource(schema, parseRetained(source.retained));
  const any = kept.entries.size + kept.folders.size + kept.variables.size + kept.behaviors.size > 0 || kept.ui;
  if (!any) return schema;
  const mark: SealedMark = { by: source.creatorId ?? "", from: source.id };
  const stamp = (list: Part[], ids: Set<string>) => list.map((part) => (ids.has(part.id) && !part.sealed ? { ...part, sealed: mark } : part));
  const out: Schema = {
    ...schema,
    entries: stamp(entriesOf(schema), kept.entries),
    entryFolders: stamp(foldersOf(schema), kept.folders),
  };
  if (kept.variables.size > 0) out.variables = stamp(variablesOf(schema), kept.variables);
  if (kept.behaviors.size > 0) {
    if (Array.isArray(schema.reactions)) out.reactions = stamp(reactionsOf(schema), kept.behaviors);
    if (Array.isArray(schema.rules)) out.rules = stamp(rulesOf(schema), kept.behaviors);
  }
  const rc = rootOf(schema);
  if (kept.ui && rc && !rc.sealed) out.rootComponent = { ...rc, sealed: mark };
  return out;
}

/** Does this schema hold anything its owner may not read? */
export function holdsSealedFrom(schema: unknown, ownerId: string | null | undefined): boolean {
  const lists = [entriesOf(schema), variablesOf(schema), reactionsOf(schema), rulesOf(schema)];
  if (lists.some((list) => list.some((part) => foreign(part.sealed, ownerId)))) return true;
  return foreign(rootOf(schema)?.sealed, ownerId);
}

/** Where an entry sits is the copy owner's to change; what it says is not. */
const MOVABLE = ["enabled", "position", "folderId", "section", "alwaysSend", "depth", "worldbookId"] as const;
/** A kept behaviour can be switched off, reordered or deleted, nothing more. */
const BEHAVIOR_MOVABLE = ["enabled", "priority", "worldbookId"] as const;

/** Put back a kept part's real fields, taking only `movable` from what came in. */
function keepFields(kept: Part, incoming: Part, movable: readonly string[]): Part {
  const out: Part = { ...kept };
  for (const key of movable) {
    if (key in incoming) out[key] = incoming[key];
    else delete out[key];
  }
  return out;
}

/**
 * A copy's owner saved `incoming` (built from the redacted schema they were
 * sent) over `stored`. Kept parts come back with their real text and
 * settings, moved or switched off if the owner did that, or stay deleted if
 * the owner deleted them.
 */
export function restoreSealed<S>(stored: unknown, incoming: S, ownerId: string): S {
  const keptOf = (list: Part[]) => new Map(list.filter((p) => foreign(p.sealed, ownerId)).map((p) => [p.id, p]));
  const keptEntries = keptOf(entriesOf(stored));
  const keptFolders = keptOf(foldersOf(stored));
  const keptVariables = keptOf(variablesOf(stored));
  const keptReactions = keptOf(reactionsOf(stored));
  const keptRules = keptOf(rulesOf(stored));
  const storedRoot = rootOf(stored);
  const rootKept = foreign(storedRoot?.sealed, ownerId);

  const incomingEntries = entriesOf(incoming);
  const incomingFolders = foldersOf(incoming);
  const marked = [incomingEntries, incomingFolders, variablesOf(incoming), reactionsOf(incoming), rulesOf(incoming)]
    .some((list) => list.some((p) => p.sealed)) || !!rootOf(incoming)?.sealed;
  const nothingKeptHere = keptEntries.size + keptFolders.size + keptVariables.size + keptReactions.size + keptRules.size === 0 && !rootKept;
  if (nothingKeptHere && !marked) return incoming;

  const out = { ...(incoming as object) } as Schema;

  // A blanked entry that storage no longer holds (deleted, then sent back by
  // an undo or a stale tab) has no text to restore, so it stays deleted. One
  // that arrives with text came from the server's own history and keeps its mark.
  const ghost = (entry: Entry) => foreign(entry.sealed, ownerId) && !keptEntries.has(entry.id) && !entry.content;
  out.entries = incomingEntries.filter((entry) => !ghost(entry)).map((entry) => {
    const kept = keptEntries.get(entry.id);
    return kept ? keepFields(kept, entry, MOVABLE) : entry;
  });
  if (Array.isArray((incoming as Schema).entryFolders)) {
    out.entryFolders = incomingFolders.map((folder) => {
      const kept = keptFolders.get(folder.id);
      return kept ? { ...folder, name: kept.name, sealed: kept.sealed } : folder;
    });
  }

  // A kept variable keeps its AI text; everything the player sees is the owner's.
  if (Array.isArray((incoming as Schema).variables)) {
    out.variables = variablesOf(incoming).map((variable) => {
      const kept = keptVariables.get(variable.id);
      if (!kept) return variable;
      const next: Part = { ...variable, sealed: kept.sealed };
      for (const key of VARIABLE_AI_TEXT) {
        if (key in kept) next[key] = kept[key];
        else delete next[key];
      }
      return next;
    });
  }

  // A kept behaviour comes back whole; a blank one storage no longer holds stays deleted.
  // The editor turns legacy rules into behaviours on the first behaviour edit
  // (app editor/lib/editable-behaviors.ts), so a kept rule may come back as a
  // behaviour with the rule's id: it is put back as that behaviour, whole.
  const ruleAsReaction = new Map([...keptRules].map(([id, rule]) => [id, compileRuleToReaction(rule as unknown as Rule) as unknown as Part]));
  for (const [key, keptMap] of [["reactions", new Map([...keptReactions, ...ruleAsReaction])], ["rules", keptRules]] as const) {
    if (!Array.isArray((incoming as Schema)[key])) continue;
    out[key] = listOf(incoming, key)
      .filter((behavior) => !(foreign(behavior.sealed, ownerId) && !keptMap.has(behavior.id) && behavior.name === SEALED_NAME))
      .map((behavior) => {
        const kept = keptMap.get(behavior.id);
        return kept ? keepFields(kept, behavior, BEHAVIOR_MOVABLE) : behavior;
      });
  }

  // The interface: sent back as the compiled stand-in (or with its mark on),
  // the real one is put back with its visual document. Removed, it stays
  // removed. Replaced with the owner's own source, it is theirs.
  const inRoot = rootOf(incoming);
  if (rootKept && storedRoot && inRoot) {
    const inFiles = inRoot.files && typeof inRoot.files === "object" ? Object.keys(inRoot.files as object) : [];
    if (inRoot.sealed || inFiles.length === 0) {
      out.rootComponent = storedRoot;
      if ((stored as Schema).uiDoc !== undefined) out.uiDoc = (stored as Schema).uiDoc;
      else delete out.uiDoc;
    }
  }

  return out as S;
}
