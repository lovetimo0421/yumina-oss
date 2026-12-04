// The engine's own copies of the few memory types and values the standard memory needs.
//
// They also exist in `@yumina/shared` (packages/shared/src/types/session-memory.ts). The engine
// cannot import them from there: shared is AGPL, the engine is Apache-2.0 and a closed game
// bundles it. Shared cannot import them from here either: the game-rt image copies single shared
// files and has no engine. So they are written twice, and a server test
// (packages/server/src/lib/memory-engine-parity.test.ts) fails if the two copies ever differ.

export type SessionSummaryMode = "threshold" | "overflow";
export type SessionSummaryImplementation = "localdev" | "summaryception";

/** Session memory is one free-form text block; legacy array-shaped values are converted on read
 *  (normalizeSessionMemory). */
export interface SessionMemory {
  text: string;
  /** Usable partial output; omissions may remain until a rebuild or manual edit. */
  warning?: "truncated";
}

/** Output language for every background summarizer. `"auto"` writes in the language of the
 *  source text. */
export type SessionSummaryLanguage =
  | "auto"
  | "en"
  | "zh-Hans"
  | "zh-Hant"
  | "ja"
  | "ko"
  | "es"
  | "fr"
  | "de"
  | "pt"
  | "ru";

export const SESSION_SUMMARY_LANGUAGES = [
  "auto",
  "en",
  "zh-Hans",
  "zh-Hant",
  "ja",
  "ko",
  "es",
  "fr",
  "de",
  "pt",
  "ru",
] as const satisfies readonly SessionSummaryLanguage[];

/** How each language is named to the summarizer model: English name plus native name, which
 *  tells the two Chinese scripts apart. */
export const SESSION_SUMMARY_LANGUAGE_PROMPT_NAMES: Record<
  Exclude<SessionSummaryLanguage, "auto">,
  string
> = {
  en: "English",
  "zh-Hans": "Simplified Chinese (简体中文)",
  "zh-Hant": "Traditional Chinese (繁體中文)",
  ja: "Japanese (日本語)",
  ko: "Korean (한국어)",
  es: "Spanish (Español)",
  fr: "French (Français)",
  de: "German (Deutsch)",
  pt: "Portuguese (Português)",
  ru: "Russian (Русский)",
};

export function normalizeSessionSummaryLanguage(value: unknown): SessionSummaryLanguage {
  return (SESSION_SUMMARY_LANGUAGES as readonly string[]).includes(value as string)
    ? (value as SessionSummaryLanguage)
    : "auto";
}
