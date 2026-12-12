/** Guard-only provider selection, stored in the existing nullable model column.
 * Untagged IDs retain legacy account-provider routing. Never send tags to an LLM. */
export const DEFAULT_STATE_GUARD_MODEL = "official::google/gemini-3.1-flash-lite";
export const FREE_STATE_GUARD_MODEL = "official::openrouter/free";

/** A model on the player's own computer is never Yumina's: the picker lists
 * those above the Yumina tab, so a pick there used to be saved as official and
 * every save was refused (feedback thread bfa1fcbf). */
const ownModel = (model: string) => model.startsWith("local/");

export function parseStateGuardModel(selection: string | null | undefined): { model: string | null; provider?: "official" | "private" } {
  const match = /^(official|private)::(.+)$/.exec(selection ?? "");
  if (!match) return { model: selection ?? null };
  const model = match[2]!;
  return { provider: ownModel(model) ? "private" : match[1] as "official" | "private", model };
}

export function stateGuardModelSelection(model: string, provider: "official" | "private"): string {
  return `${ownModel(model) ? "private" : provider}::${model}`;
}
