import { apiCatalog } from "../lib/api-catalog.js";
import { PUBLIC_ORIGIN } from "../lib/env.js";
import { Hono, type Context } from "hono";
import {
  McpServer,
  OAuthError,
  OAuthErrorCode,
  createMcpHandler,
  fromJsonSchema,
  originValidationResponse,
  requireBearerAuth,
  type AuthInfo,
  type ToolAnnotations,
} from "@modelcontextprotocol/server";
import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import { oauthProviderResourceClient } from "@better-auth/oauth-provider/resource-client";
import { and, eq } from "drizzle-orm";
import { db, readOwn } from "../db/index.js";
import { oauthClient, worlds } from "../db/schema.js";
import { verifyAccessToken, type TokenAuth } from "../lib/access-tokens.js";
import { ACCOUNT_OPS, runAccountOp } from "../lib/account-ops.js";
import { GAME_DEV_OPS, runGameDevOp } from "../lib/game-link/dev-ops.js";
import { hasConsent, noteAiCall } from "../lib/connected-ais.js";
import { auth } from "../lib/auth.js";
import { LEGACY_MCP_PATH, MCP_PATH, MCP_PATHS, MCP_SCOPE, mcpResourceMetadataUrl, mcpResourceUrl, type McpPath } from "../lib/mcp-oauth.js";
import { CARD_FREE_OPS, WORLD_OPS, runCardFreeOp, runWorldOp, worldOpKind } from "../lib/world-ops.js";
import { canEditWorldSql } from "../lib/world-collaborators.js";
import { STUDIO_OPS, runStudioOp, studioOpOffered, type StudioOpResult } from "../lib/mcp/studio-ops.js";
import { VIEW_META, VIEW_MIME, VIEW_TOOLS, VIEW_URI, viewHtml, viewResourceMeta } from "../lib/mcp/view.js";

/**
 * /api/agent/v1 — a card, for an AI that is not ours.
 *
 * A creator makes a token in the Studio (one card per token) and hands it to
 * Claude Code, Codex or Cursor. The token reaches exactly the tools the Studio
 * assistant uses (lib/world-ops.ts), as REST:
 *
 *   GET  /api/agent/v1            the card's directory + the tool list
 *   POST /api/agent/v1/tools/:op  run one op with a JSON body of arguments
 *
 * and as a remote MCP server, served by the official MCP SDK
 * (@modelcontextprotocol/server): Streamable HTTP, stateless, answering both
 * the current protocol and 2025-era clients that open with `initialize`:
 *
 *   claude mcp add --transport http yumina <origin>/mcp \
 *     --header "Authorization: Bearer ymn_…"
 *
 * The MCP endpoint also takes OAuth access tokens (lib/auth.ts oauthProvider):
 * a client given only the URL is challenged, signs the creator in, and works
 * on any of the creator's cards, naming one with `card_id` on each call.
 *
 * Mounted before the cookie-auth "/api/*" routers: a token is the only auth.
 */

type Env = { Variables: { tokenAuth: TokenAuth & { worldId: string } } };
export const agentApiRoutes = new Hono<Env>();

const STUDIO_NOTE =
  "Pictures, video, music, voices and 3D come from Yumina's workbench and are billed to the creator in mushies (1000 = US$1): list_models and list_media_tools show prices, get_balance shows what is left. " +
  "generate_images and generate_video answer a big spend with a quote first: tell the creator the price and run it only once they agree. After starting jobs, wait_jobs returns the results; the creator sees them appear in the chat.";

