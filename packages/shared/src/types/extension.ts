// First-party extensions: the catalog of WHICH extensions exist (and what they
// do) lives here in code, because extensions are real first-party features with
// server behavior. The DB only tracks per-user install state, reviews, and
// denormalized stats — all keyed by the stable string `key` below. This keeps a
// clean path to third-party extensions later (swap the static registry for a
// loader that unions static + DB rows; every FK already keys on the string).

export type ExtensionCategory = "memory" | "narrative" | "tools" | "social";

// ─── Extension API contract ─────────────────────────────────────────
// The host's extension contract version. Bump when the registry/hook/slot
// contract changes incompatibly; extensions declare the version they target
// and the host refuses incompatible entries instead of mis-running them.

export const CURRENT_EXTENSION_API_VERSION = 1;
export const MIN_SUPPORTED_EXTENSION_API_VERSION = 1;

export function isExtensionApiCompatible(def: Pick<ExtensionDefinition, "apiVersion">): boolean {
  return (
    def.apiVersion >= MIN_SUPPORTED_EXTENSION_API_VERSION && def.apiVersion <= CURRENT_EXTENSION_API_VERSION
  );
}

/**
 * UI slots an extension can fill inside the sandbox chat UI. All slots compose
 * by `priority` (lower renders first) — except `chat.renderer`, which is
 * EXCLUSIVE and resolves by explicit policy (world rootComponent > default);
 * extensions cannot claim it today.
 */
export type ContributionPoint =
  | "chat.composer.toolbar"
  | "chat.message.actions"
  | "chat.settings.panel"
  | "chat.renderer";

export interface ContributionDecl {
  point: ContributionPoint;
  /** Composition order within the slot; lower first, ties break by extension key. */
  priority?: number;
}

/**
 * Server lifecycle seams in the message pipeline. Hooks RETURN DATA and never
 * mutate the pipeline; the trusted dispatcher composes results by priority.
 * `invalidate` is a data-lifecycle seam and runs even when uninstalled.
 */
export type ServerHookSeam =
  | "resolveCapabilities"
  | "transformWorldDefinition"
  | "contributePromptBlocks"
  | "filterHistory"
  | "onPromptOverflow"
  | "onTurnComplete"
  | "validateTurnOutput"
  | "invalidate";

export interface ServerHookDecl {
  /** One of the extension's capabilityHookIds. */
  capability: string;
  seam: ServerHookSeam;
  /** Composition order at the seam; lower first, default 0. */
  priority?: number;
}

export interface ExtensionDefinition {
  /** Stable, immutable key — the FK used everywhere (DB, gates, reviews). */
  key: string;
  name: string;
  /** Card subtitle / one-liner. */
  shortDescription: string;
  /** Detail-page body (markdown). */
  longDescription: string;
  /** lucide icon name or asset key rendered on the card/detail hero. */
  icon: string;
  category: ExtensionCategory;
  tags: string[];
  /** Display-only semver. */
  version: string;
  /** "Yumina" for first-party. */
  author: string;
  /** CDN keys / URLs for the detail gallery. */
  screenshots: string[];
  /**
   * "What it does" cards shown in the detail popup's Overview tab, alongside the
   * markdown description (mirrors the worlds "Author's Note" panels).
   */
  explanations: { title: string; body: string }[];
  /**
   * Capabilities this extension gates. Pipeline code asks "is the extension that
   * owns capability X installed?" via the registry rather than hardcoding the
   * key at every call site — so a future extension just registers its own hook.
   */
  capabilityHookIds: string[];
  /** true in v1 (everything is first-party); future third-party rows = false. */
  firstParty: boolean;
  /** Extension API contract version this entry targets (see CURRENT_EXTENSION_API_VERSION). */
  apiVersion: number;
  /** UI slots this extension fills; the actual components register at runtime. */
  contributions?: ContributionDecl[];
  /** Server pipeline seams this extension taps, keyed by capability. */
  serverHooks?: ServerHookDecl[];
  /**
   * Capabilities requested, declared up front (Chrome-style). Documentation-only
   * today — nothing enforces them; kept so manifests stay forward-compatible.
   */
  permissions?: string[];
  /**
   * Key into the sandbox's static client-module import map. Present iff the
   * extension ships sandbox UI; the module is lazy-import()ed only when the
   * extension is installed (uninstalled = chunk never fetched).
   */
  clientEntry?: string;
  /** Hidden entries are installable but never listed in the Discover hub. */
  hidden?: boolean;
}

