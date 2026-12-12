import test from "node:test";
import assert from "node:assert/strict";
import { edgeTtlSeconds, publicAssetCacheControl, publicAssetEdgeCacheControl } from "./public-asset-cache.js";

const purge = { CLOUDFLARE_ZONE_ID: "z", CLOUDFLARE_PURGE_TOKEN: "t" };

test("the edge keeps a file longer only when purge on delete is configured", () => {
  assert.equal(edgeTtlSeconds({}), 300);
  assert.equal(edgeTtlSeconds({ CDN_EDGE_TTL_SECONDS: "3600" }), 300, "a lifetime without purge would outlive a deletion");
  assert.equal(edgeTtlSeconds({ ...purge }), 300, "purge alone changes nothing until a lifetime is chosen");
  assert.equal(edgeTtlSeconds({ ...purge, CDN_EDGE_TTL_SECONDS: "3600" }), 3600);
  assert.equal(edgeTtlSeconds({ CLOUDFLARE_ZONE_ID: "z", CDN_EDGE_TTL_SECONDS: "3600" }), 300, "half a purge configuration is none");
});

test("a lifetime that is not a whole number above five minutes is ignored, and it is capped at 30 days", () => {
  for (const bad of ["", "abc", "120", "300", "3600.5", "-1"]) assert.equal(edgeTtlSeconds({ ...purge, CDN_EDGE_TTL_SECONDS: bad }), 300, bad);
  assert.equal(edgeTtlSeconds({ ...purge, CDN_EDGE_TTL_SECONDS: "99999999" }), 30 * 86400);
});

test("the browser's rule and immutable files do not change with the edge lifetime", () => {
  const saved = { ...process.env };
  try {
    Object.assign(process.env, purge, { CDN_EDGE_TTL_SECONDS: "3600" });
    assert.equal(publicAssetEdgeCacheControl("users/u1/a.png"), "public, max-age=3600");
    assert.equal(publicAssetCacheControl("users/u1/a.png"), "public, max-age=300, stale-while-revalidate=86400");
    const tts = `tts/${"a".repeat(64)}.mp3`;
    assert.equal(publicAssetEdgeCacheControl(tts), "public, max-age=31536000, immutable");
    delete process.env.CDN_EDGE_TTL_SECONDS;
    assert.equal(publicAssetEdgeCacheControl("users/u1/a.png"), "public, max-age=300, must-revalidate");
  } finally {
    for (const key of ["CLOUDFLARE_ZONE_ID", "CLOUDFLARE_PURGE_TOKEN", "CDN_EDGE_TTL_SECONDS"]) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
  }
});
