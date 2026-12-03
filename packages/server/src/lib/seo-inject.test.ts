import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { injectContent, injectMeta, type PageMeta } from "./seo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const shell = fs.readFileSync(path.resolve(here, "../../../app/index.html"), "utf8");

// "$1", "$2", "$&", "$`", "$'" and "$15" are special in a String.replace
// replacement string. User text must land in the page exactly as written.
const TITLE = "Yumina 第一届创作大赛 Yumina Jam 就要来啦！总奖池 $150,000 $1 $& $` $' $$";
const DESCRIPTION = "Prize pool $150,000; $2 and $& and $' stay as typed.";

function attr(html: string, selector: RegExp): string | undefined {
  return selector.exec(html)?.[1];
}

test("dollar signs in a title or description are inserted literally, never read as backreferences", () => {
  const meta: PageMeta = {
    title: TITLE,
    description: DESCRIPTION,
    url: "https://yumina.io/app/community/thread/6b406541-f243-49c1-8ce7-b01301f9e9b3",
    image: "https://cdn.yumina.io/a$1b.png",
    imageAlt: "alt $& $1",
    noindex: true,
    alternates: [
      { lang: "en", url: "https://yumina.io/x?$1" },
      { lang: "zh", url: "https://yumina.io/y?$&" },
    ],
    jsonLd: { name: "$150,000 $&" },
  };
  const html = injectMeta(shell, meta);

  const escapedTitle = TITLE.replace(/&/g, "&amp;");
  const escapedDescription = DESCRIPTION.replace(/&/g, "&amp;");
  assert.equal(attr(html, /<title>([^<]*)<\/title>/), escapedTitle);
  assert.equal(attr(html, /<meta property="og:title" content="([^"]*)" \/>/), escapedTitle);
  assert.equal(attr(html, /<meta name="twitter:title" content="([^"]*)" \/>/), escapedTitle);
  assert.equal(attr(html, /<meta name="description" content="([^"]*)" \/>/), escapedDescription);
  assert.equal(attr(html, /<meta property="og:description" content="([^"]*)" \/>/), escapedDescription);
  assert.equal(attr(html, /<meta name="twitter:description" content="([^"]*)" \/>/), escapedDescription);
  assert.equal(attr(html, /<meta property="og:image" content="([^"]*)" \/>/), "https://cdn.yumina.io/a$1b.png");
  assert.equal(attr(html, /<meta property="og:image:alt" content="([^"]*)" \/>/), "alt $&amp; $1");
  assert.match(html, /hreflang="en" href="https:\/\/yumina\.io\/x\?\$1"/);
  assert.match(html, /hreflang="zh" href="https:\/\/yumina\.io\/y\?\$&amp;"/);
  assert.ok(html.includes(`<script type="application/ld+json">{"name":"$150,000 $&"}</script>`));

  // The bug this guards: "$1" pulled the regex's own capture back in, so the
  // preview read `总奖池<meta property="…`. No tag may hold another tag's text.
  for (const [, content] of html.matchAll(/<meta [^>]*content="([^"]*)"/g)) {
    assert.doesNotMatch(content!, /<meta|<title|content=/);
  }
  // Every tag the shell had is still there exactly once.
  for (const tag of ["og:title", "og:description", "og:url", "og:image", "twitter:title", "twitter:description"]) {
    assert.equal(html.split(`"${tag}"`).length - 1, 1, tag);
  }
});

test("a page's content is inserted literally too", () => {
  const html = injectContent(`<html><body><div id="root"></div></body></html>`, "<p>$150,000 $& $1</p>");
  assert.equal(html, `<html><body><div id="root"><p>$150,000 $& $1</p></div></body></html>`);
});
