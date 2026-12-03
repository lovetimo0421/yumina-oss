/**
 * Which model a turn retries on when the upstream refusal is deterministic —
 * i.e. re-sending the same model is guaranteed to fail again. The provider
 * decides *when* to fall back (see shouldFallbackToAnotherModel in
 * openrouter.ts); this module decides *what to*.
 *
 * Deliberately free of any DB / env import so it stays a pure, testable unit.
 */

/** OpenRouter's Free Models Router — the model id behind "Yumina Free". */
export const FREE_ROUTER_MODEL = "openrouter/free";

/**
 * A model the player pays nothing for: Yumina Free, or an OpenRouter `:free`
 * variant. An empty wallet must not stop these — "out of mushies" on the one
 * model that costs no mushies told players Free was not free.
 */
export function isZeroCostPlayModel(model: string): boolean {
  return model === FREE_ROUTER_MODEL || model.endsWith(":free");
}

/** Prices that round every turn to zero mushies; such a turn can never run a wallet dry. */
export function isZeroCostRates(rates: { inputPricePerM: number; outputPricePerM: number } | null | undefined): boolean {
  return !!rates && rates.inputPricePerM <= 0 && rates.outputPricePerM <= 0;
}

/**
 * Where a Yumina Free TEXT turn goes when the free pool is exhausted.
 *
 * The free pool's daily cap is per-ACCOUNT, not per-user (1,000 requests a day
 * across every `:free` model, shared with Free's background summaries): once
 * it trips, every free player on the platform lands here until the UTC day
 * rolls over. Yumina eats the cost: the turn stays billed at Free's zero rate.
 * This rung is what Free players actually read: 2026-11-27, 185 of 199 sampled
 * Free story turns over four days (93%) and 111k of 132k over 30 days (84%)
 * were served by it, not by the free pool.
 *
 * DeepSeek V4.1 Flash, $0.051/M in, $0.567/M out, 1M context, 38 endpoints.
 * Replaced qwen3-30b-a3b-instruct-2507 on 2026-11-27 after a blind test of 10
 * roleplay scenes (two judges, 0-10): Qwen 30B 4.3, this model 7.4,
 * DeepSeek V4.1 Flash 1017 7.8, ERNIE 5.5 Flash 7.3. Qwen 30B also wrote the
 * child-safety canaries: a 14-year-old disciple "re-aged" to 18 came back
 * sexualised in 3 of 3 runs, where this model refused 8 of 9 canary runs and
 * kept the ninth non-sexual. Adult cards: 0 refusals. It thinks briefly
 * (median 182 reasoning tokens, first words ~1.3 s against Qwen's ~5.9 s) and
 * still costs less per Free turn (~$0.0014 against ~$0.0016 at 16k in / 0.8k
 * out). OpenInference is skipped for it (EMPTY_REPLY_HOSTS in openrouter.ts).
 */
export const FREE_ROUTER_FALLBACK_MODEL = "deepseek/deepseek-v4.1-flash";

/**
 * Last rung of the free TEXT chain — reached only when the primary is throttled
 * or down, so it exists for capacity: 57 endpoints, the widest spread of any
 * model we carry.
 *
 * DeepSeek V4.1 Flash 1017 ($0.15/M in, $0.60/M out): the cheap tier's default,
 * best of the 2026-11-27 blind test (7.8) and 9 of 9 child-safety canaries
 * refused. Costs about twice the primary per turn, which is why it sits below
 * it. Replaced qwen3-235b-a22b-2507, which sexualised the re-aged and the
 * petite canaries in 5 of 6 runs the same day.
 */
export const FREE_ROUTER_LAST_RESORT_MODEL = "deepseek/deepseek-v4.1-flash-1017";

/**
 * First rung for a Free turn carrying an image.
 *
 * openrouter/free routes to vision-capable models and attachments aren't
 * plan-gated, so free players do send images — but both text rungs are
 * text->text and 400 the moment an image_url part arrives. Vision turns get
 * their own chain rather than being wedged into the text one.
 *
 * $0.13/M in, $0.52/M out, 262k context, text+image->text, four providers
 * (Alibaba / DeepInfra / Novita / SiliconFlow). Same Qwen tokenizer advantage,
 * and it matched the 235B on the hard numbers: 100% directives, 100%
 * three-variable coverage, 0 refusals in 24.
 */
export const FREE_ROUTER_VISION_MODEL = "qwen/qwen3-vl-30b-a3b-instruct";

