/**
 * The links and snippets that add Yumina's MCP address to each AI app, kept
 * apart from the dialog so they can be checked without a browser.
 */

export const claudeLink = (mcpUrl: string) =>
  `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Yumina&connectorUrl=${encodeURIComponent(mcpUrl)}`;

export const cursorLink = (mcpUrl: string) =>
  `cursor://anysphere.cursor-deeplink/mcp/install?name=yumina&config=${encodeURIComponent(btoa(JSON.stringify({ url: mcpUrl })))}`;

/** VS Code's own install link: the whole server entry, JSON, after the `?`. */
export const vscodeLink = (mcpUrl: string) =>
  `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: "yumina", type: "http", url: mcpUrl }))}`;

/** An https link that kiro.dev hands on to the Kiro app, which asks before it saves. */
export const kiroLink = (mcpUrl: string) =>
  `https://kiro.dev/launch/mcp/add?name=yumina&config=${encodeURIComponent(JSON.stringify({ url: mcpUrl }))}`;

/** The mcp_config.json entry Antigravity and Windsurf read. `serverUrl` is the key both take for a remote server. */
export const serverUrlConfig = (mcpUrl: string) =>
  JSON.stringify({ mcpServers: { yumina: { serverUrl: mcpUrl } } }, null, 2);
