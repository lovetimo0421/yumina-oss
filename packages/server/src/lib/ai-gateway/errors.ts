/**
 * Errors of the AI gateway (routes/ai-gateway.ts), answered the way OpenAI's
 * API answers them — `{ error: { message, type, code } }` — so an app can use
 * an OpenAI client library unchanged. 401/403 also carry the RFC 6750
 * `WWW-Authenticate: Bearer …` challenge.
 */
export type GatewayStatus = 400 | 401 | 402 | 403 | 404 | 409 | 413 | 415 | 429 | 500 | 502 | 503 | 504;

export class GatewayError extends Error {
  constructor(
    readonly status: GatewayStatus,
    readonly code: string,
    message: string,
    /** insufficient_scope: the scope the call needed. */
    readonly scope?: string,
  ) {
    super(message);
  }
}

export function openAiErrorType(status: GatewayStatus): string {
  switch (status) {
    case 401: return "authentication_error";
    case 402: return "insufficient_quota";
    case 403: return "permission_error";
    case 404: return "not_found_error";
    case 429: return "rate_limit_error";
    case 500: case 502: case 503: case 504: return "api_error";
    default: return "invalid_request_error";
  }
}

export function errorBody(error: GatewayError): { error: { message: string; type: string; code: string } } {
  return { error: { message: error.message, type: openAiErrorType(error.status), code: error.code } };
}

const quote = (value: string) => `"${value.replace(/[\\"]/g, "\\$&").replace(/[^\x20-\x7e]/g, "")}"`;

/**
 * The RFC 6750 §3 challenge, or null when the error is not about the token
 * (a 403 for a model above the player's plan is not a Bearer problem). Every
 * 401 gets one; a request without credentials gets the bare challenge.
 */
export function wwwAuthenticate(error: GatewayError, resourceMetadataUrl?: string): string | null {
  const scopeProblem = error.status === 403 && error.code === "insufficient_scope";
  if (error.status !== 401 && !scopeProblem) return null;
  const parts = [`realm="yumina"`];
  if (resourceMetadataUrl) parts.push(`resource_metadata=${quote(resourceMetadataUrl)}`);
  if (error.code !== "missing_token") {
    const code = scopeProblem ? "insufficient_scope" : error.code === "invalid_request" ? "invalid_request" : "invalid_token";
    parts.push(`error=${quote(code)}`, `error_description=${quote(error.message)}`);
  }
  if (error.scope) parts.push(`scope=${quote(error.scope)}`);
  return `Bearer ${parts.join(", ")}`;
}
