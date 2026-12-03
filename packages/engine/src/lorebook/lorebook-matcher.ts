import type {
  WorldEntry,
  Condition,
  GameState,
  WorldSettings,
  LoreUiBinding,
} from "../types/index.js";
import { checkConditions, evaluateCondition } from "../state/condition-evaluator.js";
import {
  getEntryBoundSlotId,
  isLoreSlotActive,
  isStandbyOn,
  isUiBoundEntry,
  isVariableBoundEntry,
} from "./entry-triggers.js";
import { keywordMatches } from "./keyword-matcher.js";
import { estimateTokens } from "../prompts/token-utils.js";
import { entryLinksOf, hasEntryLinks, isLinkGatedEntry, resolveEntryLinks } from "./entry-links.js";

export interface LorebookMatchResult {
  /** Entries that always inject (alwaysSend=true), not subject to token budget */
  alwaysSend: WorldEntry[];
  /** Entries matched by keyword/condition, trimmed to fit token budget */
  triggered: WorldEntry[];
  /** Total estimated tokens used by triggered entries */
  triggeredTokens: number;
  /** What the creator's drawn links changed this turn. Only on a card that has
   *  links; absent otherwise, so a link-free card's result is what it was. */
  links?: EntryLinkTrace;
}

/** What drawn links did to one turn's lore, for the playtest's 「这回合」. */
export interface EntryLinkTrace {
  /** Sent because it loads with an entry that was sent (一起加载). */
  pulled: Array<{ id: string; with: string }>;
  /** Would have been sent, held back: it depends on one that was not (依赖). */
  dropped: Array<{ id: string; waitingFor: string }>;
  /** Placed ahead of another sent entry (先于). */
  ordered: Array<{ id: string; before: string }>;
}

interface ScoredEntry {
  entry: WorldEntry;
  score: number;
}

/**
 * Matches world entries against recent messages and game state.
 * Supports fuzzy matching, whole-word matching, secondary keywords,
 * entry groups, and recursive cascading triggers.
 */
export class LorebookMatcher {
  /**
   * Full match with token budgeting.
   * @param entries All entries for this world (filters out greeting/disabled internally)
   * @param recentMessages Recent message texts to scan for keywords
   * @param state Current game state for condition evaluation
   * @param tokenBudget Max tokens for triggered entries (default Infinity — include all)
   * @param settings Optional world settings (for recursion depth)
   * @param modelId Optional model id so the budget uses the right tokenizer
   *                (CJK-aware for Gemini/Claude, cl100k_base otherwise)
   * @param allEntries Every entry on the card, when `entries` is a subset
   *                (modules switched off are filtered out first). Decides
   *                which entries a drawn link can point at: a link to an
   *                entry filtered out here counts as "not sent", a link to
   *                one that does not exist at all is ignored.
   */
  matchWithBudget(
    entries: WorldEntry[],
    recentMessages: string[],
    state: GameState,
    tokenBudget = Infinity,
    settings?: Partial<Pick<WorldSettings, "lorebookRecursionDepth">>,
    modelId?: string,
    loreUiBindings?: LoreUiBinding[],
    allEntries?: WorldEntry[],
  ): LorebookMatchResult {
    // A card with no drawn links takes exactly the path it always did.
    if (!hasEntryLinks(entries)) {
      return this.matchCore(entries, recentMessages, state, tokenBudget, settings, modelId, loreUiBindings);
    }
    return this.matchWithLinks(entries, recentMessages, state, tokenBudget, settings, modelId, loreUiBindings, allEntries ?? entries);
  }

