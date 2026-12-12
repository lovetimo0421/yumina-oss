import type { Variable, Effect, GameState, WorldDefinition, Directive, RuleRuntimeState, RuleAction } from "../types/index.js";
import { createEmptyRuleState } from "../rules/rule-state.js";
import { getByPath } from "./path-utils.js";
import { POISON_SYSTEM, poisonPeriodAdvance, settlePoisonState } from "../systems/poison-survival.js";
import { evaluateFormula } from "./formula.js";
import { PLAYERS_KEY, SEAT_RULES_KEY, findSeat, readPlayerSheets, splitPlayerTarget } from "./player-sheets.js";

type VariableValue = number | string | boolean | Record<string, unknown> | unknown[];

/** Older cards and snapshots can store JSON containers as serialized text.
 * Decode containers only; scalar JSON values and ordinary text remain valid. */
function normalizeJsonContainer(value: VariableValue): VariableValue {
  if (typeof value !== "string" || !/^[\s]*[\[{]/.test(value)) return value;
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed === "object" && parsed !== null) return parsed as VariableValue;
  } catch { /* Preserve malformed text rather than discarding saved data. */ }
  return value;
}

type StateChangeCallback = (
  variableId: string,
  oldValue: VariableValue,
  newValue: VariableValue
) => void;

/**
 * Reactive game state manager.
 * Manages game variables during play — initialize from a WorldDefinition,
 * read/write variables, apply effects, snapshot/restore, and notify listeners.
 */
export class GameStateManager {
  private state: GameState;
  private variables: Map<string, Variable>;
  private nameToId: Map<string, string>;
  private listeners: Set<StateChangeCallback> = new Set();
  private worldId: string;
  private defaultVariables: Record<string, VariableValue>;
  private poisonSurvival: boolean;

  constructor(world: WorldDefinition, existingState?: GameState) {
    this.poisonSurvival = world.systems?.includes(POISON_SYSTEM) === true;
    this.variables = new Map(world.variables.map((v) => [v.id, v]));
    this.nameToId = new Map(world.variables.map((v) => [v.name, v.id]));
    this.worldId = world.id;
    this.defaultVariables = Object.fromEntries(
      world.variables.map((v) => [v.id, v.defaultValue])
    );
    this.state = this.normalizeState(existingState);
  }

  get(variableId: string): VariableValue | undefined {
    return this.state.variables[variableId];
  }

  set(variableId: string, value: VariableValue): void {
    const resolved = this.resolveVariable(variableId);
    if (!resolved) return;

    const { variable, resolvedId } = resolved;
    const oldValue = this.state.variables[resolvedId];
    if (oldValue === undefined) return;

    const coerced = this.coerceJsonWrite(variable, oldValue, value);
    if (!coerced.ok) return;

    const validated = this.validateValue(variable, coerced.value);
    if (oldValue === validated) return;

    this.state = {
      ...this.state,
      variables: { ...this.state.variables, [resolvedId]: validated },
    };

    for (const listener of this.listeners) {
      listener(resolvedId, oldValue, validated);
    }
  }