/** The session-memory + story-summary subsystem, the first/test extension. */
export const SESSION_MEMORY_EXTENSION_KEY = "session-memory-summary";
export const LIVE_CANON_EXTENSION_KEY = "live-canon";

export const EXTENSION_REGISTRY: readonly ExtensionDefinition[] = [
  {
    key: LIVE_CANON_EXTENSION_KEY,
    name: "Lore Shift (Beta)",
    shortDescription:
      "Update author-approved story state and lore while you play. Changes stay in this session and never edit the original card.",
    longDescription:
      "Lore Shift gives a running story a small, author-controlled editing layer. Use Story State for facts such as age, location, counters, or flags so the card's existing rules can react. Use Session Lore for prose facts and author-approved lore corrections.\n\nEvery change belongs only to the current play session. The author's original card and other players' stories are never changed. Authors decide whether Lore Shift can run on each card, which variables and lore entries may be edited, and whether players may add new session lore.\n\nIf an author turns editing off, Lore Shift does not activate for that card. Opening it shows an explanation instead of exposing the editor or its data.",
    icon: "book-open-check",
    category: "narrative",
    tags: ["lore", "state", "session", "author-controlled"],
    version: "0.1.0",
    author: "Yumina",
    screenshots: [],
    explanations: [
      {
        title: "Story State",
        body: "Change author-approved typed facts such as age or location. Existing conditions and rules use the new value on the next turn.",
      },
      {
        title: "Session Lore",
        body: "Correct an approved lore entry or add a new fact for this playthrough without touching the original card.",
      },
      {
        title: "The author stays in control",
        body: "Each card has a hard author switch. A locked card shows a warning and exposes no Lore Shift editor or data.",
      },
    ],
    capabilityHookIds: ["session-lore"],
    firstParty: true,
    apiVersion: 1,
    clientEntry: "live-canon",
    // Built in now (the "+" menu on cards that allow it); old installs stay harmless.
    hidden: true,
    contributions: [{ point: "chat.composer.toolbar", priority: 20 }],
    serverHooks: [
      { capability: "session-lore", seam: "resolveCapabilities" },
      { capability: "session-lore", seam: "transformWorldDefinition", priority: 20 },
    ],
  },
  {
    key: "state-update-guard",
    name: "State Update Guard (Beta)",
    shortDescription: "Checks the AI's state-update format before saving a reply. Missing or broken commands get one correction attempt.",
    longDescription: "Keep existing cards and their variables. Every protected reply must return valid state commands or explicitly acknowledge no AI updates. The guard checks the complete batch before applying it and asks your selected correction model for one correction only when needed. If checking fails, the previous story state stays saved and the turn is not charged.\n\nSaved corrections with paid Yumina models cost mushies. The default model is Gemini 2.5 Flash Lite, matching Session Memory. Choose Use free model in the guard panel for free corrections. BYOK corrections do not deduct mushies, but your own API provider may charge. Format checks are free. Correct format does not guarantee correct story facts. Uninstall disables protection for future turns; saved state and diagnostics are retained. Install changes may take up to 60 seconds to reach every server.",
    icon: "shield-check", category: "tools", tags: ["state", "reliability", "beta"],
    version: "1.0.0", author: "Yumina", screenshots: [], firstParty: true, apiVersion: 1,
    explanations: [
      { title: "Existing cards", body: "Uses existing commands and variables. No card prompt or UI rewrite." },
      { title: "Explicit outcome", body: "Distinguishes checked commands, no AI updates, and a failed check. Automatic game rules still run." },
      { title: "One correction", body: "No extra call on valid replies. One bounded correction with your selected model for invalid output. Saved paid Yumina corrections cost mushies; free models and BYOK do not deduct mushies. BYOK provider charges may apply." },
    ],
    capabilityHookIds: ["state-update-guard"], clientEntry: "state-update-guard",
    contributions: [{ point: "chat.composer.toolbar", priority: 40 }],
    serverHooks: [{ capability: "state-update-guard", seam: "validateTurnOutput" }],
    // Player-facing opt-in beta, listed like Session Memory. Only developer
    // proof extensions (such as turn-counter) should stay hidden.
  },
  {
    key: SESSION_MEMORY_EXTENSION_KEY,
    name: "Session Memory & Story Summary (Beta)",
    shortDescription:
      "The AI keeps its own list of key facts, and you can read and edit every recap chapter. Beta.",
    // Kept deliberately short. The three cards below carry the detail; when
    // this repeated them the modal said the same thing twice in a row, then
    // a third time in the install toast.
    longDescription:
      "The recap and pinned notes are now there for everyone, no extension needed. This adds two things:\n\nThe AI keeps its own list of key facts (relationships, items, promises, goals), sent with every reply.\nYou can read and edit every chapter of the recap.\n\nWriting the notes costs a little, usually well under 1 mushie per update, and one tap switches it to the free model. Beta: it occasionally gets a detail wrong, and you can fix it.\n\nOpen it from Memory in the chat box's + menu.",
    icon: "brain",
    category: "memory",
    tags: ["memory", "context", "long-play", "summary"],
    version: "1.0.0",
    author: "Yumina",
    screenshots: [],
    explanations: [
      {
        title: "The AI keeps key facts",
        body: "Relationships, items, promises and goals, kept as a list and sent with every reply.",
      },
      {
        title: "You can read and change it",
        body: "Under Memory in the + menu: edit the notes, read and edit each recap chapter.",
      },
      {
        title: "Uninstalling keeps your notes",
        body: "Turning it off leaves everything written so far intact. Reinstall later and it picks the same notes back up.",
      },
    ],
    capabilityHookIds: ["session-memory", "story-summary", "summaryception"],
    firstParty: true,
    apiVersion: 1,
    clientEntry: "session-memory",
    serverHooks: [
      // One resolver decides which of the three systems are active this turn.
      { capability: "session-memory", seam: "resolveCapabilities" },
      // Prompt-block composition order (matches the injection order right
      // before raw history): story summary → summaryception → session memory.
      { capability: "story-summary", seam: "contributePromptBlocks", priority: 10 },
      { capability: "summaryception", seam: "contributePromptBlocks", priority: 20 },
      { capability: "session-memory", seam: "contributePromptBlocks", priority: 30 },
      { capability: "story-summary", seam: "filterHistory" },
      { capability: "summaryception", seam: "filterHistory" },
      { capability: "story-summary", seam: "onPromptOverflow" },
      { capability: "summaryception", seam: "onPromptOverflow" },
      { capability: "session-memory", seam: "onTurnComplete" },
      { capability: "story-summary", seam: "onTurnComplete" },
      { capability: "session-memory", seam: "invalidate" },
      { capability: "story-summary", seam: "invalidate" },
      { capability: "summaryception", seam: "invalidate" },
    ],
  },
  {
    // Hidden drop-in proof extension + living template for extension #2.
    // Proves the Phase 0 acceptance criterion: adding an extension touches only
    // a manifest entry + a sandbox client module + (if needed) a server hooks
    // file — zero edits to the chat UI or the message pipeline. Install in dev
    // via POST /api/extensions/turn-counter/install (never listed in the hub).
    key: "turn-counter",
    name: "Turn Counter (Dev)",
    shortDescription: "Dev-only drop-in proof: shows the session's message count in the composer toolbar.",
    longDescription:
      "A deliberately tiny first-party extension used to validate the extension rails. It contributes one toolbar badge and nothing else.",
    icon: "list-ordered",
    category: "tools",
    tags: ["dev"],
    version: "1.0.0",
    author: "Yumina",
    screenshots: [],
    explanations: [],
    capabilityHookIds: [],
    firstParty: true,
    apiVersion: 1,
    clientEntry: "turn-counter",
    contributions: [{ point: "chat.composer.toolbar", priority: 50 }],
    hidden: true,
  },
];