/** Both instruction sets: multiplayer games are buildable here, and where a creator takes a real gap. */
const MULTIPLAYER_AND_LIMITS =
  "Games friends play together (联机: party, board and card games, werewolf, PvP, realtime racing or shooting) are built in the card itself; the card's 联机 setting is 标准 (one shared story, no code) or 自定义 (the card's own game: a rules file the server judges for turn-based play, or a realtime rules file the server runs many times a second for realtime play; the setting names that file and the platform runs the room around it, so the card draws only the game). Which one: do things in the game keep moving by themselves while nobody presses anything? Yes is realtime. load_skill('multiplayer') before saying what can or can't be done. " +
  "When the creator wants something Yumina really cannot do yet: check first, say so plainly, offer the closest thing that works, and point them to the community's Feedback board (反馈建议), https://yumina.io/app/community/feedback, where the Yumina team reads requests. Never invent a workaround that only pretends to work, and never promise the team will add it. ";

const INSTRUCTIONS =
  "You are working on one Yumina card (an interactive-fiction game). Call get_world first, and load_skill('core') once before your first write: Yumina's rules for planning, writing and checking a card. " +
  "Entries are lore the AI reads; variables are the state; situations (worldbooks) are parts of the card that switch on, each with its own AI or none. " +
  "get_world's stickyNotes are the creator's sticky notes from the canvas, each with what it is stuck to: read them as the creator's own instructions about those parts. " +
  "A situation whose station.kind is 'custom', or a behavior with custom: true, is a slot the creator declared for you to implement in code; its sticky note says what, and get_world's customSlots says how. " +
  "Before writing interface parts, code or behaviors, load_skill('ui-doc') / load_skill('tsx') / load_skill('rules') (and tsx-3d for 3D, tsx-voice for a microphone or spoken lines); inspect existing picture assets with view_asset and check the rendered screen with screenshot_ui. " +
  "After a batch of writes, validate_world, then simulate_behaviors or playtest with a few player moves and read what changed. " +
  MULTIPLAYER_AND_LIMITS +
  "The creator sees every write appear in their open editor. Never publish; that stays with the creator. " +
  STUDIO_NOTE;

// A light per-token limit: an agent in a loop should not take the server with it.
const windowCounts = new Map<string, { at: number; n: number }>();
function overLimit(tokenId: string): boolean {
  const now = Date.now();
  const w = windowCounts.get(tokenId);
  if (!w || now - w.at > 60_000) { windowCounts.set(tokenId, { at: now, n: 1 }); return false; }
  w.n += 1;
  return w.n > 240;
}

agentApiRoutes.use("/*", async (c, next) => {
  // /mcp authenticates through the MCP SDK (the standard Bearer challenge).
  if (c.req.path.endsWith("/mcp")) return next();
  const found = await verifyAccessToken(c.req.header("authorization"));
  // This API works on one card; an account token is for /mcp.
  const auth = found?.worldId ? { ...found, worldId: found.worldId } : null;
  if (!auth) {
    return c.json({
      error: "A Yumina card token is required: Authorization: Bearer ymn_… — make one in the Studio (⋮ → Let an outside AI work on this card).",
    }, 401);
  }
  if (overLimit(auth.tokenId)) return c.json({ error: "Too many requests for this token; wait a minute." }, 429);
  c.set("tokenAuth", auth);
  await next();
});

const toolList = () => WORLD_OPS.map((t) => ({ name: t.function.name, description: t.function.description, inputSchema: t.function.parameters }));

agentApiRoutes.get("/", async (c) => {
  const auth = c.get("tokenAuth");
  const world = await runWorldOp({ userId: auth.userId, worldId: auth.worldId, name: "get_world", args: {}, actor: auth.name });
  return c.json({ instructions: INSTRUCTIONS, world: world.result ?? null, tools: toolList() });
});

agentApiRoutes.get("/tools", (c) => c.json({ tools: toolList() }));

agentApiRoutes.post("/tools/:op", async (c) => {
  const auth = c.get("tokenAuth");
  const body = await c.req.json().catch(() => ({}));
  const r = await runWorldOp({ userId: auth.userId, worldId: auth.worldId, name: c.req.param("op"), args: body, actor: auth.name });
  return c.json(r, r.ok ? 200 : 400);
});

// ── MCP (official SDK) ──

