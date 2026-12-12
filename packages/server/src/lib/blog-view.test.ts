import assert from "node:assert/strict";
import test from "node:test";
import { blogViewEvent, parseBlogView } from "./blog-view.js";

const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1";

test("a blog view keeps the path, the linking host and the utm source", () => {
  assert.deepEqual(
    parseBlogView({ p: "/blog/why-does-ai-forget", r: "https://www.google.com/", q: "?utm_source=chatgpt.com&x=1" }, UA, "yumina.io"),
    { path: "/blog/why-does-ai-forget", slug: "why-does-ai-forget", lang: "en", referrerHost: "google.com", utmSource: "chatgpt.com" },
  );
  assert.deepEqual(parseBlogView({ p: "/blog/", r: "", q: "" }, UA, "yumina.io"), { path: "/blog", slug: null, lang: "en", referrerHost: null, utmSource: null });
});

test("a translated page is counted under its own address and language", () => {
  assert.deepEqual(
    parseBlogView({ p: "/blog/es/why-does-ai-forget", r: "https://www.google.com.mx/", q: "" }, UA, "yumina.io"),
    { path: "/blog/es/why-does-ai-forget", slug: "why-does-ai-forget", lang: "es", referrerHost: "google.com.mx", utmSource: null },
  );
  assert.deepEqual(parseBlogView({ p: "/blog/es", r: "", q: "" }, UA, "yumina.io"), { path: "/blog/es", slug: null, lang: "es", referrerHost: null, utmSource: null });
});

test("our own pages are not a source, and junk is refused", () => {
  assert.equal(parseBlogView({ p: "/blog/a", r: "https://yumina.io/blog", q: "" }, UA, "yumina.io")?.referrerHost, null);
  assert.equal(parseBlogView({ p: "/app/hub", r: "", q: "" }, UA, "yumina.io"), null);
  assert.equal(parseBlogView({ p: "/blog/a/b", r: "", q: "" }, UA, "yumina.io"), null);
  assert.equal(parseBlogView({ p: "/blog/a", r: "", q: "" }, "Googlebot/2.1", "yumina.io"), null);
  assert.equal(parseBlogView({ p: "/blog/a", r: "", q: "" }, undefined, "yumina.io"), null);
  assert.equal(parseBlogView({ p: "/blog/a", r: "", q: "?utm_source=<script>" }, UA, "yumina.io")?.utmSource, null);
  assert.equal(parseBlogView(null, UA, "yumina.io"), null);
});

test("each view is its own anonymous event with no person profile", () => {
  const view = parseBlogView({ p: "/blog/a", r: "", q: "" }, UA, "yumina.io")!;
  const a = blogViewEvent(view);
  const b = blogViewEvent(view);
  assert.notEqual(a.distinctId, b.distinctId);
  assert.equal(a.event, "blog_view");
  assert.equal(a.properties.$process_person_profile, false);
});