  applyEffects(effects: Effect[]): Array<{
    variableId: string;
    oldValue: VariableValue;
    newValue: VariableValue;
  }> {
    const changes: Array<{
      variableId: string;
      oldValue: VariableValue;
      newValue: VariableValue;
    }> = [];

    for (const rawEffect of effects) {
      // If the operand is a variable reference, resolve it against current state
      // to a concrete value before applying (variable-driven effects, e.g. 生命 -= 力量).
      let effect = rawEffect;
      if (rawEffect.valueRef !== undefined) {
        const operand = this.resolveOperand(rawEffect.valueRef);
        if (operand === undefined) continue; // unresolved reference → skip
        effect = { ...rawEffect, value: operand };
      }

      // 每个玩家各一份: `[hp@Bob: -10]` changes Bob's own value (player-sheets.ts).
      const target = splitPlayerTarget(effect.variableId);
      if (target) {
        changes.push(...this.applyPlayerEffect({ ...effect, variableId: target.base }, target.who));
        continue;
      }

      // Handle dot-path effects (e.g., factions.ember_court.affinity)
      if (effect.variableId.includes(".") || /\[\d+\]/.test(effect.variableId)) {
        const { rootId, applied, oldValue, newValue } = this.resolvePathEffect(effect);
        if (applied) {
          changes.push({ variableId: rootId, oldValue, newValue });
        }
        continue; // Skip normal processing
      }

      const resolved = this.resolveVariable(effect.variableId);
      if (!resolved) continue;

      const { variable, resolvedId } = resolved;
      const oldValue = this.state.variables[resolvedId];
      if (oldValue === undefined) continue;

      if (this.poisonSurvival && resolvedId === "time-period") {
        if (effect.operation !== "set" || this.state.metadata.poisonTimeTurn === this.state.turnCount) continue;
        // Free-text periods resolve to a canonical phase before the one-step
        // check, and the canonical value is what gets stored. Comparing the raw
        // string froze the clock of every save holding "深夜" / "傍晚".
        const advanced = poisonPeriodAdvance(oldValue, effect.value);
        if (advanced === null) continue;
        effect = { ...effect, value: advanced };
        this.state = { ...this.state, metadata: { ...this.state.metadata, poisonTimeTurn: this.state.turnCount } };
      }

      let newValue: VariableValue;

      switch (effect.operation) {
        case "set":
          newValue = effect.value;
          break;
        case "add":
          newValue =
            typeof oldValue === "number" && typeof effect.value === "number"
              ? oldValue + effect.value
              : oldValue;
          break;
        case "subtract":
          newValue =
            typeof oldValue === "number" && typeof effect.value === "number"
              ? oldValue - effect.value
              : oldValue;
          break;
        case "multiply":
          newValue =
            typeof oldValue === "number" && typeof effect.value === "number"
              ? oldValue * effect.value
              : oldValue;
          break;
        case "toggle":
          newValue = typeof oldValue === "boolean" ? !oldValue : oldValue;
          break;
        case "append":
          newValue =
            typeof oldValue === "string" && typeof effect.value === "string"
              ? oldValue + effect.value
              : oldValue;
          break;
        case "merge": {
          if (typeof oldValue === "object" && oldValue !== null && !Array.isArray(oldValue) &&
              typeof effect.value === "object" && effect.value !== null && !Array.isArray(effect.value)) {
            newValue = { ...oldValue, ...(effect.value as Record<string, unknown>) };
          } else {
            continue;
          }
          break;
        }
        case "push": {
          if (Array.isArray(oldValue)) {
            newValue = [...oldValue, effect.value];
          } else {
            continue;
          }
          break;
        }
        case "delete": {
          if (typeof oldValue === "object" && oldValue !== null && !Array.isArray(oldValue) && typeof effect.value === "string") {
            const copy = { ...oldValue };
            delete copy[effect.value as string];
            newValue = copy;
          } else if (Array.isArray(oldValue) && typeof effect.value === "number") {
            newValue = oldValue.filter((_, i) => i !== effect.value);
          } else {
            continue;
          }
          break;
        }
        default:
          continue;
      }

      const coerced = this.coerceJsonWrite(variable, oldValue, newValue);
      if (!coerced.ok) continue;

      const validated = this.validateValue(variable, coerced.value);
      if (oldValue !== validated) {
        changes.push({
          variableId: resolvedId,
          oldValue,
          newValue: validated,
        });
      }

      this.state = {
        ...this.state,
        variables: {
          ...this.state.variables,
          [resolvedId]: validated,
        },
      };
    }

    if (changes.length > 0) changes.push(...this.recomputeFormulas());

    for (const change of changes) {
      for (const listener of this.listeners) {
        listener(change.variableId, change.oldValue, change.newValue);
      }
    }

    return changes;
  }

  /** Formula variables, worked out again from the values they read. Two
   *  passes, so one formula may read another. */
  recomputeFormulas(): Array<{ variableId: string; oldValue: VariableValue; newValue: VariableValue }> {
    const formulas = [...this.variables.values()].filter((v) => typeof v.formula === "string" && v.formula.trim());
    if (formulas.length === 0) return [];
    const changes: Array<{ variableId: string; oldValue: VariableValue; newValue: VariableValue }> = [];
    const lookup = (name: string): unknown => {
      const id = this.variables.has(name) ? name : this.nameToId.get(name);
      if (id) return this.state.variables[id];
      const dot = name.indexOf(".");
      if (dot > 0) {
        const head = name.slice(0, dot);
        const rootId = this.variables.has(head) ? head : this.nameToId.get(head);
        if (rootId) return getByPath(this.state.variables, `${rootId}${name.slice(dot)}`);
      }
      return undefined;
    };
    for (let pass = 0; pass < 2; pass++) {
      for (const v of formulas) {
        const value = evaluateFormula(v.formula!, lookup);
        if (value === null) continue;
        const oldValue = this.state.variables[v.id];
        const next = this.validateValue(v, v.type === "boolean" ? value !== 0 : v.type === "string" ? String(value) : value);
        if (oldValue === next) continue;
        this.state = { ...this.state, variables: { ...this.state.variables, [v.id]: next } };
        const prior = changes.find((c) => c.variableId === v.id);
        if (prior) prior.newValue = next;
        else changes.push({ variableId: v.id, oldValue: oldValue as VariableValue, newValue: next });
      }
    }
    return changes;
  }