const ANNOTATIONS: Record<ReturnType<typeof worldOpKind>, ToolAnnotations> = {
  read: { readOnlyHint: true, openWorldHint: false },
  write: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  delete: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  run: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
};
const RESULT_CAP = 200_000;

/** Studio tools that only read (or only hand back a link): free, change nothing. */
const STUDIO_READS = new Set(["wait_jobs", "browse_library", "search_market", "install_bundle", "get_live_character", "list_live_characters", "live_character_parts"]);

/** A human title for every tool, on the tool and in its annotations (what MCP hosts and directories show). */
function titled(name: string, annotations: ToolAnnotations): { title: string; annotations: ToolAnnotations } {
  const words = name.split("_").join(" ").replace(/\bui\b/g, "UI");
  const title = words.charAt(0).toUpperCase() + words.slice(1);
  return { title, annotations: { ...annotations, title } };
}

const ACCOUNT_INSTRUCTIONS =
  "You are signed in as a Yumina creator; you can work on any of their cards (interactive-fiction games) and use Yumina's workbench. " +
  "If they are putting Yumina characters into a game or mod they develop (the developer console), use the game tools instead: get_game_guide first, then list_my_games, get_game_manifest / save_game_manifest, try_game_turn and get_game_turns; the game's own code lives in their repo. " +
  "For work on a card: call list_my_cards first and ask which card if it is not clear, or create_card (setting language) for a new one; then pass that id as card_id to every card tool, starting with get_world. " +
  "Making pictures, video, voices, live characters or sound needs no card (card_id is optional there: give it to file the results with that card; reusable workbench recipes live under list_recipes / use_recipe). " +
  "Before your first write in a conversation, load_skill('core') once: Yumina's rules for planning, writing and checking a card. " +
  "Entries are lore the AI reads; variables are the state; situations (worldbooks) are parts of the card that switch on, each with its own AI or none. " +
  "get_world's stickyNotes are the creator's sticky notes from the canvas, each with what it is stuck to: read them as the creator's own instructions about those parts. " +
  "A situation whose station.kind is 'custom', or a behavior with custom: true, is a slot the creator declared for you to implement in code; its sticky note says what, and get_world's customSlots says how. " +
  "Before writing interface parts, code or behaviors, load_skill('ui-doc') / load_skill('tsx') / load_skill('rules') (and tsx-3d for 3D, tsx-voice for a microphone or spoken lines); inspect existing picture assets with view_asset and check the rendered screen with screenshot_ui. " +
  "After a batch of writes, validate_world, then simulate_behaviors or playtest with a few player moves and read what changed. " +
  MULTIPLAYER_AND_LIMITS +
  "The creator sees every write appear in their open editor. Never publish; that stays with the creator. " +
  STUDIO_NOTE;

/** Who is calling: a card token (one card) or a signed-in creator (OAuth). */
type Caller =
  | { kind: "card"; card: TokenAuth & { worldId: string } }
  | { kind: "account"; userId: string; clientId: string; actor: string; limitKey: string };

const CARD_ID = { type: "string", description: "The card to work on: an id from list_my_cards or create_card." };

/** The same tool, with a card_id for account callers: required, or optional for a tool that works without a card. */
function withCardId(parameters: Record<string, unknown>, optional = false): Record<string, unknown> {
  const properties = { card_id: optional ? CARD_ID_OPTIONAL : CARD_ID, ...((parameters.properties as Record<string, unknown>) ?? {}) };
  const rest = ((parameters.required as string[]) ?? []).filter((r) => r !== "card_id");
  return { ...parameters, type: "object", properties, required: optional ? rest : ["card_id", ...rest] };
}
const CARD_ID_OPTIONAL = { type: "string", description: "Optional: a card of the creator's (list_my_cards) to file the result with. Leave out to work without a card." };

async function ownsCard(userId: string, worldId: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(worldId)) return false;
  const [row] = await (await readOwn(userId)).select({ id: worlds.id }).from(worlds).where(and(eq(worlds.id, worldId), canEditWorldSql(userId))).limit(1);
  return !!row;
}

