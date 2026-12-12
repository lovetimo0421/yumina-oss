import type { MiddlewareHandler } from "hono";
import { createHmac, timingSafeEqual } from "node:crypto";
import { Agent, fetch as undiciFetch } from "undici";

/**
 * The Studio assistant runs in its own service (Railway `studio-agent`, the same
 * image with YUMINA_PROCESS_ROLE=studio-agent). On 2026-12-08 the assistant's
 * scan of one 2.6MB card froze every website replica in turn, because the
 * assistant's work ran on the same main thread as everyone's pages and chats.
 * Now the website only forwards these requests: it holds an idle socket while
 * the assistant works, so whatever the assistant does, the website keeps serving.
 *
 * The forwarded request is the browser's own (method, path, query, cookies,
 * body, the edge's address headers): the assistant service runs the same app and
 * answers exactly as this process would have. It has no public domain, only the
 * private network; every request carries a relay key derived from the auth
 * secret, so the address headers it trusts can only come from here (other
 * services on the private network, such as the game rooms, do not have it).
 */

const RELAY_HEADER = "x-yumina-relay";

export function relayKey(secret: string): string {
  return createHmac("sha256", secret).update("studio-agent-relay").digest("hex");
}

// A signed-in AI's token (Claude, ChatGPT…) is checked against our signing keys,
// and the process doing the check reads them from itself over loopback
// (LOCAL_JWKS_URL in routes/agent-api.ts). That read is not a relayed request and
// carries no relay key; refusing it rejected every signed-in AI (2026-12-08).
// The keys are public: the website serves the same document to anyone.
const SIGNING_KEYS_PATH = "/api/auth/jwks";

/** On the assistant service: anything but the health check and the public signing keys must come through the website's relay. */
export function requireRelayKey(secret: string): MiddlewareHandler {
  const expected = Buffer.from(relayKey(secret));
  return async (c, next) => {
    if (c.req.path === "/health") return next();
    if (c.req.method === "GET" && c.req.path === SIGNING_KEYS_PATH) return next();
    const got = Buffer.from(c.req.header(RELAY_HEADER) ?? "");
    if (got.length !== expected.length || !timingSafeEqual(got, expected)) return c.json({ error: "Not found" }, 404);
    return next();
  };
}
export function isStudioAgentPath(path: string): boolean {
  // All of the Studio editor's own API (the assistant, rule checks, snapshot
  // diffs, rollbacks: the work that reads whole cards), the assistant API for
  // outside AIs, and MCP. Card saves and play stay on the website.
  return /^\/api\/studio(?:\/|$)/.test(path)
    || /^\/api\/agent\/v1(?:\/|$)/.test(path)
    || path === "/mcp" || path.startsWith("/mcp/");
}

// Hop-by-hop headers belong to one connection, not the request.
const HOP = ["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer", "host", "content-length"];

// An assistant run streams for many minutes, and a few answers come only after
// long work: no time limit on the private hop. The browser going away aborts it.
const relay = new Agent({ headersTimeout: 0, bodyTimeout: 0 });
const relayFetch = ((url: string, init: RequestInit) =>
  undiciFetch(url, { ...(init as object), dispatcher: relay } as never)) as unknown as typeof fetch;

export function studioAgentProxy(target: string, secret: string, fetchImpl: typeof fetch = relayFetch): MiddlewareHandler {
  const base = target.replace(/\/+$/, "");
  const key = relayKey(secret);
  return async (c, next) => {
    if (!isStudioAgentPath(c.req.path)) return next();
    const incoming = new URL(c.req.url);
    const headers = new Headers(c.req.raw.headers);
    for (const name of HOP) headers.delete(name);
    headers.set("x-forwarded-host", incoming.host);
    headers.set("x-forwarded-proto", c.req.header("x-forwarded-proto") ?? incoming.protocol.replace(":", ""));
    // fetch would unzip a compressed answer but keep its Content-Encoding; ask for it plain.
    // Compression happens once, on the website's own way out.
    headers.set("accept-encoding", "identity");
    headers.set(RELAY_HEADER, key);
    const hasBody = c.req.method !== "GET" && c.req.method !== "HEAD";
    let upstream: Response;
    try {
      upstream = await fetchImpl(`${base}${incoming.pathname}${incoming.search}`, {
        method: c.req.method,
        headers,
        body: hasBody ? c.req.raw.body : undefined,
        redirect: "manual",
        signal: c.req.raw.signal,
        ...(hasBody ? { duplex: "half" } : {}),
      } as RequestInit);
    } catch (error) {
      if (c.req.raw.signal.aborted) return c.body(null, 499 as never);
      console.error(`[studio-agent] ${c.req.method} ${c.req.path} unreachable:`, error instanceof Error ? error.message : error);
      return c.json({ error: "The assistant is restarting. Try again in a minute.", code: "ASSISTANT_UNAVAILABLE" }, 503);
    }
    const out = new Headers(upstream.headers);
    for (const name of [...HOP, "content-encoding"]) out.delete(name);
    return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
  };
}
