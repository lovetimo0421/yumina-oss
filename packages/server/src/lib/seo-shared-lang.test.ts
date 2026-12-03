import "../test/database-fixture.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { db } from "../db/index.js";
import { contentTranslations, forums, threads, user } from "../db/schema.js";
import { PUBLIC_ORIGIN } from "./env.js";
import { getMetaForPath, injectMeta, sharedLinkLang, sharedThreadLangs, sharedThreadView } from "./seo.js";

const zhThread = {
  title: "Yumina 第一届创作大赛 Yumina Jam 就要来啦！总奖池 $150,000",
  content: "比赛从 12 月开始，欢迎所有创作者参加。奖池一共 $150,000。",
  lang: "zh",
};
const translations = new Map([
  ["en", { title: "Yumina's first creator contest, Yumina Jam, is coming! $150,000 prize pool", content: "The contest starts in December. Every creator is welcome. $150,000 in prizes." }],
  ["ja", { title: null, content: "コンテストは12月に始まります。" }],
]);
const tw = (s: string) => `[繁]${s}`;

test("?lang= is read the way the app reads a UI language", () => {
  assert.deepEqual(sharedLinkLang("en"), { lang: "en", traditional: false });
  assert.deepEqual(sharedLinkLang("en-US"), { lang: "en", traditional: false });
  assert.deepEqual(sharedLinkLang("zh"), { lang: "zh", traditional: false });
  assert.deepEqual(sharedLinkLang("zh-Hant"), { lang: "zh", traditional: true });
  assert.deepEqual(sharedLinkLang("zh-TW"), { lang: "zh", traditional: true });
  assert.equal(sharedLinkLang("fr"), null, "a language the site does not translate into keeps the original");
  assert.equal(sharedLinkLang(""), null);
  assert.equal(sharedLinkLang(null), null);
});

test("only the translation rows a view can use are read", () => {
  assert.deepEqual(sharedThreadLangs("en", "zh"), ["en"]);
  assert.deepEqual(sharedThreadLangs("ko", "zh"), ["ko", "en"]);
  assert.deepEqual(sharedThreadLangs("zh-Hant", "zh"), [], "Traditional reads the Simplified original");
  assert.deepEqual(sharedThreadLangs("zh", "zh"), []);
  assert.deepEqual(sharedThreadLangs("fr", "zh"), []);
});

test("a shared thread shows the language the sharer read it in", () => {
  assert.equal(sharedThreadView(zhThread, "zh", translations, tw), undefined, "same language: the original as written");
  assert.equal(sharedThreadView(zhThread, null, translations, tw), undefined);
  assert.equal(sharedThreadView(zhThread, "fr", translations, tw), undefined);

  assert.deepEqual(sharedThreadView(zhThread, "en", translations, tw), { ...translations.get("en")!, lang: "en" });
  assert.deepEqual(sharedThreadView(zhThread, "ja", translations, tw), { title: zhThread.title, content: "コンテストは12月に始まります。", lang: "ja" }, "no translated title: the original title");
  assert.deepEqual(sharedThreadView(zhThread, "ko", translations, tw), { ...translations.get("en")!, lang: "en" }, "Korean falls back to English, as in the app");
  assert.equal(sharedThreadView(zhThread, "es", translations, tw), undefined, "no Spanish yet: the original");
  assert.deepEqual(sharedThreadView(zhThread, "zh-Hant", translations, tw), { title: tw(zhThread.title), content: tw(zhThread.content), lang: "zh-Hant" });

  const enThread = { ...zhThread, lang: "en" };
  const zhRow = new Map([["zh", { title: "简体标题", content: "简体正文" }]]);
  assert.deepEqual(sharedThreadView(enThread, "zh-Hant", zhRow, tw), { title: tw("简体标题"), content: tw("简体正文"), lang: "zh-Hant" });
  assert.equal(sharedThreadView(enThread, "ko", new Map(), tw), undefined, "Korean on an English thread: the English original");
  assert.equal(sharedThreadView(enThread, "en", zhRow, tw), undefined);
  assert.equal(sharedThreadView(zhThread, "en", new Map([["en", { title: "x", content: "" }]]), tw), undefined, "an empty translation of a real post is a failed one");
});

test("the Traditional conversion is the real one by default", () => {
  assert.equal(sharedThreadView({ ...zhThread, title: "头发", content: "软件" }, "zh-Hant", new Map())?.title, "頭髮");
});

test("a thread link with ?lang= previews in that language; the canonical address stays the plain one", async () => {
  const [author] = await db.insert(user).values({
    id: `seo-lang-${crypto.randomUUID()}`,
    name: "Yumina",
    email: `${crypto.randomUUID()}@test.local`,
    emailVerified: true,
  }).returning();
  const [forum] = await db.insert(forums).values({ slug: `news-${crypto.randomUUID()}`, name: "Announcements", description: "" }).returning();
  const [thread] = await db.insert(threads).values({
    forumId: forum!.id,
    authorId: author!.id,
    title: zhThread.title,
    content: zhThread.content,
    lang: "zh",
  }).returning();
  await db.insert(contentTranslations).values({
    sourceType: "thread",
    sourceId: thread!.id,
    targetLang: "en",
    translatedTitle: translations.get("en")!.title,
    translatedContent: translations.get("en")!.content,
  });
  const path = `/app/community/thread/${thread!.id}`;
  const plain = `${PUBLIC_ORIGIN}${path}`;
  const shell = `<html lang="en"><head><title>x</title><meta name="description" content="x" />\n<link rel="canonical" href="x" />\n<meta property="og:title" content="x" />\n<meta property="og:description" content="x" />\n<meta property="og:url" content="x" />\n</head><body><div id="root"></div></body></html>`;
  const og = (html: string) => /<meta property="og:title" content="([^"]*)" \/>/.exec(html)?.[1];

  const zh = await getMetaForPath(path, { lang: "zh" });
  assert.equal(zh.title, `${zhThread.title} - Announcements - Yumina Community`);
  assert.equal(zh.lang, "zh");

  const en = await getMetaForPath(path, { lang: "en" });
  assert.equal(en.title, `${translations.get("en")!.title} - Announcements - Yumina Community`);
  assert.match(en.description, /^The contest starts in December/);
  assert.equal(en.lang, "en");
  assert.equal(en.url, plain);
  const html = injectMeta(shell, en);
  assert.equal(og(html), `${translations.get("en")!.title} - Announcements - Yumina Community`);
  assert.match(html, new RegExp(`<link rel="canonical" href="${plain.replace(/[.?]/g, "\\$&")}" />`));
  assert.match(html, /<html lang="en"/);

  const none = await getMetaForPath(path);
  assert.equal(none.title, zh.title, "no ?lang=: the original");
  const missing = await getMetaForPath(path, { lang: "es" });
  assert.equal(missing.title, zh.title, "no translation yet: the original");
  const hant = await getMetaForPath(path, { lang: "zh-Hant" });
  assert.match(hant.title, /第一屆創作大賽/);
  assert.equal(hant.lang, "zh-Hant");
});
