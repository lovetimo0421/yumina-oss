import assert from "node:assert/strict";
import { test } from "node:test";
import { apiCatalog } from "./api-catalog.js";

test("the API catalog lists the MCP server and the AI API, each with docs and sign-in metadata", () => {
  const { linkset } = apiCatalog("https://yumina.io");
  assert.deepEqual(linkset.map((e) => e.anchor), ["https://yumina.io/mcp", "https://yumina.io/api/ai/v1"]);
  for (const entry of linkset) {
    const docs = entry["service-doc"] as Array<{ href: string }>;
    assert.ok(docs.length >= 1 && docs.every((d) => d.href.startsWith("https://docs.yumina.io/")), String(entry.anchor));
    const meta = entry["service-meta"] as Array<{ href: string }>;
    assert.ok(meta.some((m) => m.href.includes("/.well-known/oauth-protected-resource/")), String(entry.anchor));
    assert.ok(meta.some((m) => m.href.endsWith("/.well-known/oauth-authorization-server")), String(entry.anchor));
    // No OpenAPI description exists; the catalog must not claim one.
    assert.equal(entry["service-desc"], undefined);
  }
});
