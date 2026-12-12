#!/usr/bin/env node
/**
 * Edition boundary check.
 *
 * The open-source export deletes the hosted-only parts of the app (hub,
 * community, billing, social...). Everything that survives must still
 * typecheck, so no core file may import from a hosted path. The allowed
 * exceptions are the seam files `src/edition/slots.tsx` (UI) and
 * `src/edition/slots.state.ts` (stores), which the export swaps for their
 * `.local` twins.
 *
 * Usage: node scripts/check-edition-boundary.mjs [--json]
 * Exit 1 with the list of offending imports when the boundary is crossed.
 */
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { dirname, join, relative, resolve, sep, posix } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, "..", "src");

/**
 * Hosted-only paths, relative to `src/`, POSIX separators. A directory entry
 * (trailing slash) covers everything below it; a file entry matches the file
 * with any extension (`stores/credits` covers credits.ts and credits.test.ts).
 * Keep this list in sync with the export manifest (oss/manifest.json).
 */
export const HOSTED_DIRS = [
  "features/invite-race/",
  "features/halloween/",
  "features/thanksgiving/",
  "features/admin/",
  "features/community/",
  "features/dm/",
  "features/hub/",
  "features/discover-preview/",
  "features/bundles/",
  "features/achievements/",
  "features/notifications/",
  "features/plans/",
  "features/quests/",
  "features/cosmetics/",
  "features/referrals/",
  "features/creator/",
  "features/krew/",
  "features/friends/",
  "features/reviews/",
  "features/profile/",
  "features/pvz/",
  // platform image generation (credit-metered, /api/generation/*)
  "features/generation/",
  // 提示词广场 (community prompt packs)
  "features/prompt-hub/",
  // the share season promo (hosted event)
  "features/share-season/",
  // Games that run Yumina characters: the game directory, a game's page and the developer console.
  "features/developer/",
  "features/mods/",
  "features/jam/",
];

export const HOSTED_FILES = [
  "routes/app/invite-race",
  "routes/app/thanksgiving",
  // Games that run Yumina characters (the game directory, a game's page, the developer console).
  "routes/app/mods.index",
  "routes/app/mods.$gameId",
  "routes/app/mods.$gameId_.pack",
  "routes/app/developer",
  "routes/app/jam",
  // The economy's shop and its old Yume address, and its server calls (features/quests/economy).
  "routes/app/shop",
  "routes/app/yume",
  "lib/economy-api",
  "lib/yume-api",
  // Creator clubs' server calls (features/creator/use-club.ts).
  "lib/club-api",
  // Cosmetics' server calls (features/cosmetics).
  "lib/cosmetics-api",
  // Public world and creator addresses (/@user, /@user/name-id) render the hub.
  "routes/$handle",
  "routes/$handle_.$world",
  // components + routes that only serve hosted features
  "components/account-wallet",
  // Studio card for hosted media tools
  "features/studio/components/media-tool-proposal-card",
  // the illustration LoRA picker and its model window (hosted LoRA training)
  "features/editor/components/illustration-lora-field",
  "features/editor/components/lora-window",
  // the 画风 window (base model + art-style LoRA) every illustration entry opens, and chat's host for it
  "features/editor/components/style-window",
  "features/chat/style-lora-picker",
  // the live character (动态立绘) picker on a character entry, and her pop-out window for streaming apps
  "features/editor/components/entry-live-character-field",
  "routes/live.$assetId",
  "components/review-replies",
  "components/daily-check-in-card",
  "components/daily-supply-row",
  "components/invite-code-panel",
  "components/invite-modal",
  "components/referral-reward-notice",
  "routes/settings",
  "types/i18next.hosted",
  "types/i18next.hosted.d",
  // stores
  "stores/community",
  "stores/dm",
  "stores/hub",
  "stores/hub-filter-logic",
  "stores/hub-search",
  "stores/hub-locale",
  "stores/notifications",
  "stores/notification-delete-action",
  "stores/favorites",
  "stores/favorites-sync",
  "stores/credits",
  "stores/bundles",
  "stores/follows",
  "stores/check-ins",
  "stores/quests",
  "stores/dm-conversation-list",
  "stores/dm-conversation-state",
  "stores/invite-modal",
  "stores/studio-credit-recovery",
  "stores/prompt-packs",
  // 提示词广场 layout route (exact file; /app/prompts/unrestrict is not hosted-only)
  "routes/app/prompts",
  // components
  "components/credit-indicator",
  "components/notification-bell",
  "components/notification-bell-navigation",
  "components/content-level-switcher",
  "components/account-wallet",
  "components/daily-check-in-card",
  "components/invite-code-panel",
  "components/invite-modal",
  "components/invite-share-link",
  "components/qualified-referral-card",
  "components/referral-reward-notice",
  "components/review-replies",
  "components/social-event-promo",
  "components/wallet-composition",
  // routes (public)
  "routes/notifications",
  "routes/invite.$code",
  "routes/revenue",
  "routes/creator",
  // A club's set-up page, in the creator panel (features/creator/club-setup-page).
  "routes/creator_.club",
  "routes/content",
  "routes/content.$worldId",
  "routes/krew",
  "routes/krew_.$",
  "routes/pvz-models",
  // creator-host settings page (creator.yumina.io), not the in-app settings
  "routes/settings",
  // the Studio "AI generation" section moved to features/generation; kept so a
  // stray file at the old path is still treated as hosted
  "features/editor/sections/generation",
  "features/editor/components/share-module-button",
];