  /**
   * Links the creator drew between entries (lorebook/entry-links.ts):
   *   · depends    — sent only when its target is sent, even if always-send
   *   · loads-with — sent whenever its target is sent, whatever its own trigger
   * ("before" is ordering, applied where the prompt is assembled.)
   *
   * An always-send entry that depends on another is taken out of the
   * always-send bucket and decided here; it comes back in `triggered` when
   * its target was sent. Entries pulled in by loads-with count against the
   * token budget like any triggered entry.
   */
  private matchWithLinks(
    entries: WorldEntry[],
    recentMessages: string[],
    state: GameState,
    tokenBudget: number,
    settings: Partial<Pick<WorldSettings, "lorebookRecursionDepth">> | undefined,
    modelId: string | undefined,
    loreUiBindings: LoreUiBinding[] | undefined,
    allEntries: WorldEntry[],
  ): LorebookMatchResult {
    const knownIds = new Set(allEntries.map((e) => e.id));
    const toggled = state?.ruleState?.toggledEntries;
    const switchedOn = (entry: WorldEntry) =>
      entry.role !== "greeting" && (toggled && entry.id in toggled ? toggled[entry.id] : entry.enabled) === true;
    const slotOpen = (entry: WorldEntry) => {
      const slot = getEntryBoundSlotId(entry.id, loreUiBindings);
      return !slot || isLoreSlotActive(slot, state);
    };

    // Always-send entries held by a "depends" link: decided below, not here.
    const gatedAlways: WorldEntry[] = [];
    const rest: WorldEntry[] = [];
    for (const entry of entries) {
      const always =
        entry.role !== "greeting" &&
        !isVariableBoundEntry(entry) &&
        !isUiBoundEntry(entry.id, loreUiBindings) &&
        switchedOn(entry) &&
        (entry.alwaysSend || isStandbyOn(entry, toggled, loreUiBindings));
      if (always && isLinkGatedEntry(entry, knownIds)) gatedAlways.push(entry);
      else rest.push(entry);
    }

    const core = this.matchCore(rest, recentMessages, state, tokenBudget, settings, modelId, loreUiBindings);
    const base = [...core.alwaysSend, ...core.triggered, ...gatedAlways];
    let used = core.triggeredTokens;
    const { sent, pulled, pulledBy, droppedBy } = resolveEntryLinks({
      base,
      pool: entries.filter((e) => switchedOn(e) && slotOpen(e)),
      knownIds,
      admit: (entry) => {
        const tokens = estimateTokens(entry.content, modelId);
        if (used + tokens > tokenBudget) return false;
        used += tokens;
        return true;
      },
    });

    const alwaysSend = core.alwaysSend.filter((e) => sent.has(e.id));
    const triggered = [
      ...core.triggered.filter((e) => sent.has(e.id)),
      ...gatedAlways.filter((e) => sent.has(e.id)),
      ...pulled,
    ];
    const triggeredTokens = [...core.triggered.filter((e) => sent.has(e.id)), ...pulled]
      .reduce((sum, e) => sum + estimateTokens(e.content, modelId), 0);
    const baseIds = new Set(base.map((e) => e.id));
    const ordered: EntryLinkTrace["ordered"] = [];
    for (const e of [...alwaysSend, ...triggered]) {
      for (const l of entryLinksOf(e)) if (l.kind === "before" && sent.has(l.to)) ordered.push({ id: e.id, before: l.to });
    }
    const links: EntryLinkTrace = {
      pulled: pulled.map((e) => ({ id: e.id, with: pulledBy.get(e.id) ?? "" })),
      dropped: [...droppedBy].filter(([id]) => baseIds.has(id)).map(([id, waitingFor]) => ({ id, waitingFor })),
      ordered,
    };
    return { alwaysSend, triggered, triggeredTokens, links };
  }

