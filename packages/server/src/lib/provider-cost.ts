/**
 * OpenRouter reports `usage.cost` as the total USD-denominated credit amount
 * charged to the account for a generation. Keep validation and conversion in
 * one place so every official OpenRouter model follows the same billing path.
 */
export function normalizeProviderCostUsd(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

/**
 * What a generation really cost, from an OpenRouter `usage` object. With a
 * provider key of ours attached in OpenRouter (BYOK, e.g. our own Google AI
 * Studio key for Gemini 4 since 2026-12-05), `usage.cost` is only
 * OpenRouter's BYOK fee, which is waived to 0, while the provider bills us the
 * inference directly; OpenRouter reports that as
 * `cost_details.upstream_inference_cost`. Billing from `usage.cost` alone
 * charged those replies nothing. The upstream part is only added for a BYOK
 * generation (or, when the flag is missing, a zero-cost one), so an ordinary
 * generation is never counted twice.
 */
export function openRouterUsageCostUsd(usage: unknown): number | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const u = usage as { cost?: unknown; is_byok?: unknown; cost_details?: { upstream_inference_cost?: unknown } | null };
  const cost = normalizeProviderCostUsd(u.cost);
  const upstream = normalizeProviderCostUsd(u.cost_details?.upstream_inference_cost);
  const byok = u.is_byok === true || (u.is_byok === undefined && cost === 0);
  if (!byok || upstream === undefined) return cost;
  return (cost ?? 0) + upstream;
}

/** $1 of provider cost equals 1,000 Yumina credits, rounded up to 0.1 credit. */
export function providerCostUsdToCredits(costUsd: number, multiplier = 1): number {
  return Math.ceil(costUsd * multiplier * 1000 * 10) / 10;
}
