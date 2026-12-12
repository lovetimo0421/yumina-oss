/**
 * The token half of a usage row ("45123 tokens", "22 tokens (regenerate)") with
 * its count grouped for the reader's locale, plus how many of those tokens the
 * provider served from its cache, formatted the same way. Cached tokens bill far
 * cheaper, so a reply on the same model with the same count can cost 80 or 230;
 * the cached part is what explains it. `cached` is null when there is none.
 */
export function ledgerTokenParts(
  usage: string,
  cacheReadTokens: number | null | undefined,
  locale: string,
): { usage: string; cached: string | null } {
  const format = new Intl.NumberFormat(locale);
  const grouped = usage.replace(/^\d[\d,]*/, (digits) => format.format(Number(digits.replace(/,/g, ""))));
  const cached = typeof cacheReadTokens === "number" && Number.isFinite(cacheReadTokens) && cacheReadTokens > 0
    ? format.format(Math.round(cacheReadTokens))
    : null;
  return { usage: grouped, cached };
}