/**
 * Tests that live in core directories but exercise hosted behaviour (wallet
 * recovery, hub return state, PvZ picker...). The export drops them with the
 * features they cover, so they may import hosted modules.
 *
 * This list is no longer required for new tests: `checkBoundary()` treats any
 * `*.test.*` file that imports a hosted module as hosted, which is exactly what
 * the export does (it prunes tests whose imports no longer resolve). Entries
 * here remain for tests that reach hosted code only indirectly.
 */
export const HOSTED_TEST_FILES = [
  "lib/story-return.test",
  "lib/account-state-races.test",
  "features/chat/model-browser-private.test",
  "features/studio/panels/ai-chat-credit-recovery.test",
  "stores/chat-model-fallback.test",
  // drives the folder-binding store through the generation test harness
  "stores/folder-bindings.test",
];

/** Generated by the router plugin; the export regenerates it from the surviving route files. */
const GENERATED_FILES = new Set(["routeTree.gen.ts"]);

/** Route files under src/routes/app matching these prefixes are hosted. */
export const HOSTED_ROUTE_PREFIXES = [
  "routes/app/hub",
  // World tag pages open Discover with the tag selected.
  "routes/app/tag",
  // Genre addresses (yumina.io/ai-rpg, ...) open Discover the same way.
  "routes/ai-rpg",
  "routes/ai-roleplay",
  "routes/ai-text-adventure",
  "routes/ai-games",
  "routes/ai-chat",
  "routes/multiplayer-ai-games",
  "routes/ai-visual-novel",
  "routes/ai-story-games",
  "routes/ai-dungeon-master",
  "routes/ai-simulator",
  "routes/ai-dating-sim",
  "routes/ai-isekai",
  "routes/ai-fanfiction",
  "routes/ai-romance",
  "routes/ai-anime-roleplay",
  "routes/ai-fantasy-rpg",
  "routes/ai-mystery-games",
  "routes/ai-horror-games",
  "routes/ai-kpop",
  "routes/ai-otome-games",
  "routes/app/community",
  "routes/app/messages",
  "routes/app/users.$userId",
  // `/app/profile` itself (profile + profile.index) is core: it renders the
  // ProfileRoot slot. Only the nested hosted pages are listed here.
  "routes/app/profile.achievements",
  "routes/app/profile.appearance",
  "routes/app/profile.ai",
  "routes/app/profile.followers",
  "routes/app/profile.following",
  "routes/app/profile.game-achievements",
  "routes/app/profile.history",
  "routes/app/profile.invite-code",
  "routes/app/profile.reviews",
  "routes/app/plans",
  "routes/app/partner",
  "routes/app/quests",
  "routes/app/admin",
  "routes/app/creator",
  // Creator clubs: a club's page and the payments page.
  "routes/app/clubs",
  "routes/app/bundles",
  "routes/app/dev.feedback",
  "routes/app/generate",
  "routes/app/prompts.index",
  "routes/app/prompts.$packId",
  "routes/app/prompts.upload",
];

/** i18n namespaces the export drops (per language). */
export const HOSTED_LOCALE_NAMESPACES = [
  "admin",
  "hub",
  "community",
  "plans",
  "creator",
  "achievements",
  "prompthub",
];

/**
 * The seam: the only core files allowed to import hosted code. Two halves so
 * stores/lib never load React UI (slots.state.ts) — the export replaces each
 * with its `.local` twin.
 */
const SEAM_FILES = new Set(["edition/slots.tsx", "edition/slots.state.ts"]);

const EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".json", ".css"];

function toPosix(p) {
  return p.split(sep).join(posix.sep);
}

/** Drop the file extension only; `stores/credits.test.ts` -> `stores/credits.test`. */
function stripExt(p) {
  return p.replace(/\.(tsx?|jsx?|mjs|json|css)$/, "");
}