function toolResult(r: { ok: boolean; result?: unknown; error?: string; image?: { data: string; mimeType: string }; images?: Array<{ data: string; mimeType: string }>; view?: Record<string, unknown> }) {
  const text = r.ok ? (typeof r.result === "string" ? r.result : JSON.stringify(r.result, null, 1)) : (r.error ?? "Failed");
  const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> =
    [{ type: "text", text: text.length > RESULT_CAP ? text.slice(0, RESULT_CAP) + "\n…(truncated)" : text }];
  if (r.ok && r.image) content.push({ type: "image", data: r.image.data, mimeType: r.image.mimeType });
  if (r.ok && r.images?.length) {
    for (const img of r.images) content.push({ type: "image", data: img.data, mimeType: img.mimeType });
  }
  // structuredContent is what the in-chat view (lib/mcp/view.ts) draws. Some clients (Claude Code) give the AI
  // only structuredContent when there is one, so it carries the whole result too, with the view's fields on top.
  const whole = r.result && typeof r.result === "object" && !Array.isArray(r.result) ? r.result as Record<string, unknown> : { result: r.result };
  return { content, isError: !r.ok, ...(r.ok && r.view ? { structuredContent: { ...whole, ...r.view } } : {}) };
}

type OpOut = { ok: boolean; result?: unknown; error?: string; image?: { data: string; mimeType: string }; images?: Array<{ data: string; mimeType: string }> };

/** What the in-chat view draws for a card op's result (generate_image's pictures, a playtest's turns). */
function withView(name: string, r: OpOut): OpOut & { view?: Record<string, unknown> } {
  if (!r.ok || !r.result || typeof r.result !== "object") return r;
  const res = r.result as Record<string, unknown>;
  if (name === "generate_image") {
    const assets = Array.isArray(res.assets) ? res.assets as { assetId: string; ref: string; url: string }[] : [];
    const items = assets.length ? [{ id: String(res.jobId ?? "image"), kind: "image", status: "succeeded",
      results: assets.map((a) => ({ ...a, mimeType: "image/*" })) }] : [];
    return { ...r, view: { view: "gallery", title: "new", items, pending: res.pending && res.jobId ? [res.jobId] : [] } };
  }
  if (name === "run_media_tool" && typeof res.jobId === "string") {
    return { ...r, view: { view: "gallery", title: "new", items: [], pending: [res.jobId] } };
  }
  if (name === "playtest") {
    return { ...r, view: { view: "playtest", sessionId: res.sessionId, turns: Array.isArray(res.turns) ? res.turns : [] } };
  }
  return r;
}

const schemaOf = (parameters: unknown) => fromJsonSchema(parameters as Parameters<typeof fromJsonSchema>[0]);

