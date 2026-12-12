import { docMessageRules, replyRuleMatcher, type ReplyRule, type UiDoc } from "@yumina/engine";

/**
 * A chat rule waiting for a block that a reply rule takes out first.
 *
 * Reply rules (回复处理) run on the reply before it is stored, so a rule with
 * `hide` removes its block from the text for good. A chat design rule (the
 * interface document's, or a `<Chat design={{ rules }}>` in the card's code)
 * reads that stored text, so one matching the same block never sees anything.
 * 2026-12-10: the assistant moved 小虫虫's 铃铛 from its own option bar (fed by
 * a reply rule that hid `<互动选项>` and sent it to a channel) to the chat's
 * option block, left the reply rule in place, and no button ever appeared.
 */
export interface HiddenChatBlock {
  replyRule: string;
  chatRule: string;
  sample: string;
}

interface ChatRuleSample {
  name: string;
  sample: string;
}

const STRING = String.raw`(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|\x60([^\x60]*)\x60)`;
const WRAP_IN_CODE = new RegExp(String.raw`open\s*:\s*${STRING}\s*,\s*close\s*:\s*${STRING}`, "g");
const PREFIX_IN_CODE = new RegExp(String.raw`kind\s*:\s*["']line-prefix["']\s*,\s*prefix\s*:\s*${STRING}`, "g");
const NAME_NEAR = /name\s*:\s*["']([^"']+)["']/g;

function unquote(groups: Array<string | undefined>): string {
  const raw = groups.find((g) => g !== undefined) ?? "";
  return raw.replace(/\\(["'\\])/g, "$1");
}

/** The name written closest before `at` (rules put name before match). */
function nameBefore(source: string, at: number): string | null {
  let found: string | null = null;
  for (const m of source.slice(Math.max(0, at - 400), at).matchAll(NAME_NEAR)) found = m[1] ?? found;
  return found;
}

function chatRuleSamples(world: { uiDoc?: unknown; rootComponent?: { files?: Record<string, unknown> } }): ChatRuleSample[] {
  const out: ChatRuleSample[] = [];
  for (const rule of docMessageRules(world.uiDoc as UiDoc | undefined)) {
    const match = rule.match as { kind?: string; open?: string; close?: string; prefix?: string };
    if (match.kind === "wrap" && match.open && match.close) out.push({ name: rule.name || rule.id, sample: `${match.open}x|y${match.close}` });
    else if (match.kind === "line-prefix" && match.prefix) out.push({ name: rule.name || rule.id, sample: `${match.prefix}x|y` });
  }
  for (const source of Object.values(world.rootComponent?.files ?? {})) {
    if (typeof source !== "string" || !source.includes("<Chat")) continue;
    for (const m of source.matchAll(WRAP_IN_CODE)) {
      const open = unquote([m[1], m[2], m[3]]);
      const close = unquote([m[4], m[5], m[6]]);
      if (open && close) out.push({ name: nameBefore(source, m.index ?? 0) ?? open, sample: `${open}x|y${close}` });
    }
    for (const m of source.matchAll(PREFIX_IN_CODE)) {
      const prefix = unquote([m[1], m[2], m[3]]);
      if (prefix) out.push({ name: nameBefore(source, m.index ?? 0) ?? prefix, sample: `${prefix}x|y` });
    }
  }
  return out;
}

export function hiddenChatBlocks(world: {
  replyRules?: ReplyRule[];
  uiDoc?: unknown;
  rootComponent?: { files?: Record<string, unknown> };
}): HiddenChatBlock[] {
  const hiding = (world.replyRules ?? []).filter((r) => r && r.enabled !== false && r.hide);
  if (hiding.length === 0) return [];
  const samples = chatRuleSamples(world);
  const out: HiddenChatBlock[] = [];
  for (const rule of hiding) {
    const re = replyRuleMatcher(rule);
    if (!re) continue;
    for (const chat of samples) {
      re.lastIndex = 0;
      if (re.test(chat.sample)) out.push({ replyRule: rule.name || rule.id, chatRule: chat.name, sample: chat.sample });
    }
  }
  return out;
}
