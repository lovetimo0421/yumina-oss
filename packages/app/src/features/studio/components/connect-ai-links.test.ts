import assert from "node:assert/strict";
import test from "node:test";
import { appForClient } from "./ai-app-logos";
import { kiroLink, serverUrlConfig, vscodeLink } from "./connect-ai-links";

const mcpUrl = "https://yumina.io/mcp";

test("a signed-in AI is named by the client name its app registers with", () => {
  assert.equal(appForClient("Google Antigravity"), "antigravity");
  assert.equal(appForClient("Visual Studio Code"), "vscode");
  assert.equal(appForClient("Visual Studio Code - Insiders"), "vscode");
  assert.equal(appForClient("Gemini CLI"), "geminiCli");
  assert.equal(appForClient("gemini-cli"), "geminiCli");
  assert.equal(appForClient("Grok"), "grok");
  assert.equal(appForClient("Kiro"), "kiro");
  assert.equal(appForClient("Windsurf"), "windsurf");
  assert.equal(appForClient("Devin Desktop"), "windsurf");
  assert.equal(appForClient("Codeium"), "windsurf", "Codeium is not Codex");
  assert.equal(appForClient("Perplexity"), "perplexity");
  assert.equal(appForClient("Le Chat"), "lechat");
  assert.equal(appForClient("Mistral AI"), "lechat");
  // The ones that were there before keep their names.
  assert.equal(appForClient("Claude"), "claude");
  assert.equal(appForClient("Claude Code (yumina)"), "claudeCode");
  assert.equal(appForClient("Codex"), "codex");
  assert.equal(appForClient("Gemini"), null, "plain Gemini is neither Gemini CLI nor Antigravity");
  assert.equal(appForClient("OpenCode"), null);
});

test("VS Code's link carries the whole server entry after the question mark", () => {
  const link = vscodeLink(mcpUrl);
  assert.ok(link.startsWith("vscode:mcp/install?"));
  assert.deepEqual(JSON.parse(decodeURIComponent(link.slice("vscode:mcp/install?".length))), { name: "yumina", type: "http", url: mcpUrl });
});

test("Kiro's link names the server and carries its config", () => {
  const link = new URL(kiroLink(mcpUrl));
  assert.equal(link.origin + link.pathname, "https://kiro.dev/launch/mcp/add");
  assert.equal(link.searchParams.get("name"), "yumina");
  assert.deepEqual(JSON.parse(link.searchParams.get("config")!), { url: mcpUrl });
});

test("Antigravity and Windsurf get the address under serverUrl", () => {
  assert.deepEqual(JSON.parse(serverUrlConfig(mcpUrl)), { mcpServers: { yumina: { serverUrl: mcpUrl } } });
});