  getSnapshot(): GameState {
    return {
      ...this.state,
      variables: { ...this.state.variables },
      metadata: { ...this.state.metadata },
      ruleState: this.cloneRuleState(this.state.ruleState),
    };
  }

  /** 每个玩家各一份: the card's per-player variables, and the formulas that
   *  read one (a formula of a player's own value is that player's too). */
  playerScopedIds(): Set<string> {
    const own = new Set([...this.variables.values()].filter((v) => v.perPlayer === true && !v.formula).map((v) => v.id));
    if (!own.size) return own;
    for (let pass = 0; pass < 2; pass++) {
      for (const v of this.variables.values()) {
        if (!v.formula || own.has(v.id)) continue;
        const reads = [...own].some((id) => {
          const name = this.variables.get(id)?.name;
          return [id, name].some((w) => w && new RegExp(`(^|[^\\p{L}\\p{N}_])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}_.])`, "u").test(v.formula!));
        });
        if (reads) own.add(v.id);
      }
    }
    return own;
  }

  /** One friend's value of a per-player variable in a seat book: theirs, or the default. */
  seatValue(book: unknown, userId: string, variableId: string): VariableValue | undefined {
    const seat = readPlayerSheets({ [PLAYERS_KEY]: book }).seats[userId];
    const own = seat?.v[variableId];
    return own !== undefined ? own : this.defaultVariables[variableId];
  }

  /**
   * Runs `fn` as one friend in the room. Their own value of every per-player
   * variable (the default until they have one), and their own behaviour
   * cooldowns and fire counts, stand in for the host's; what `fn` changes in
   * them goes back to their seat (made, under `name`, if they have none yet).
   * Shared variables change as usual. Returns `fn`'s result and the seat
   * book's change when a value of theirs changed.
   */
  asPlayer<T>(userId: string, name: string, fn: () => T): {
    result: T;
    change: { variableId: string; oldValue: VariableValue; newValue: VariableValue } | null;
  } {
    const ids = [...this.variables.values()].filter((v) => v.perPlayer === true && !v.formula).map((v) => v.id);
    const vars0 = this.state.variables;
    const book0 = vars0[PLAYERS_KEY];
    const seat0 = readPlayerSheets(vars0).seats[userId];
    const copy = <V>(v: V): V => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
    const host = Object.fromEntries(ids.map((id) => [id, vars0[id]]));
    const own = Object.fromEntries(ids.map((id) => [id, copy(seat0?.v[id] !== undefined ? seat0.v[id] : this.defaultVariables[id])]));
    const kept = (seat0?.v[SEAT_RULES_KEY] ?? {}) as { cooldowns?: Record<string, number>; fireCounts?: Record<string, number> };
    const rs0 = this.getRuleState();
    this.state = {
      ...this.state,
      variables: { ...vars0, ...(own as Record<string, VariableValue>) },
      ruleState: { ...rs0, cooldowns: { ...(kept.cooldowns ?? {}) }, fireCounts: { ...(kept.fireCounts ?? {}) } },
    };
    this.recomputeFormulas();
    let result!: T;
    try {
      result = fn();
    } finally {
      const now = this.state.variables;
      const rs = this.getRuleState();
      const fired = { cooldowns: rs.cooldowns, fireCounts: rs.fireCounts };
      const book = readPlayerSheets(now);
      const seat = book.seats[userId] ?? seat0 ?? { name: name.replace(/[\r\n\t[\]@:]+/g, " ").trim().slice(0, 60) || "Player", v: {} };
      const v: Record<string, unknown> = { ...seat.v };
      let valuesChanged = false;
      for (const id of ids) {
        if (JSON.stringify(now[id]) === JSON.stringify(own[id])) continue;
        v[id] = now[id];
        valuesChanged = true;
      }
      const firedChanged = JSON.stringify(fired) !== JSON.stringify({ cooldowns: kept.cooldowns ?? {}, fireCounts: kept.fireCounts ?? {} });
      if (firedChanged) v[SEAT_RULES_KEY] = fired;
      const variables: Record<string, VariableValue> = { ...now, ...(host as Record<string, VariableValue>) };
      if (valuesChanged || firedChanged) {
        variables[PLAYERS_KEY] = { ...book, seats: { ...book.seats, [userId]: { ...seat, v } } } as unknown as VariableValue;
      }
      this.state = { ...this.state, variables, ruleState: { ...rs, cooldowns: rs0.cooldowns, fireCounts: rs0.fireCounts } };
      this.recomputeFormulas();
    }
    const newValue = this.state.variables[PLAYERS_KEY];
    const changed = JSON.stringify(newValue) !== JSON.stringify(book0);
    // Bookkeeping alone (a fire count) is saved but is no change anyone sees.
    const seen = changed && ids.some((id) => JSON.stringify(this.seatValue(book0, userId, id)) !== JSON.stringify(this.seatValue(newValue, userId, id)));
    return { result, change: seen ? { variableId: PLAYERS_KEY, oldValue: book0 as VariableValue, newValue: newValue! } : null };
  }