  private matchCore(
    entries: WorldEntry[],
    recentMessages: string[],
    state: GameState,
    tokenBudget: number,
    settings: Partial<Pick<WorldSettings, "lorebookRecursionDepth">> | undefined,
    modelId: string | undefined,
    loreUiBindings: LoreUiBinding[] | undefined,
  ): LorebookMatchResult {
    const recursionDepth = Math.min(
      Math.max(settings?.lorebookRecursionDepth ?? 0, 0),
      10
    );

    // 1. SEPARATE: alwaysSend vs candidates
    const alwaysSend: WorldEntry[] = [];
    const candidates: WorldEntry[] = [];

    // A behaviour's 启用词条 / 禁用词条 overrides an entry's own switch, so an
    // entry that starts off and is switched on is matched like any other.
    const toggled = state?.ruleState?.toggledEntries;
    for (const entry of entries) {
      if (entry.role === "greeting") continue;
      const variableBound = isVariableBoundEntry(entry);
      const enabled = toggled && entry.id in toggled ? toggled[entry.id] : entry.enabled;
      if (!enabled && !variableBound) continue;

      const uiBound = isUiBoundEntry(entry.id, loreUiBindings);
      if ((entry.alwaysSend || isStandbyOn(entry, toggled, loreUiBindings)) && !variableBound && !uiBound) {
        alwaysSend.push(entry);
      } else {
        candidates.push(entry);
      }
    }

    if (candidates.length === 0) {
      return { alwaysSend, triggered: [], triggeredTokens: 0 };
    }

    // 2. ITERATIVE SCAN with recursion
    let textToScan = recentMessages.join(" ");
    const activatedIds = new Set<string>();
    const scoredEntries: ScoredEntry[] = [];

    for (let depth = 0; depth <= recursionDepth; depth++) {
      const newlyActivated: ScoredEntry[] = [];

      for (const entry of candidates) {
        if (activatedIds.has(entry.id)) continue;

        // Skip entries excluded from recursion (depth > 0 = recursion scan)
        if (depth > 0 && entry.excludeRecursion) continue;

        const boundSlotId = getEntryBoundSlotId(entry.id, loreUiBindings);
        if (boundSlotId && !isLoreSlotActive(boundSlotId, state)) continue;

        // Check state conditions first (cheap)
        if (
          entry.conditions.length > 0 &&
          !this.checkConditions(state, entry.conditions, entry.conditionLogic)
        ) {
          continue;
        }

        // Check primary keywords
        const wholeWord = entry.matchWholeWords ?? false;

        if (entry.keywords.length === 0) {
          if (entry.conditions.length === 0 && !boundSlotId) continue;
          newlyActivated.push({ entry, score: 0 });
          continue;
        }

        let matchedPrimaryCount = 0;
        for (const kw of entry.keywords) {
          if (keywordMatches(textToScan, kw, wholeWord)) {
            matchedPrimaryCount++;
          }
        }

        if (matchedPrimaryCount === 0) continue;

        // Check secondary keywords
        const secondaryKws = entry.secondaryKeywords ?? [];
        const secondaryLogic = entry.secondaryKeywordLogic ?? "AND_ANY";

        if (secondaryKws.length > 0) {
          const secondaryMatches = secondaryKws.filter((kw) =>
            keywordMatches(textToScan, kw, wholeWord)
          );
          const matchedCount = secondaryMatches.length;
          const totalCount = secondaryKws.length;

          let secondaryPass = false;
          switch (secondaryLogic) {
            case "AND_ANY":
              secondaryPass = matchedCount > 0;
              break;
            case "AND_ALL":
              secondaryPass = matchedCount === totalCount;
              break;
            case "NOT_ANY":
              secondaryPass = matchedCount === 0;
              break;
            case "NOT_ALL":
              secondaryPass = matchedCount < totalCount;
              break;
          }

          if (!secondaryPass) continue;
        }

        // Score: primary match count + secondary bonus
        const secondaryScore = secondaryKws.length > 0 ? 1 : 0;
        const score = matchedPrimaryCount + secondaryScore;

        newlyActivated.push({ entry, score });
      }

      if (newlyActivated.length === 0) break; // Stop recursion early

      // Record activations
      for (const scored of newlyActivated) {
        activatedIds.add(scored.entry.id);
        scoredEntries.push(scored);
      }

      // Append activated content to scan text for next recursion depth
      // (unless entry has preventRecursion)
      if (depth < recursionDepth) {
        const newContent = newlyActivated
          .filter((s) => !s.entry.preventRecursion)
          .map((s) => s.entry.content)
          .join(" ");
        if (newContent) {
          textToScan = textToScan + " " + newContent;
        }
      }
    }

    // 3. SORT: position ascending, then score desc for tiebreak
    const resolved = scoredEntries;
    resolved.sort((a, b) => {
      const aPos = a.entry.position ?? 0;
      const bPos = b.entry.position ?? 0;
      if (aPos !== bPos) return aPos - bPos;
      return b.score - a.score;
    });

    // 4. BUDGET: fill from top until token budget exhausted
    const budgeted: WorldEntry[] = [];
    let usedTokens = 0;

    for (const { entry } of resolved) {
      const entryTokens = estimateTokens(entry.content, modelId);
      if (usedTokens + entryTokens > tokenBudget && budgeted.length > 0) {
        break;
      }
      budgeted.push(entry);
      usedTokens += entryTokens;
    }

    return {
      alwaysSend,
      triggered: budgeted,
      triggeredTokens: usedTokens,
    };
  }

  /**
   * Legacy match method — returns flat array (always-send + triggered combined).
   */
  match(
    entries: WorldEntry[],
    recentMessages: string[],
    state: GameState
  ): WorldEntry[] {
    const result = this.matchWithBudget(entries, recentMessages, state);
    return [...result.alwaysSend, ...result.triggered];
  }

  checkConditions(
    state: GameState,
    conditions: Condition[],
    logic: "all" | "any",
  ): boolean {
    return checkConditions(state, conditions, logic);
  }

  /** @internal Exposed for tests that assert on single-condition evaluation. */
  evaluateCondition(state: GameState, condition: Condition): boolean {
    return evaluateCondition(state, condition);
  }
}