/** Hub-visible entries (hidden ones stay installable but are never listed). */
export function getVisibleExtensions(): readonly ExtensionDefinition[] {
  return EXTENSION_REGISTRY.filter((e) => !e.hidden);
}

export const EXTENSION_KEYS: readonly string[] = EXTENSION_REGISTRY.map((e) => e.key);

export function getExtensionDefinition(key: string): ExtensionDefinition | undefined {
  return EXTENSION_REGISTRY.find((e) => e.key === key);
}

export function isKnownExtensionKey(key: string): boolean {
  return EXTENSION_REGISTRY.some((e) => e.key === key);
}

/** Resolve which extension key owns a given capability hook id (first match). */
export function getExtensionKeyForCapability(capabilityId: string): string | undefined {
  return EXTENSION_REGISTRY.find((e) => e.capabilityHookIds.includes(capabilityId))?.key;
}

// ─── Payload types (server ⇄ app) ───────────────────────────────────

export type ExtensionInstallStatus = "installed" | "uninstalled" | "not-installed";

export interface ExtensionStats {
  downloadCount: number;
  reviewCount: number;
  averageRating: number;
}

export interface ExtensionInstallState {
  status: ExtensionInstallStatus;
  installedAt: string | null;
  uninstalledAt: string | null;
}