  /** Settle opted-in deterministic rules after the complete reaction chain. */
  settleSystems(): Array<{ variableId: string; oldValue: VariableValue; newValue: VariableValue }> {
    if (!this.poisonSurvival) return [];
    const before = this.state;
    const next = settlePoisonState(before);
    for (const variable of this.variables.values()) {
      if (variable.type === "boolean" && variable.onceTrue && before.variables[variable.id] === true) {
        next.variables[variable.id] = this.validateValue(variable, next.variables[variable.id]!);
      }
    }
    this.state = next;
    return Object.entries(this.state.variables).flatMap(([variableId, newValue]) => {
      const oldValue = before.variables[variableId];
      return oldValue !== undefined && JSON.stringify(oldValue) !== JSON.stringify(newValue)
        ? [{ variableId, oldValue, newValue }] : [];
    });
  }

  loadSnapshot(state: GameState): void {
    this.state = this.normalizeState(state);
  }

  incrementTurn(): void {
    this.state = { ...this.state, turnCount: this.state.turnCount + 1 };
  }

  getMetadata(key: string): unknown {
    return this.state.metadata[key];
  }

  setMetadata(key: string, value: unknown): void {
    this.state = {
      ...this.state,
      metadata: { ...this.state.metadata, [key]: value },
    };
  }

  onChange(callback: StateChangeCallback): () => void {
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }

  // ── RuleState Management ──

  /** Get the current rule runtime state */
  getRuleState(): RuleRuntimeState {
    return this.state.ruleState ?? createEmptyRuleState();
  }

  /** Add or replace a directive */
  injectDirective(directive: Directive): void {
    const ruleState = this.getRuleState();
    // Remove existing directive with same ID
    const filtered = ruleState.activeDirectives.filter((d) => d.id !== directive.id);
    this.state = {
      ...this.state,
      ruleState: {
        ...ruleState,
        activeDirectives: [...filtered, directive],
      },
    };
  }

  /** Remove a directive by ID */
  removeDirective(directiveId: string): void {
    const ruleState = this.getRuleState();
    this.state = {
      ...this.state,
      ruleState: {
        ...ruleState,
        activeDirectives: ruleState.activeDirectives.filter((d) => d.id !== directiveId),
      },
    };
  }

  /** Expire directives whose duration has been exceeded. A directive marked
   *  `persistent: false` with no duration is a one-shot: it lasts one turn. */
  expireDirectives(currentTurn: number): Directive[] {
    const ruleState = this.getRuleState();
    const expired: Directive[] = [];
    const remaining: Directive[] = [];

    for (const d of ruleState.activeDirectives) {
      const duration = d.duration ?? (d.persistent === false ? 1 : undefined);
      if (duration !== undefined && currentTurn - d.injectedAtTurn >= duration) {
        expired.push(d);
      } else {
        remaining.push(d);
      }
    }

    if (expired.length > 0) {
      this.state = {
        ...this.state,
        ruleState: { ...ruleState, activeDirectives: remaining },
      };
    }

    return expired;
  }

  /** Toggle a rule's enabled state at runtime */
  toggleRule(ruleId: string, enabled: boolean): void {
    const ruleState = this.getRuleState();
    const disabledRules = enabled
      ? ruleState.disabledRules.filter((id) => id !== ruleId)
      : [...new Set([...ruleState.disabledRules, ruleId])];
    this.state = {
      ...this.state,
      ruleState: { ...ruleState, disabledRules },
    };
  }