/** Is `rel` (posix, relative to src, with or without extension) hosted? */
export function isHostedPath(rel) {
  const bare = stripExt(rel);
  // A test sits next to the module it covers and goes wherever that goes.
  const source = bare.replace(/\.test$/, "");
  for (const dir of HOSTED_DIRS) {
    if (rel.startsWith(dir) || source + "/" === dir || source === dir.slice(0, -1)) return true;
  }
  for (const file of HOSTED_FILES) {
    if (source === file) return true;
  }
  if (HOSTED_TEST_FILES.includes(bare)) return true;
  for (const prefix of HOSTED_ROUTE_PREFIXES) {
    if (source === prefix || source.startsWith(prefix + ".") || source.startsWith(prefix + "/")) {
      return true;
    }
  }
  const locale = /^locales\/[^/]+\/([^/]+)\.json$/.exec(rel);
  if (locale && HOSTED_LOCALE_NAMESPACES.includes(locale[1])) return true;
  return false;
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (entry === "node_modules") continue;
      walk(full, out);
    } else if (/\.(tsx?|jsx?|mjs)$/.test(entry) && !entry.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
}

/** Collect every static/dynamic import specifier in a source file. */
function importSpecifiers(source) {
  const specs = [];
  const patterns = [
    /\bimport\s+(?:type\s+)?[^'"()]*?\bfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\bexport\s+(?:type\s+)?(?:\*|\{[^}]*\})\s*from\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\bimport\.meta\.glob\s*\(\s*['"]([^'"]+)['"]/g,
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(source))) specs.push(m[1]);
  }
  return specs;
}

/** Resolve a specifier to a src-relative posix path, or null when external. */
function resolveSpecifier(spec, fromFile) {
  let abs;
  if (spec.startsWith("@/")) abs = join(SRC, spec.slice(2));
  else if (spec.startsWith("./") || spec.startsWith("../")) abs = resolve(dirname(fromFile), spec);
  else return null;
  const rel = toPosix(relative(SRC, abs));
  if (rel.startsWith("..")) return null;
  return rel;
}

/** Point a bare specifier at a real file so `stores/credits` and `stores/credits.ts` agree. */
function withExtension(rel) {
  const abs = join(SRC, rel);
  if (existsSync(abs) && statSync(abs).isFile()) return rel;
  for (const ext of EXTENSIONS) {
    if (existsSync(abs + ext)) return rel + ext;
  }
  for (const ext of EXTENSIONS) {
    if (existsSync(join(abs, "index" + ext))) return rel + "/index" + ext;
  }
  return rel;
}

export function checkBoundary() {
  const offenders = [];
  for (const file of walk(SRC)) {
    const rel = toPosix(relative(SRC, file));
    if (SEAM_FILES.has(rel) || GENERATED_FILES.has(rel)) continue;
    if (isHostedPath(rel)) continue;
    const source = readFileSync(file, "utf8");
    // Typed i18n: the export drops the hosted locale files, so a core file that
    // reads a hosted namespace fails the exported typecheck. Catch it here.
    const nsRe = new RegExp("useTranslation\\(\\s*[\"'](" + HOSTED_LOCALE_NAMESPACES.join("|") + ")[\"']", "g");
    let nsMatch;
    while ((nsMatch = nsRe.exec(source))) {
      offenders.push({ file: rel, specifier: 'useTranslation("' + nsMatch[1] + '")', target: "locales/*/" + nsMatch[1] + ".json" });
    }
    const fileOffenders = [];
    for (const spec of importSpecifiers(source)) {
      const target = resolveSpecifier(spec, file);
      if (!target) continue;
      const resolved = withExtension(target);
      if (isHostedPath(resolved) || isHostedPath(target)) {
        fileOffenders.push({ file: rel, specifier: spec, target: resolved });
      }
    }
    // A test that imports a hosted module tests hosted behaviour: the export
    // drops it together with that module (see scripts/oss-export.mjs, "prune
    // tests of removed modules"), so it can never break the exported tree.
    // Only production code must stay on the core side of the seam.
    if (fileOffenders.length > 0 && /\.test\.(tsx?|jsx?|mjs)$/.test(rel)) continue;
    offenders.push(...fileOffenders);
  }
  return offenders;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const json = process.argv.includes("--json");
  const offenders = checkBoundary();
  if (json) {
    console.log(JSON.stringify(offenders, null, 2));
  } else if (offenders.length === 0) {
    console.log("edition boundary: OK (no core file imports a hosted path)");
  } else {
    console.error(`edition boundary: ${offenders.length} hosted import(s) from core files\n`);
    const byFile = new Map();
    for (const o of offenders) {
      if (!byFile.has(o.file)) byFile.set(o.file, []);
      byFile.get(o.file).push(o);
    }
    for (const [file, list] of [...byFile.entries()].sort()) {
      console.error(`  src/${file}`);
      for (const o of list) console.error(`      -> ${o.specifier}`);
    }
    console.error(
      "\nCore files may only reach hosted code through src/edition/slots.tsx." +
        "\nMove the file into a hosted directory, or route the import through the seam.",
    );
  }
  process.exit(offenders.length === 0 ? 0 : 1);
}
