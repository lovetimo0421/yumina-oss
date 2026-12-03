/**
 * An idea written on the create page ("你想做个什么？") travels with the new
 * card into the Studio: the card is made blank, and on arrival the idea goes
 * to the assistant in brainstorming mode, which draws it in the 构思区. Held in
 * session storage for the one navigation; older than two minutes it is stale.
 */

const KEY = "yumina:studio-idea";
const FRESH_MS = 2 * 60_000;

type Handoff = { idea: string; at: number };

export function leaveIdeaForStudio(idea: string): void {
  try { sessionStorage.setItem(KEY, JSON.stringify({ idea, at: Date.now() } satisfies Handoff)); } catch { /* private mode: the idea is lost, the card still opens */ }
}

function read(): Handoff | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<Handoff>;
    if (typeof value.idea !== "string" || typeof value.at !== "number" || Date.now() - value.at > FRESH_MS) return null;
    return { idea: value.idea, at: value.at };
  } catch { return null; }
}

/** Whether a new card is arriving with an idea (without taking it). */
export function ideaWaiting(): boolean {
  return read() !== null;
}

/** The idea, left in place for the Studio to take (the idea note copies it). */
export function peekIdea(): string | null {
  return read()?.idea ?? null;
}

/** The idea, once: taken by the Studio that opens next. */
export function takeIdeaForStudio(): string | null {
  const value = read();
  try { sessionStorage.removeItem(KEY); } catch { /* nothing to clear */ }
  return value?.idea ?? null;
}

/**
 * The language a card made from an idea is written in: the idea's own. A
 * creator who writes 「雨夜的旧书店」 with an English interface wants a
 * Chinese card, and the build writes in the card's language.
 */
export function ideaLanguage(idea: string, uiLanguage: string): string {
  if (/[\u3040-\u30ff]/.test(idea)) return "ja";
  if (/[\u4e00-\u9fff]/.test(idea)) return "zh";
  if (/[ñ¿¡]/i.test(idea)) return "es";
  if (/[a-z]/i.test(idea)) return uiLanguage === "en" || uiLanguage === "es" ? uiLanguage : "en";
  return uiLanguage;
}