  /** Toggle an entry's enabled state at runtime */
  toggleEntry(entryId: string, enabled: boolean): void {
    const ruleState = this.getRuleState();
    this.state = {
      ...this.state,
      ruleState: {
        ...ruleState,
        toggledEntries: { ...ruleState.toggledEntries, [entryId]: enabled },
      },
    };
  }

  /** Switch a module on or off at runtime. Read by the `manual` and
   *  `keywords` activation modes; the automatic modes ignore it, so a
   *  condition-gated module can never disagree with its own conditions. */
  toggleWorldbook(worldbookId: string, on: boolean): void {
    const ruleState = this.getRuleState();
    this.state = {
      ...this.state,
      ruleState: {
        ...ruleState,
        toggledWorldbooks: { ...(ruleState.toggledWorldbooks ?? {}), [worldbookId]: on },
      },
    };
  }

  /** Override a variable's enable gate at runtime (via @vars.enabled.<id>).
   *  Beats the variable's authored `enabled` default in both directions —
   *  see state/variable-activation.ts. */
  toggleVariable(variableId: string, enabled: boolean): void {
    const ruleState = this.getRuleState();
    this.state = {
      ...this.state,
      ruleState: {
        ...ruleState,
        toggledVariables: { ...(ruleState.toggledVariables ?? {}), [variableId]: enabled },
      },
    };
  }

  /** Record that a rule fired (for cooldown and fire count tracking) */
  recordRuleFired(ruleId: string, currentTurn: number, cooldownTurns?: number): void {
    const ruleState = this.getRuleState();
    const fireCounts = { ...ruleState.fireCounts };
    fireCounts[ruleId] = (fireCounts[ruleId] ?? 0) + 1;

    const cooldowns = { ...ruleState.cooldowns };
    if (cooldownTurns !== undefined && cooldownTurns > 0) {
      cooldowns[ruleId] = currentTurn + cooldownTurns;
    }

    this.state = {
      ...this.state,
      ruleState: { ...ruleState, fireCounts, cooldowns },
    };
  }

  /** Snapshot current variables for next turn's variable-crossed detection */
  snapshotPrevVars(): void {
    const ruleState = this.getRuleState();
    this.state = {
      ...this.state,
      ruleState: {
        ...ruleState,
        prevVars: { ...this.state.variables },
      },
    };
  }

  /**
   * Apply rule actions to this state manager.
   * Handles all action types: modify-variable, inject-directive, remove-directive,
   * toggle-entry, toggle-rule. Returns notifications and send-context messages.
   */
  applyRuleActions(
    actions: RuleAction[],
    firedRuleIds: string[],
    rules: { id: string; cooldownTurns?: number }[]
  ): {
    notifications: Array<{ message: string; style: string }>;
    contextMessages: Array<{ message: string; role: string }>;
  } {
    const notifications: Array<{ message: string; style: string }> = [];
    const contextMessages: Array<{ message: string; role: string }> = [];

    for (const action of actions) {
      switch (action.type) {
        case "modify-variable": {
          this.applyEffects([{
            variableId: action.variableId,
            operation: action.operation,
            value: action.value,
          }]);
          break;
        }
        case "inject-directive": {
          this.injectDirective({
            id: action.directiveId,
            content: action.content,
            position: action.position ?? "auto",
            sourceRuleId: "", // Will be set by caller if needed
            persistent: action.persistent !== false,
            injectedAtTurn: this.state.turnCount,
            duration: action.duration,
          });
          break;
        }
        case "remove-directive": {
          this.removeDirective(action.directiveId);
          break;
        }
        case "toggle-entry": {
          this.toggleEntry(action.entryId, action.enabled);
          break;
        }
        case "toggle-rule": {
          this.toggleRule(action.ruleId, action.enabled);
          break;
        }
        case "notify-player": {
          notifications.push({
            message: action.message,
            style: action.style ?? "info",
          });
          break;
        }
        case "send-context": {
          contextMessages.push({
            message: action.message,
            role: action.role ?? "system",
          });
          break;
        }
        case "play-audio": {
          // Audio effects are handled by the caller (chat store / server)
          break;
        }
      }
    }

    // Record cooldowns and fire counts for each fired rule
    const ruleMap = new Map(rules.map((r) => [r.id, r]));
    for (const ruleId of firedRuleIds) {
      const ruleDef = ruleMap.get(ruleId);
      this.recordRuleFired(ruleId, this.state.turnCount, ruleDef?.cooldownTurns);
    }

    return { notifications, contextMessages };
  }

