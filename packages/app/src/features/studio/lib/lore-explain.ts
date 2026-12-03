import {
  checkConditions, computeActiveWorldbookIds, entryLinksOf, evaluateCondition, filterEntriesByActiveWorldbooks,
  getEntryBoundSlotId, isLoreSlotActive, isStandbyOn, isUiBoundEntry, isVariableBoundEntry, keywordMatches,
  UNPLACED_WORLDBOOK_ID,
  type Condition, type EntryLinkTrace, type GameState, type WorldDefinition, type WorldEntry,
} from "@yumina/engine";
import type { RuntimeRecord } from "./runtime-records";

/** Why each lore entry did or did not reach the AI on one turn.
 *
 *  Which entries were sent is the server's word (`injectedEntryIds`). The
 *  reasons are the card re-read against what the matcher saw: the state the
 *  turn started from and the messages it scanned. What drawn links did, when
 *  the server reports it (`entryLinkTrace`), wins over the re-reading. */

export type LoreSentReason =
  | { kind: "always" }
  | { kind: "switched-on" }
  | { kind: "slot" }
  | { kind: "keyword"; keyword: string; via: string | null }
  | { kind: "condition"; conditions: Condition[] }
  | { kind: "link"; to: string }
  | { kind: "matched" };

export type LoreUnsentReason =
  | { kind: "off" }
  | { kind: "player-only" }
  | { kind: "situation"; worldbookId: string; open: boolean }
  | { kind: "slot-off" }
  | { kind: "standby" }
  | { kind: "depends"; to: string }
  | { kind: "condition"; failing: Condition[] }
  | { kind: "no-keyword"; keywords: string[] }
  | { kind: "secondary"; keyword: string }
  | { kind: "budget" };

export interface LoreRow<R> {
  id: string; name: string; reason: R;
  /** A "before" link put it ahead of this sent entry. */
  before?: string;
}
export interface LoreExplanation {
  sent: LoreRow<LoreSentReason>[];
  unsent: LoreRow<LoreUnsentReason>[];
}

/** Unsent reasons worth reading first: the ones a creator did not choose. */
const UNSENT_RANK: Record<LoreUnsentReason["kind"], number> = {
  budget: 0, depends: 1, secondary: 2, condition: 3, "no-keyword": 4, "slot-off": 5, situation: 6, standby: 7, "player-only": 8, off: 9,
};

function secondaryPass(entry: WorldEntry, text: string): boolean {
  const kws = entry.secondaryKeywords ?? [];
  if (kws.length === 0) return true;
  const hit = kws.filter((kw) => keywordMatches(text, kw, entry.matchWholeWords ?? false)).length;
  switch (entry.secondaryKeywordLogic ?? "AND_ANY") {
    case "AND_ANY": return hit > 0;
    case "AND_ALL": return hit === kws.length;
    case "NOT_ANY": return hit === 0;
    case "NOT_ALL": return hit < kws.length;
  }
}

