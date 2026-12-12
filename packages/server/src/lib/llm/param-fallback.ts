/**
 * Reactive parameter stripper for OpenAI-compatible chat-completions endpoints.
 *
 * Different upstream models reject different sampling parameters with HTTP 400
 * (OpenAI o-series rejects `max_tokens`; xAI's `grok-*-reasoning` rejects
 * `presence_penalty`; etc). Hardcoding every (provider × model) combination
 * is hopeless — there are too many proxies and the models keep changing.
 *
 * Instead we send the full request once. If it 400s with a recognizable
 * "this model doesn't take parameter X" error, we strip X and retry exactly
 * once. The original error is returned if the retry also fails or if the
 * error doesn't match any known pattern.
 */

/** Patterns that quote the offending parameter name. Order matters — more
 *  specific patterns first. We accept either snake_case (what we send) or
 *  camelCase (what some upstreams echo back, e.g. xAI returns
 *  "parameter presencePenalty"). */
const PATTERNS: RegExp[] = [
  /Unsupported parameter:?\s*['"`]?([a-zA-Z][a-zA-Z0-9_]*)['"`]?/i,
  /does not support parameter\s+['"`]?([a-zA-Z][a-zA-Z0-9_]*)['"`]?/i,
  /parameter\s+['"`]?([a-zA-Z][a-zA-Z0-9_]*)['"`]?\s+is not supported/i,
  /unrecognized request argument supplied:\s*([a-zA-Z][a-zA-Z0-9_]*)/i,
  /['"`]?([a-zA-Z][a-zA-Z0-9_]*)['"`]?\s+is not a valid parameter/i,
  /invalid parameter:?\s*['"`]?([a-zA-Z][a-zA-Z0-9_]*)['"`]?/i,
];

/** Convert camelCase (presencePenalty) to snake_case (presence_penalty). */
function toSnakeCase(s: string): string {
  return s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

/**
 * Parse the offending parameter name out of an upstream error body.
 * Returns the snake_case form (the name we actually emit) so the caller can
 * `delete body[name]` directly.
 */
export function parseUnsupportedParam(errorText: string): string | null {
  if (!errorText) return null;
  for (const re of PATTERNS) {
    const m = re.exec(errorText);
    if (m && m[1]) {
      const raw = m[1];
      // Skip false positives like quoted error labels ("error", "type", etc.)
      const reserved = new Set(["error", "message", "type", "code", "param", "true", "false", "null"]);
      if (reserved.has(raw.toLowerCase())) continue;
      return toSnakeCase(raw);
    }
  }
  return null;
}

/** Google (Gemini's OpenAI-compatible endpoint) refuses every unknown field at
 *  once, one line each: `Invalid JSON payload received. Unknown name
 *  "frequency_penalty": Cannot find field.` Inside the error body the quotes
 *  arrive JSON-escaped. */
const UNKNOWN_NAME = /Unknown name\s+\\?["'`]([a-zA-Z][a-zA-Z0-9_]*)\\?["'`]/gi;

/**
 * Every parameter an upstream error names as unsupported, snake_case, without
 * repeats. Google lists all the fields it refuses in one error, so dropping
 * only the first would spend the single retry and fail on the next one.
 */
export function parseUnsupportedParams(errorText: string): string[] {
  if (!errorText) return [];
  const names = new Set<string>();
  for (const m of errorText.matchAll(UNKNOWN_NAME)) names.add(toSnakeCase(m[1]!));
  const single = parseUnsupportedParam(errorText);
  if (single) names.add(single);
  return [...names];
}

/** Strip every named parameter the body carries; null when it carries none of them. */
export function stripParamsFromBody(
  body: Record<string, unknown>,
  paramNames: string[],
): Record<string, unknown> | null {
  const present = paramNames.filter((name) => name in body);
  if (present.length === 0) return null;
  const next = { ...body };
  for (const name of present) delete next[name];
  return next;
}

/**
 * Strip a known-rejected parameter from a body, preserving stream/messages/etc.
 * Returns null if the param wasn't present (so we don't loop on the same error).
 */
export function stripParamFromBody(
  body: Record<string, unknown>,
  paramName: string,
): Record<string, unknown> | null {
  if (!(paramName in body)) return null;
  const next = { ...body };
  delete next[paramName];
  return next;
}

/**
 * Heuristic: is this model name likely a "reasoning" model that rejects the
 * usual sampling params (temperature/top_p/penalty controls)? Used for the
 * proactive pre-strip path on the Custom provider, which can't know the
 * upstream's model conventions.
 *
 * The downstream reactive retry catches anything we miss — false negatives
 * here are recoverable.
 */
export function looksLikeReasoningModel(modelId: string): boolean {
  const id = modelId.toLowerCase();
  return (
    /(^|\/)o[1-9]/.test(id) ||
    id.includes("gpt-5") ||
    id.includes("reasoning") ||
    id.includes("thinking") ||
    id.includes("-r1") ||
    id.endsWith("-r1") ||
    id.includes("deepseek-r")
  );
}
