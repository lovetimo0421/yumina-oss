/**
 * /.well-known/api-catalog (RFC 9727): one small file that tells an agent
 * which APIs this site has and where each one is described. Two entries:
 * the MCP server that reads and edits a creator's cards, and the AI API a
 * game calls for a character's lines. Neither has an OpenAPI description, so
 * each entry links the page that documents it (service-doc) and the OAuth
 * metadata an agent needs to sign in, and no service-desc.
 *
 * Pure, so it can be read in tests without the auth stack.
 */
export function apiCatalog(origin: string): { linkset: Array<Record<string, unknown>> } {
  const docs = "https://docs.yumina.io";
  const authServer = { href: `${origin}/.well-known/oauth-authorization-server`, type: "application/json" };
  return {
    linkset: [
      {
        anchor: `${origin}/mcp`,
        "service-doc": [
          { href: `${docs}/creator/connect-your-ai`, type: "text/html", title: "Connect your AI (MCP)" },
          { href: `${docs}/creator/connect-your-ai.md`, type: "text/markdown" },
        ],
        "service-meta": [{ href: `${origin}/.well-known/oauth-protected-resource/mcp`, type: "application/json" }, authServer],
        status: [{ href: `${origin}/health` }],
      },
      {
        anchor: `${origin}/api/ai/v1`,
        "service-doc": [
          { href: `${docs}/developers/http`, type: "text/html", title: "HTTP reference" },
          { href: `${docs}/developers/http.md`, type: "text/markdown" },
        ],
        "service-meta": [{ href: `${origin}/.well-known/oauth-protected-resource/api/ai/v1`, type: "application/json" }, authServer],
        status: [{ href: `${origin}/health` }],
      },
    ],
  };
}