export function explainLore(
  world: WorldDefinition,
  injectedIds: readonly string[],
  /** The state the turn started from. */
  state: GameState,
  /** The messages the matcher scanned (the last `lorebookScanDepth`). */
  recentTexts: readonly string[],
  links: EntryLinkTrace | null = null,
): LoreExplanation {
  const sentIds = new Set(injectedIds);
  const bindings = world.loreUiBindings;
  const toggled = state.ruleState?.toggledEntries;
  const entries = (world.entries ?? []).filter((e) => e.role !== "greeting");
  const byId = new Map(entries.map((e) => [e.id, e]));
  const inPlay = new Set(filterEntriesByActiveWorldbooks(entries, world.worldbooks, state).map((e) => e.id));
  const openBooks = world.worldbooks?.length ? computeActiveWorldbookIds(world.worldbooks, state) : new Set<string>();
  const text = recentTexts.join(" ");
  const sentEntries = entries.filter((e) => sentIds.has(e.id));
  const pulledWith = new Map((links?.pulled ?? []).map((l) => [l.id, l.with]));
  const waitingFor = new Map((links?.dropped ?? []).map((l) => [l.id, l.waitingFor]));
  const before = new Map((links?.ordered ?? []).map((l) => [l.id, l.before]));

  /** The first of the entry's keywords the scan could have found, and
   *  where: the messages, or (recursion) another sent entry's words. */
  const keywordHit = (entry: WorldEntry): { keyword: string; via: string | null } | null => {
    const whole = entry.matchWholeWords ?? false;
    for (const kw of entry.keywords) if (keywordMatches(text, kw, whole)) return { keyword: kw, via: null };
    if (entry.excludeRecursion) return null;
    for (const other of sentEntries) {
      if (other.id === entry.id || other.preventRecursion) continue;
      for (const kw of entry.keywords) if (keywordMatches(other.content, kw, whole)) return { keyword: kw, via: other.id };
    }
    return null;
  };

  const sent: LoreRow<LoreSentReason>[] = [];
  const unsent: LoreRow<LoreUnsentReason>[] = [];
  for (const entry of entries) {
    const name = entry.name || entry.id;
    const bound = isVariableBoundEntry(entry);
    const slot = getEntryBoundSlotId(entry.id, bindings);

    if (sentIds.has(entry.id)) {
      const reason = ((): LoreSentReason => {
        const pulledBy = pulledWith.get(entry.id);
        if (pulledBy) return { kind: "link", to: pulledBy };
        const uiBound = isUiBoundEntry(entry.id, bindings);
        if (entry.alwaysSend && !bound && !uiBound) return { kind: "always" };
        if (isStandbyOn(entry, toggled, bindings)) return { kind: "switched-on" };
        if (entry.keywords.length > 0) {
          const hit = keywordHit(entry);
          if (hit) return { kind: "keyword", keyword: hit.keyword, via: hit.via };
        } else if (entry.conditions.length > 0) return { kind: "condition", conditions: entry.conditions };
        else if (slot) return { kind: "slot" };
        const loader = entryLinksOf(entry).find((l) => l.kind === "loads-with" && sentIds.has(l.to));
        if (loader) return { kind: "link", to: loader.to };
        return { kind: "matched" };
      })();
      const ahead = before.get(entry.id);
      sent.push({ id: entry.id, name, reason, ...(ahead ? { before: ahead } : {}) });
      continue;
    }

    const reason = ((): LoreUnsentReason => {
      const waits = waitingFor.get(entry.id);
      if (waits) return { kind: "depends", to: waits };
      if (entry.audience === "player") return { kind: "player-only" };
      const on = toggled && entry.id in toggled ? toggled[entry.id] : entry.enabled;
      if ((!on && !bound) || entry.worldbookId === UNPLACED_WORLDBOOK_ID) return { kind: "off" };
      if (!inPlay.has(entry.id) && entry.worldbookId) return { kind: "situation", worldbookId: entry.worldbookId, open: openBooks.has(entry.worldbookId) };
      if (slot && !isLoreSlotActive(slot, state)) return { kind: "slot-off" };
      const depends = entryLinksOf(entry).find((l) => l.kind === "depends" && byId.has(l.to) && !sentIds.has(l.to));
      if (depends) return { kind: "depends", to: depends.to };
      const always = entry.alwaysSend && !bound && !isUiBoundEntry(entry.id, bindings);
      if (!always && !bound && !slot && entry.keywords.length === 0 && !isStandbyOn(entry, toggled, bindings)) return { kind: "standby" };
      if (entry.conditions.length > 0 && !checkConditions(state, entry.conditions, entry.conditionLogic)) {
        return { kind: "condition", failing: entry.conditions.filter((c) => !evaluateCondition(state, c)) };
      }
      if (entry.keywords.length > 0) {
        const hit = keywordHit(entry);
        if (!hit) return { kind: "no-keyword", keywords: entry.keywords };
        if (!secondaryPass(entry, text)) return { kind: "secondary", keyword: hit.keyword };
      }
      // Everything the matcher asks of it held, and it still was not sent:
      // the lore budget was spent before its turn came.
      return { kind: "budget" };
    })();
    unsent.push({ id: entry.id, name, reason });
  }
  unsent.sort((a, b) => UNSENT_RANK[a.reason.kind] - UNSENT_RANK[b.reason.kind]);
  return { sent, unsent };
}

/** The state a result started from: the one before it, or this one with its
 *  own changes taken back. */
export function stateBefore(turns: readonly RuntimeRecord[], index: number): GameState | null {
  const record = turns[index];
  if (!record) return null;
  const previous = index > 0 ? turns[index - 1]?.state : null;
  if (previous) return previous;
  if (!record.state) return null;
  const variables = { ...record.state.variables } as Record<string, unknown>;
  for (const change of [...record.changes].reverse()) {
    if (!/[.[]/.test(change.variableId)) variables[change.variableId] = change.oldValue;
  }
  return { ...record.state, variables } as GameState;
}

/** The messages the matcher scanned for a result: the last `depth` before
 *  its reply. */
export function scannedTexts(
  messages: ReadonlyArray<{ id: string; content: string }>,
  messageId: string | undefined,
  depth: number,
): string[] {
  const at = messageId ? messages.findIndex((m) => m.id === messageId) : -1;
  if (at < 0) return [];
  return messages.slice(Math.max(0, at - depth), at).map((m) => m.content);
}
