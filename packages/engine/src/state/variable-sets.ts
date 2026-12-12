/**
 * Variables in named sets.
 *
 * A card may group its variables ("Tavern stats", "Cellar gear") by declaring
 * `variableSets` and giving a variable a `setId`. A set is a name for a group:
 * it changes nothing about when a variable is in play, whether it is kept
 * between sessions or who may write it. What it buys is that the group can be
 * named in one word, so an AI can be shown "Tavern stats" instead of a list of
 * ids that goes stale when a variable is added.
 *
 * A card with no sets is one ungrouped list, as it always was.
 */
import type { Variable, VariableSet, WorldDefinition } from "../types/index.js";

type SetWorld = Partial<Pick<WorldDefinition, "variables" | "variableSets">>;

/** The variables grouped in one set, in the order the card declares them. Empty for a set that is not on the card. */
export function variablesOfSet(world: SetWorld, setId: string): Variable[] {
  if (!(world.variableSets ?? []).some((set) => set.id === setId)) return [];
  return (world.variables ?? []).filter((variable) => variable.setId === setId);
}

/** The set a variable is grouped in, or `undefined`: no `setId`, or one that names a set the card does not have. */
export function setOfVariable(world: SetWorld, variableId: string): VariableSet | undefined {
  const setId = (world.variables ?? []).find((variable) => variable.id === variableId)?.setId;
  return setId === undefined ? undefined : (world.variableSets ?? []).find((set) => set.id === setId);
}

/**
 * A list that names variables, sets or both, as the variable ids it stands for.
 *
 * Each name is a variable's id, or a set's id, which becomes every variable in
 * that set, in place and in the card's own order. A variable's id wins over a
 * set of the same spelling. A name that is neither is kept as it is, so a
 * reader that skips unknown ids still skips it. A variable named twice, or
 * reached twice, is listed once, where it first appears.
 */
export function expandVariableRefs(world: SetWorld, refs: readonly string[] | undefined): string[] {
  if (!refs?.length) return [];
  const variables = world.variables ?? [];
  const sets = world.variableSets ?? [];
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (id: string) => { if (!seen.has(id)) { seen.add(id); out.push(id); } };
  for (const ref of refs) {
    if (variables.some((variable) => variable.id === ref) || !sets.some((set) => set.id === ref)) add(ref);
    else for (const variable of variables) if (variable.setId === ref) add(variable.id);
  }
  return out;
}