/** A fresh MCP server per request (stateless), bound to the caller. */
function buildServer(caller: Caller): McpServer {
  const account = caller.kind === "account";
  const server = new McpServer({ name: "yumina", version: "1.0.0" }, { instructions: account ? ACCOUNT_INSTRUCTIONS : INSTRUCTIONS });
  const meta = (name: string) => (VIEW_TOOLS.has(name) ? { _meta: VIEW_META } : {});
  server.registerResource("Yumina studio view", VIEW_URI,
    { mimeType: VIEW_MIME, description: "Pictures, videos, prices to confirm, balance and playtests, drawn in the chat.", _meta: viewResourceMeta() },
    async () => ({ contents: [{ uri: VIEW_URI, mimeType: VIEW_MIME, text: viewHtml(), _meta: viewResourceMeta() }] }));
  const ownerId = caller.kind === "card" ? caller.card.userId : caller.userId;
  for (const tool of STUDIO_OPS) {
    const name = tool.function.name;
    if (!studioOpOffered(name)) continue;
    const takesCard = "card_id" in (((tool.function.parameters as { properties?: Record<string, unknown> }).properties) ?? {});
    server.registerTool(name, {
      ...titled(name, STUDIO_READS.has(name) || /^(get_|list_)/.test(name) ? ANNOTATIONS.read : ANNOTATIONS.run),
      description: tool.function.description,
      inputSchema: schemaOf(tool.function.parameters),
      ...meta(name),
    }, async (args) => {
      const input = { ...((args ?? {}) as Record<string, unknown>) };
      if (caller.kind === "card") {
        // A card token works on its own card: what it makes is filed with that card.
        if (typeof input.card_id === "string" && input.card_id && input.card_id !== caller.card.worldId) return toolResult({ ok: false, error: "This token works on one card only." });
        if (takesCard) input.card_id = caller.card.worldId;
      } else {
        noteAiCall(caller.userId, caller.clientId, name);
        if (typeof input.card_id === "string" && input.card_id && !(await ownsCard(caller.userId, input.card_id))) return toolResult({ ok: false, error: "Card not found." });
      }
      const r: StudioOpResult = await runStudioOp({ userId: ownerId, name, input });
      return toolResult(r);
    });
  }
  if (account) {
    for (const tool of ACCOUNT_OPS) {
      const name = tool.function.name;
      const ann = name === "list_my_cards"
        ? ANNOTATIONS.read
        : name === "delete_draft_card"
          ? ANNOTATIONS.delete
          : { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
      server.registerTool(name, {
        ...titled(name, ann),
        description: tool.function.description,
        inputSchema: schemaOf(tool.function.parameters),
      }, async (args) => {
        noteAiCall(caller.userId, caller.clientId, name);
        return toolResult(await runAccountOp({ userId: caller.userId, name, input: (args ?? {}) as Record<string, unknown> }));
      });
    }
  }
  if (account) {
    for (const tool of GAME_DEV_OPS) {
      const name = tool.function.name;
      const reads = name === "get_game_guide" || name === "list_my_games" || name === "get_game_manifest" || name === "get_game_turns";
      server.registerTool(name, {
        description: tool.function.description,
        inputSchema: schemaOf(tool.function.parameters),
        annotations: reads ? ANNOTATIONS.read : name === "try_game_turn" ? ANNOTATIONS.run : ANNOTATIONS.write,
      }, async (args) => {
        noteAiCall(caller.userId, caller.clientId, name);
        return toolResult(await runGameDevOp({ userId: caller.userId, name, input: (args ?? {}) as Record<string, unknown> }));
      });
    }
  }
  for (const tool of WORLD_OPS) {
    const name = tool.function.name;
    const cardFree = CARD_FREE_OPS.has(name);
    server.registerTool(name, {
      ...titled(name, ANNOTATIONS[worldOpKind(name)]),
      description: tool.function.description,
      inputSchema: schemaOf(account ? withCardId(tool.function.parameters as Record<string, unknown>, cardFree) : tool.function.parameters),
      ...meta(name),
    }, async (args) => {
      const input = { ...((args ?? {}) as Record<string, unknown>) };
      if (caller.kind === "card") {
        return toolResult(withView(name, await runWorldOp({ userId: caller.card.userId, worldId: caller.card.worldId, name, args: input, actor: caller.card.name })));
      }
      noteAiCall(caller.userId, caller.clientId, name);
      const worldId = typeof input.card_id === "string" ? input.card_id : "";
      delete input.card_id;
      if (!worldId) {
        if (cardFree) return toolResult(withView(name, await runCardFreeOp({ userId: caller.userId, name, args: input })));
        return toolResult({ ok: false, error: "Pass card_id: call list_my_cards to find it." });
      }
      return toolResult(withView(name, await runWorldOp({ userId: caller.userId, worldId, name, args: input, actor: caller.actor })));
    });
  }
  return server;
}

const mcpHandler = createMcpHandler(({ authInfo }) => buildServer(authInfo?.extra?.caller as Caller), { responseMode: "json" });

// Given our auth instance, the resource client finds the issuer and JWKS
// itself; its parameter type is the generic Auth, which our configured
// instance's narrower options don't satisfy structurally.
const resourceClient = oauthProviderResourceClient(auth as unknown as Parameters<typeof oauthProviderResourceClient>[0] & object).getActions();
const clientNames = new Map<string, string>();

// Our own signing keys (Better Auth jwt plugin, /api/auth/jwks), read from
// this process rather than through the public domain; jose caches the set.
const LOCAL_JWKS_URL = `http://127.0.0.1:${process.env.PORT ?? 3000}/api/auth/jwks`;

/** The name a signed-in AI registered with ("Claude", "Codex"…), for the editor. */
async function clientName(clientId: string | undefined): Promise<string> {
  if (!clientId) return "AI";
  const known = clientNames.get(clientId);
  if (known) return known;
  const [row] = await db.select({ name: oauthClient.name }).from(oauthClient).where(eq(oauthClient.clientId, clientId)).limit(1);
  const name = row?.name?.trim() || "AI";
  clientNames.set(clientId, name);
  return name;
}

// Two kinds of bearer: a card token (ymn_…, never expires on its own — the SDK
// wants an expiry, so each request gets a short one) or an OAuth access token
// issued by our authorization server for this resource.
// One gate per address (/mcp, and the first /api/agent/v1/mcp): each names its
// own resource in the challenge. A token minted for either address is good at both.
const bearerGate = (path: McpPath) => requireBearerAuth({
  resourceMetadataUrl: mcpResourceMetadataUrl(path),
  verifier: {
    async verifyAccessToken(token: string): Promise<AuthInfo> {
      if (token.startsWith("ymn_")) {
        const card = await verifyAccessToken(`Bearer ${token}`);
        if (!card) throw new OAuthError(OAuthErrorCode.InvalidToken, "This card token was revoked or never existed.");
        // An account token (no card) works as a signed-in AI does.
        const caller: Caller = card.worldId
          ? { kind: "card", card: { ...card, worldId: card.worldId } }
          : { kind: "account", userId: card.userId, clientId: `token:${card.tokenId}`, actor: card.name, limitKey: `token:${card.tokenId}` };
        return { token, clientId: card.tokenId, scopes: [], expiresAt: Math.floor(Date.now() / 1000) + 3600, extra: { caller } };
      }
      let payload: Awaited<ReturnType<typeof resourceClient.verifyAccessToken>>;
      try {
        payload = await resourceClient.verifyAccessToken(token, { verifyOptions: { audience: MCP_PATHS.map((p) => mcpResourceUrl(p)) }, scopes: [MCP_SCOPE], jwksUrl: LOCAL_JWKS_URL });
      } catch (error) {
        console.warn("[agent-api] OAuth token rejected:", error instanceof Error ? error.message : error);
        throw new OAuthError(OAuthErrorCode.InvalidToken, "Sign in to Yumina again.");
      }
      const userId = typeof payload.sub === "string" ? payload.sub : "";
      if (!userId) throw new OAuthError(OAuthErrorCode.InvalidToken, "This token is not for a Yumina account.");
      const clientId = typeof payload.azp === "string" ? payload.azp : typeof payload.client_id === "string" ? payload.client_id : undefined;
      // A creator who disconnected this AI ends its access now, not at expiry.
      if (!clientId || !(await hasConsent(userId, clientId))) {
        throw new OAuthError(OAuthErrorCode.InvalidToken, "This AI was disconnected from Yumina; sign in again to reconnect.");
      }
      const caller: Caller = { kind: "account", userId, clientId, actor: await clientName(clientId), limitKey: `oauth:${userId}:${clientId}` };
      const scopes = typeof payload.scope === "string" ? payload.scope.split(" ") : [];
      return { token, clientId: clientId ?? "unknown", scopes, expiresAt: typeof payload.exp === "number" ? payload.exp : undefined, resource: new URL(mcpResourceUrl(path)), extra: { caller } };
    },
  },
});

/**
 * Discovery documents an MCP client reads after the 401 challenge, mounted at
 * the site root (RFC 9728 / RFC 8414 path insertion): what the MCP resource
 * is and which authorization server issues its tokens, and that server's own
 * metadata (Better Auth serves it under /api/auth; clients look at the root).
 */
export const mcpDiscoveryRoutes = new Hono();
for (const path of MCP_PATHS) {
  mcpDiscoveryRoutes.get(`/.well-known/oauth-protected-resource${path}`, async (c) =>
    c.json(await resourceClient.getProtectedResourceMetadata({ resource: mcpResourceUrl(path), scopes_supported: [MCP_SCOPE, "offline_access"] }, { silenceWarnings: { oidcScopes: true } })),
  );
}
const authServerMetadata = oauthProviderAuthServerMetadata(auth);
const openIdMetadata = oauthProviderOpenIdConfigMetadata(auth);
// The issuer is the site origin, so clients ask at the root; the /api/auth
// insertion form is there too for clients that start from the auth base URL.
// Open registration takes public clients only (PKCE, no secret): the plugin
// refuses a confidential client that registers without a session. Its metadata
// still lists the secret methods, so a client that reads it (Claude) registers
// as confidential and gets a 401 — say what registration actually accepts.
async function publicClientsOnly(c: Context, res: Response): Promise<Response> {
  if (!res.ok) return res;
  const body = (await res.json()) as Record<string, unknown>;
  return c.json({ ...body, token_endpoint_auth_methods_supported: ["none"] });
}
for (const path of ["/.well-known/oauth-authorization-server", "/.well-known/oauth-authorization-server/api/auth"]) {
  mcpDiscoveryRoutes.get(path, async (c) => publicClientsOnly(c, await authServerMetadata(c.req.raw)));
}
// RFC 9727: which APIs live here and where each is documented.
mcpDiscoveryRoutes.get("/.well-known/api-catalog", (c) => {
  c.header("Cache-Control", "public, max-age=3600");
  c.header("Link", `<${PUBLIC_ORIGIN}/.well-known/api-catalog>; rel="api-catalog"`);
  return c.body(JSON.stringify(apiCatalog(PUBLIC_ORIGIN)), 200, { "Content-Type": "application/linkset+json" });
});
for (const path of ["/.well-known/openid-configuration", "/.well-known/openid-configuration/api/auth"]) {
  mcpDiscoveryRoutes.get(path, async (c) => publicClientsOnly(c, await openIdMetadata(c.req.raw)));
}

// A browser page may call only from our own sites; non-browser clients send no Origin.
const ALLOWED_ORIGINS = ["yumina.io", "www.yumina.io", "localhost", "127.0.0.1"];

const gates = { [MCP_PATH]: bearerGate(MCP_PATH), [LEGACY_MCP_PATH]: bearerGate(LEGACY_MCP_PATH) } as Record<McpPath, ReturnType<typeof bearerGate>>;

async function serveMcp(c: Context, path: McpPath): Promise<Response> {
  const rejected = originValidationResponse(c.req.raw, ALLOWED_ORIGINS);
  if (rejected) return rejected;
  const auth = await gates[path](c.req.raw);
  // Not `instanceof Response`: @hono/node-server swaps the global Response
  // class, so the SDK's challenge fails that check.
  if (!("token" in auth)) return auth;
  const caller = auth.extra?.caller as Caller;
  if (overLimit(caller.kind === "card" ? caller.card.tokenId : caller.limitKey)) {
    return c.json({ error: "Too many requests; wait a minute." }, 429);
  }
  return mcpHandler.fetch(c.req.raw, { authInfo: auth });
}

agentApiRoutes.all("/mcp", (c) => serveMcp(c, LEGACY_MCP_PATH));
mcpDiscoveryRoutes.all(MCP_PATH, (c) => serveMcp(c, MCP_PATH));