  /**
   * One player's value of a per-player variable. The host's is the ordinary
   * value; a friend's lives in their seat and is changed on a one-variable
   * copy, so every operation, path and limit works the same. A name nobody
   * answers to changes nothing; on a variable that is not per player the
   * `@Name` is ignored.
   */
  private applyPlayerEffect(effect: Effect, who: string): Array<{ variableId: string; oldValue: VariableValue; newValue: VariableValue }> {
    const rootKey = effect.variableId.replace(/\[(\d+)\]/g, ".$1").split(".")[0] ?? "";
    // A path's root is an id, never a display name: the same rule as
    // resolvePathEffect and the AI write check (resolveEffectVariable).
    const dotted = rootKey !== effect.variableId;
    const byId = this.variables.get(rootKey);
    const resolved = dotted ? (byId ? { variable: byId, resolvedId: rootKey } : null) : this.resolveVariable(rootKey);
    if (!resolved) return [];
    const { variable, resolvedId } = resolved;
    const sheets = readPlayerSheets(this.state.variables);
    const seat = variable.perPlayer === true ? findSeat(sheets, who) : { kind: "host" as const };
    if (!seat) return [];
    if (seat.kind === "host") return this.applyEffects([effect]);
    const current = sheets.seats[seat.userId]!;
    const own = current.v[resolvedId] !== undefined ? current.v[resolvedId] : this.defaultVariables[resolvedId];
    if (own === undefined) return [];
    const scratch = new GameStateManager(
      { id: this.worldId, variables: [variable] } as unknown as WorldDefinition,
      { worldId: this.worldId, variables: { [resolvedId]: JSON.parse(JSON.stringify(own)) }, turnCount: this.state.turnCount, metadata: {} } as unknown as GameState,
    );
    const applied = scratch.applyEffects([{ ...effect, variableId: resolvedId + effect.variableId.slice(rootKey.length) }]);
    if (!applied.length) return [];
    const oldValue = this.state.variables[PLAYERS_KEY] as VariableValue;
    const newValue = {
      ...sheets,
      seats: { ...sheets.seats, [seat.userId]: { ...current, v: { ...current.v, [resolvedId]: scratch.get(resolvedId)! } } },
    } as unknown as VariableValue;
    this.state = { ...this.state, variables: { ...this.state.variables, [PLAYERS_KEY]: newValue } };
    for (const listener of this.listeners) listener(PLAYERS_KEY, oldValue, newValue);
    return [{ variableId: PLAYERS_KEY, oldValue, newValue }];
  }

  private resolveVariable(idOrName: string): { variable: Variable; resolvedId: string } | null {
    const variable = this.variables.get(idOrName);
    if (variable) return { variable, resolvedId: idOrName };
    // Fallback: LLM may have used the display name instead of the ID
    const mappedId = this.nameToId.get(idOrName);
    if (mappedId) {
      const mapped = this.variables.get(mappedId);
      if (mapped) return { variable: mapped, resolvedId: mappedId };
    }
    return null;
  }

  /** Resolve an effect operand reference to its current value — by variable id,
   *  display name, or nested dot-path. Returns undefined if unresolved. */
  private resolveOperand(ref: string): VariableValue | undefined {
    if (!ref.includes(".")) {
      const resolved = this.resolveVariable(ref);
      if (resolved) return this.state.variables[resolved.resolvedId] as VariableValue | undefined;
    }
    return getByPath(this.state.variables, ref) as VariableValue | undefined;
  }

