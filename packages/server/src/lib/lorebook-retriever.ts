import type {
  WorldEntry,
  GameState,
  WorldSettings,
  LoreUiBinding,
  Worldbook,
} from "@yumina/engine";
import { LorebookMatcher, loreFor } from "@yumina/engine";
import type { LorebookMatchResult } from "@yumina/engine";

const matcher = new LorebookMatcher();

interface RetrievalOptions {
  entries: WorldEntry[];
  recentMessages: string[];
  state: GameState;
  tokenBudget: number;
  settings?: Partial<Pick<WorldSettings, "lorebookRecursionDepth">>;
  /** Optional model id so the budget uses the right tokenizer
   * (CJK-aware for Gemini/Claude, cl100k_base otherwise). */
  modelId?: string;
  loreUiBindings?: LoreUiBinding[];
  /** Worldbooks (lore modules). Entries in a worldbook that isn't currently
   *  active for `state` are dropped BEFORE keyword/condition matching. */
  worldbooks?: Worldbook[];
}

/**
 * Deterministic lorebook retrieval — delegates entirely to the engine matcher.
 * Synchronous, no external API calls. Worldbook activation is applied first as
 * a pure-from-state pre-filter, then the usual keyword/condition matcher runs
 * on the active subset.
 */
export function retrieveLorebookEntries(
  options: RetrievalOptions
): LorebookMatchResult {
  const entries = options.worldbooks?.length
    ? loreFor({ entries: options.entries, worldbooks: options.worldbooks }, options.state, { kind: "story" }).entries
    : options.entries;
  return matcher.matchWithBudget(
    entries,
    options.recentMessages,
    options.state,
    options.tokenBudget,
    options.settings,
    options.modelId,
    options.loreUiBindings,
    // Drawn links may point into a module that is off right now: that entry
    // is "not sent", not "gone".
    options.entries,
  );
}

/**
 * What the creator's drawn links changed in a turn's lore, for the playtest's
 * 「这回合」: `{ entryLinkTrace: { pulled, dropped, ordered } }` to spread into
 * the turn's done payload, or nothing when links changed nothing (or the card
 * has none), so link-free turns send exactly what they did.
 */
export function entryLinkTraceField(result: LorebookMatchResult): { entryLinkTrace?: NonNullable<LorebookMatchResult["links"]> } {
  const links = result.links;
  if (!links || (links.pulled.length === 0 && links.dropped.length === 0 && links.ordered.length === 0)) return {};
  return { entryLinkTrace: links };
}