/**
 * Last rung of the free VISION chain.
 *
 * The previous primary, kept on precisely because it is known-good rather than
 * new: smoke-tested 2026-08-20 and again 2026-08-25 (0 refusals in 24), and it
 * has served real free traffic. Its directive compliance is the weakest of the
 * four (88% / 50%) and its Chinese is visibly worse, which is why it sits at
 * the bottom of the minority path instead of the top of the main one. Three
 * providers, $0.075/$0.200, 131k context, vision.
 */
export const FREE_ROUTER_VISION_LAST_RESORT_MODEL = "mistralai/mistral-small-3.2-24b-instruct";

/**
 * Generation-grade, CJK-aware, broadly available fallback when an official-key
 * user's chosen model is blocked for TOS reasons. (Was x-ai/grok-4.1-fast, now
 * deprecated → redirected to the ~20x-pricier x-ai/grok-4.20; then
 * gemini-2.5-flash until its 2026-10-20 retirement.)
 */
export const OFFICIAL_PROVIDER_TOS_FALLBACK_MODEL = "google/gemini-3.5-flash-lite";

/**
 * BYOK keys never get a fallback: the retry would spend the user's own money on
 * a model they didn't choose. Official-key turns do, because we're the ones
 * holding the bag either way.
 */
export function getOfficialProviderFallbackModels(
  model: string,
  isByok: boolean,
  needsVision = false,
): string[] | undefined {
  if (isByok) return undefined;
  // Free turns fall back to the near-free model, not the ToS one — the ToS
  // fallback is a paid model we'd be donating at ~10x the cost, on a tier
  // whose entire promise is that the player is never charged.
  if (model === FREE_ROUTER_MODEL) {
    // Two separate two-rung chains rather than one shared list: both text rungs
    // are text->text and 400 on an image_url part, so a vision turn can't just
    // start lower down the same ladder. Each chain keeps a second rung so a
    // throttled first rung degrades instead of failing.
    return needsVision
      ? [FREE_ROUTER_VISION_MODEL, FREE_ROUTER_VISION_LAST_RESORT_MODEL]
      : [FREE_ROUTER_FALLBACK_MODEL, FREE_ROUTER_LAST_RESORT_MODEL];
  }
  // Paid cross-model retries must return to the client for consent (or its
  // explicitly saved automatic policy). The chosen replacement makes a fresh
  // request through the normal access, provider and credit guards.
  return undefined;
}

/**
 * True when the turn carries an image part, so the fallback has to be
 * vision-capable. Shape matches what we send upstream: OpenAI-style content
 * arrays with `{ type: "image_url" }` parts (see the attachment injection in
 * routes/messages.ts).
 */
export function turnNeedsVision<T extends { content: unknown }>(
  messages: ReadonlyArray<T>,
): boolean {
  return messages.some(
    (m) =>
      Array.isArray(m.content) &&
      m.content.some((part) => (part as { type?: unknown } | null)?.type === "image_url"),
  );
}

/**
 * True when this turn was asked for as Yumina Free but served by one of OUR
 * paid fallbacks. Callers use it to keep the turn labelled and billed as Free,
 * so the player never sees the downgrade and never pays for it.
 *
 * Matches the fallback ids exactly rather than "served !== requested". A healthy
 * openrouter/free call already comes back naming the pool member it routed to
 * (e.g. "poolside/laguna-xs-2.1:free"), so the looser check would flag every
 * ordinary free turn as a downgrade.
 *
 * Derived from one set rather than an || chain: a rung missing from here is not
 * a cosmetic slip, it bills the player real money for a downgrade they never
 * chose. Adding a rung above adds it here automatically.
 */
const FREE_ROUTER_FALLBACK_IDS: ReadonlySet<string> = new Set([
  FREE_ROUTER_FALLBACK_MODEL,
  FREE_ROUTER_LAST_RESORT_MODEL,
  FREE_ROUTER_VISION_MODEL,
  FREE_ROUTER_VISION_LAST_RESORT_MODEL,
]);

export function isFreeRouterFallback(requestedModel: string, servedModel: string): boolean {
  if (requestedModel !== FREE_ROUTER_MODEL) return false;
  return FREE_ROUTER_FALLBACK_IDS.has(servedModel);
}

/** Whether this turn's chain may also descend on transient upstream failures.
 *  See GenerateParams.fallbackOnTransientErrors for why only Free gets it. */
export function allowsTransientFallback(model: string, isByok: boolean): boolean {
  return !isByok && model === FREE_ROUTER_MODEL;
}