  private resolvePathEffect(effect: Effect): {
    rootId: string;
    applied: boolean;
    oldValue: VariableValue;
    newValue: VariableValue;
  } {
    // `a.list[0].hp` is the documented spelling; the walk below speaks dots.
    const variableId = effect.variableId.replace(/\[(\d+)\]/g, ".$1");
    const noop = (id: string) => ({ rootId: id, applied: false, oldValue: 0 as VariableValue, newValue: 0 as VariableValue });
    const dotIndex = variableId.indexOf(".");
    if (dotIndex === -1) return noop(effect.variableId);

    const rootId = variableId.substring(0, dotIndex);
    const path = variableId.substring(dotIndex + 1);
    const rootVar = this.variables.get(rootId);
    if (!rootVar || rootVar.type !== "json") return noop(effect.variableId);

    const rootValue = this.state.variables[rootId];
    if (typeof rootValue !== "object" || rootValue === null) return noop(rootId);

    // Navigate to parent and set the leaf
    const parts = path.split(".");
    // A path is AI-written text: never let it walk onto a prototype.
    if (parts.some((p) => p === "" || p === "__proto__" || p === "prototype" || p === "constructor")) return noop(rootId);

    // Deep clone the root value
    const cloned = JSON.parse(JSON.stringify(rootValue));
    const oldRoot = JSON.parse(JSON.stringify(rootValue));

    let current: Record<string, unknown> = cloned as Record<string, unknown>;
    for (let i = 0; i < parts.length - 1; i++) {
      const key = parts[i]!;
      if (current[key] === undefined || current[key] === null) {
        current[key] = {}; // auto-create intermediate objects
      } else if (typeof current[key] !== "object") {
        // The path runs through a scalar (`hp.max` while hp is 30). Building a
        // structure there would silently destroy the value — refuse instead.
        return noop(rootId);
      }
      current = current[key] as Record<string, unknown>;
    }

    const leafKey = parts[parts.length - 1]!;
    // A key the AI names for the first time (a new character, a new thread)
    // is created by the op that names it: merge starts the object, push starts
    // the list, add/subtract count from 0. An existing leaf of the wrong shape
    // is still left alone.
    const leafMissing = current[leafKey] === undefined || current[leafKey] === null;
    const isPlainObject = (v: unknown): v is Record<string, unknown> =>
      typeof v === "object" && v !== null && !Array.isArray(v);

    // Apply the operation to the leaf
    switch (effect.operation) {
      case "set":
        current[leafKey] = effect.value;
        break;
      case "add":
        if (leafMissing && typeof effect.value === "number") {
          current[leafKey] = effect.value;
        } else if (typeof current[leafKey] === "number" && typeof effect.value === "number") {
          current[leafKey] = (current[leafKey] as number) + effect.value;
        }
        break;
      case "subtract":
        if (leafMissing && typeof effect.value === "number") {
          current[leafKey] = -effect.value;
        } else if (typeof current[leafKey] === "number" && typeof effect.value === "number") {
          current[leafKey] = (current[leafKey] as number) - effect.value;
        }
        break;
      case "delete":
        if (Array.isArray(current)) {
          const idx = parseInt(leafKey);
          if (!isNaN(idx)) current.splice(idx, 1);
        } else {
          delete current[leafKey];
        }
        break;
      case "merge":
        if (leafMissing && isPlainObject(effect.value)) {
          current[leafKey] = JSON.parse(JSON.stringify(effect.value));
        } else if (typeof current[leafKey] === "object" && current[leafKey] !== null && typeof effect.value === "object" && effect.value !== null) {
          current[leafKey] = { ...(current[leafKey] as Record<string, unknown>), ...(effect.value as Record<string, unknown>) };
        }
        break;
      case "push":
        if (leafMissing) {
          current[leafKey] = [effect.value];
        } else if (Array.isArray(current[leafKey])) {
          current[leafKey] = [...(current[leafKey] as unknown[]), effect.value];
        }
        break;
      default:
        current[leafKey] = effect.value;
    }

    // Update the root variable
    this.state = {
      ...this.state,
      variables: { ...this.state.variables, [rootId]: cloned },
    };

    for (const listener of this.listeners) {
      listener(rootId, oldRoot as VariableValue, cloned as VariableValue);
    }

    return { rootId, applied: true, oldValue: oldRoot as VariableValue, newValue: cloned as VariableValue };
  }

  /**
   * Writes the engine refused. Drained by the caller (the message route) so a
   * refusal is logged rather than silent — silence is how one malformed
   * directive turned a card's entire inventory into the string
   * "delete 1, delete 0" and the player's items were gone for good.
   */
  private rejectedWrites: Array<{ variableId: string; value: VariableValue }> = [];

  drainRejectedWrites(): Array<{ variableId: string; value: VariableValue }> {
    const out = this.rejectedWrites;
    this.rejectedWrites = [];
    return out;
  }

  private blockedWrites: Array<{ variableId: string; reason: "once-true"; attemptedValue: VariableValue }> = [];

  /** Constraint refusals are distinct from malformed JSON and may come from
   * either AI writes or authored rules. Draining never changes game state. */
  drainBlockedWrites(): Array<{ variableId: string; reason: "once-true"; attemptedValue: VariableValue }> {
    const out = this.blockedWrites;
    this.blockedWrites = [];
    return out;
  }

