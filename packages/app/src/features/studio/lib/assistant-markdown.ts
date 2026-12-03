import { renderMessage } from "@/lib/markdown";

/**
 * The assistant's replies, as the creator reads them. `renderMessage` is the
 * play chat's renderer: bold, italics, code, links, and nothing that shapes
 * a block, because story text has none. The assistant writes like a
 * colleague, with headings, lists and quotes, and those came out as the
 * raw "##", "-" and ">" (owner's panel, 11/25). This shapes the blocks and
 * leaves every span of text to `renderMessage`, so what is allowed inside
 * (and its sanitising) is exactly the chat's.
 */
export function renderAssistantMessage(raw: string): string {
  const text = raw.replace(/\r\n?/g, "\n");
  const out: string[] = [];
  // Fenced code is the chat renderer's whole: never read line by line.
  const parts = text.split(/(```[\s\S]*?(?:```|$))/g);
  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith("```")) { out.push(renderMessage(part)); continue; }
    out.push(...blocks(part));
  }
  return out.join("");
}

const inline = (s: string) => renderMessage(s.trim());
const LIST_ITEM = /^\s{0,6}(?:([-*•])|(\d{1,3})[.)])\s+(.*)$/;

function blocks(text: string): string[] {
  const out: string[] = [];
  const lines = text.split("\n");
  let para: string[] = [];
  const flush = () => { if (para.join("").trim()) out.push(`<p>${renderMessage(para.join("\n").trim())}</p>`); para = []; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const heading = /^\s{0,3}(#{1,4})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) { flush(); const level = Math.min(4, heading[1]!.length + 1); out.push(`<h${level}>${inline(heading[2]!)}</h${level}>`); continue; }
    if (/^\s{0,3}(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { flush(); out.push("<hr />"); continue; }
    const item = /^\s{0,6}(?:([-*•])|(\d{1,3})[.)])\s+(.*)$/.exec(line);
    if (item) {
      flush();
      const ordered = !!item[2];
      // A list the model starts at 3 (it put a paragraph after 2) goes on counting from 3.
      const start = ordered ? Number(item[2]) : 1;
      const items: string[] = [];
      const nums: number[] = [];
      // Points indented under a point are its own small list ("1. Plan" then "   - a", "   - b"),
      // not words run on after it.
      const subs: { ordered: boolean; text: string }[][] = [];
      const indent = (l: string) => /^\s*/.exec(l)![0].length;
      const base = indent(line);
      for (; i < lines.length; i++) {
        const m = LIST_ITEM.exec(lines[i]!);
        if (m && items.length && indent(lines[i]!) >= base + 2) { subs[items.length - 1]!.push({ ordered: !!m[2], text: m[3]! }); continue; }
        if (m && !!m[2] === ordered) { items.push(m[3]!); nums.push(ordered ? Number(m[2]) : 0); subs.push([]); continue; }
        // A wrapped line belongs to the item above it.
        if (items.length && /^\s{2,}\S/.test(lines[i]!)) {
          const sub = subs[items.length - 1]!;
          if (sub.length) sub[sub.length - 1]!.text += ` ${lines[i]!.trim()}`;
          else items[items.length - 1] += ` ${lines[i]!.trim()}`;
          continue;
        }
        // A blank line between items is still one list (the model spaces its points out): each was
        // its own list of one, so every point of a numbered list read "1.".
        if (items.length && !lines[i]!.trim()) {
          let j = i + 1;
          while (j < lines.length && !lines[j]!.trim()) j++;
          const next = j < lines.length ? LIST_ITEM.exec(lines[j]!) : null;
          // ...unless it starts again at "1.": that is a second list.
          const sameList = next && !!next[2] === ordered && !(ordered && Number(next[2]) === 1);
          if (sameList || (j < lines.length && /^\s{2,}\S/.test(lines[j]!))) { i = j - 1; continue; }
        }
        break;
      }
      i--;
      // A point keeps the number the model wrote when it skips ahead (1, 2, 14): the list must read as the reply does.
      const nested = (sub: { ordered: boolean; text: string }[]) => {
        if (!sub.length) return "";
        const tag = sub[0]!.ordered ? "ol" : "ul";
        return `<${tag}>${sub.map((s) => `<li>${inline(s.text)}</li>`).join("")}</${tag}>`;
      };
      const li = (it: string, k: number) => `<li${ordered && k > 0 && nums[k] !== nums[k - 1]! + 1 ? ` value="${nums[k]}"` : ""}>${inline(it)}${nested(subs[k]!)}</li>`;
      out.push(`<${ordered ? "ol" : "ul"}${ordered && start > 1 ? ` start="${start}"` : ""}>${items.map(li).join("")}</${ordered ? "ol" : "ul"}>`);
      continue;
    }
    if (/^\s{0,3}>\s?/.test(line)) {
      flush();
      const quoted: string[] = [];
      for (; i < lines.length && /^\s{0,3}>\s?/.test(lines[i]!); i++) quoted.push(lines[i]!.replace(/^\s{0,3}>\s?/, ""));
      i--;
      out.push(`<blockquote>${renderMessage(quoted.join("\n").trim())}</blockquote>`);
      continue;
    }
    if (!line.trim()) { flush(); continue; }
    para.push(line);
  }
  flush();
  return out;
}
