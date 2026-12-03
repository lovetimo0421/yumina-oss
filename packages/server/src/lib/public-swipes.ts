/** Validation evidence, the model's saved thinking and the care check's verdict
 *  belong to the session owner, not public replays. */
export function publicSwipes<T extends { stateValidation?: unknown; generationState?: unknown; variableAudit?: unknown; thought?: unknown; care?: unknown }>(swipes: T[] | null): Omit<T, "stateValidation" | "generationState" | "variableAudit" | "thought" | "care">[] {
  return (swipes ?? []).map(({ stateValidation: _audit, generationState: _baseline, variableAudit: _variables, thought: _thought, care: _care, ...swipe }) => swipe);
}