/** Hub/list card: definition subset + stats + (authed) viewer install state. */
export interface ExtensionSummary {
  key: string;
  name: string;
  shortDescription: string;
  icon: string;
  category: ExtensionCategory;
  tags: string[];
  author: string;
  version: string;
  stats: ExtensionStats;
  /** Present only for authenticated requests. */
  installState?: ExtensionInstallState;
}

/** Detail popup: full definition + stats + viewer install state. */
export interface ExtensionDetail extends ExtensionSummary {
  longDescription: string;
  screenshots: string[];
  explanations: { title: string; body: string }[];
  capabilityHookIds: string[];
  firstParty: boolean;
}

export interface ExtensionReviewPayload {
  /** 1-5. Optional: a comment can be posted without touching your rating. */
  rating?: number | null;
  content?: string | null;
}

/** One comment row, mirroring the worlds review shape. */
export interface ExtensionReviewWithUser {
  id: string;
  userId: string;
  extensionKey: string;
  /** Star snapshot taken when the comment was posted; null if none was given. */
  rating: number | null;
  content: string | null;
  hiddenByCreator: boolean;
  createdAt: string | null;
  updatedAt: string | null;
  userName: string | null;
  userUsername: string | null;
  userImage: string | null;
}

export interface ExtensionRatingPayload {
  averageRating: number;
  /** Number of raters — NOT the number of comments in the feed. */
  reviewCount: number;
  /** Number of visible comments. Label the Reviews tab with this. */
  commentCount: number;
  /** Star histogram, keys "1".."5". */
  distribution?: Record<string, number>;
  /** The viewer's own rating; null when signed out or not yet rated. */
  myRating?: number | null;
}

export type LiveCanonErrorCode =
  | "AUTHOR_DISABLED_LIVE_CANON"
  | "EXTENSION_NOT_INSTALLED"
  | "LIVE_CANON_NOT_FOUND"
  | "LIVE_CANON_FORBIDDEN"
  | "LIVE_CANON_LIMIT"
  | "LIVE_CANON_CONFLICT";

export interface LiveCanonVariableDTO {
  id: string;
  name: string;
  /** json: a structured variable (a list or a record), edited as text and checked on save. */
  type: "number" | "string" | "boolean" | "json";
  value: number | string | boolean | unknown[] | Record<string, unknown>;
  min?: number;
  max?: number;
  /** A string the author limited to these words. */
  options?: string[];
  /** A flag that stays on once on (the author's onceTrue), and is on. */
  locked?: boolean;
  /** The author's names for parts of a json value, by dot-path. */
  labels?: Record<string, string>;
}

export interface LiveCanonEditableEntryDTO {
  id: string;
  name: string;
  content: string;
  overrideId: string | null;
  overrideContent: string | null;
}

export interface LiveCanonSessionEntryDTO {
  id: string;
  name: string;
  content: string;
  enabled: boolean;
  alwaysSend: boolean;
  keywords: string[];
  matchWholeWords: boolean;
}

export interface LiveCanonPayload {
  additionsAllowed: boolean;
  variables: LiveCanonVariableDTO[];
  editableEntries: LiveCanonEditableEntryDTO[];
  sessionEntries: LiveCanonSessionEntryDTO[];
}

export interface LiveCanonEntryInput {
  name: string;
  content: string;
  enabled?: boolean;
  alwaysSend?: boolean;
  keywords?: string[];
  matchWholeWords?: boolean;
}

export interface LiveCanonApiResult<T = LiveCanonPayload> {
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
  code?: LiveCanonErrorCode;
}