  /**
   * A `json` variable currently holding a list/object must not be replaced
   * wholesale by a bare scalar: `[items: set delete 1, delete 0]` is a model
   * fumbling the delete syntax, not an instruction to store that text over the
   * whole array. A string that PARSES to a list/object is repaired rather than
   * refused — models quote their JSON often enough to be worth healing.
   *
   * Deliberately narrow: the guard only fires when the value being replaced is
   * itself a list/object, so a card that legitimately keeps a scalar in a json
   * variable keeps working, and every non-`set` operation (push/merge/delete)
   * already has its own shape check above.
   */
  private coerceJsonWrite(
    variable: Variable,
    oldValue: VariableValue | undefined,
    newValue: VariableValue
  ): { ok: true; value: VariableValue } | { ok: false } {
    if (variable.type !== "json") return { ok: true, value: newValue };
    if (typeof newValue === "object" && newValue !== null) return { ok: true, value: newValue };
    if (typeof oldValue !== "object" || oldValue === null) return { ok: true, value: newValue };

    if (typeof newValue === "string") {
      try {
        const parsed = JSON.parse(newValue) as VariableValue;
        if (typeof parsed === "object" && parsed !== null) return { ok: true, value: parsed };
      } catch {
        // Not JSON — fall through to the refusal below.
      }
    }

    this.rejectedWrites.push({ variableId: variable.id, value: newValue });
    return { ok: false };
  }

  private validateValue(
    variable: Variable,
    value: VariableValue
  ): VariableValue {
    if (variable.type === "boolean" && variable.onceTrue === true &&
        this.state.variables[variable.id] === true && value !== true) {
      this.blockedWrites.push({ variableId: variable.id, reason: "once-true", attemptedValue: value });
      return true;
    }
    if (variable.type === "json") return normalizeJsonContainer(value);
    if (variable.type === "number" && typeof value === "number") {
      let v = value;
      if (variable.min !== undefined) v = Math.max(variable.min, v);
      if (variable.max !== undefined) v = Math.min(variable.max, v);
      return v;
    }
    return value;
  }

  private normalizeState(state?: Partial<GameState>): GameState {
    const providedVariables = state?.variables ?? {};
    const knownVariables = Object.fromEntries(
      Object.entries(providedVariables).filter(([variableId]) =>
        // Keep declared variables, plus the `__lore_{slotId}` flags that the
        // frontend LoreButton/LoreSwitch/LoreGroup persist. They are NOT declared
        // in world.variables (so they never render into <game-state>, which only
        // iterates declared vars), but they ARE the source of truth for which
        // frontend lore slot is on — stripping them made the toggle reset itself
        // and the bound entry vanish from the prompt after a reply.
        this.variables.has(variableId) || variableId.startsWith("__lore_") || variableId === PLAYERS_KEY ||
          variableId === "yuminaPersonaPromptEnabled"
      )
    );

    const normalized: GameState = {
      worldId: this.worldId,
      variables: {
        ...this.defaultVariables,
        ...knownVariables,
      },
      turnCount:
        typeof state?.turnCount === "number" && Number.isFinite(state.turnCount)
          ? state.turnCount
          : 0,
      metadata: { ...(state?.metadata ?? {}) },
      ruleState: this.cloneRuleState(state?.ruleState),
    };

    for (const [id, variable] of this.variables) {
      if (variable.type === "json") {
        normalized.variables[id] = normalizeJsonContainer(normalized.variables[id]!);
      }
    }

    if ("activeCharacterId" in (state ?? {})) {
      normalized.activeCharacterId = state?.activeCharacterId;
    }

    // The chosen opening is a session fact (worldbook greeting-mode keys off it),
    // not a declared variable — preserve it across normalization like above.
    if ("activeGreetingId" in (state ?? {})) {
      normalized.activeGreetingId = state?.activeGreetingId;
    }

    return this.poisonSurvival ? settlePoisonState(normalized) : normalized;
  }

  private cloneRuleState(ruleState?: RuleRuntimeState): RuleRuntimeState {
    const safeRuleState = ruleState ?? createEmptyRuleState();

    return {
      disabledRules: [...(safeRuleState.disabledRules ?? [])],
      activeDirectives: (safeRuleState.activeDirectives ?? []).map(
        (directive) => ({ ...directive })
      ),
      cooldowns: { ...(safeRuleState.cooldowns ?? {}) },
      fireCounts: { ...(safeRuleState.fireCounts ?? {}) },
      prevVars: { ...(safeRuleState.prevVars ?? {}) },
      toggledEntries: { ...(safeRuleState.toggledEntries ?? {}) },
      toggledVariables: { ...(safeRuleState.toggledVariables ?? {}) },
      toggledWorldbooks: { ...(safeRuleState.toggledWorldbooks ?? {}) },
    };
  }
}

