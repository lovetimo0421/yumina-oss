/**
 * Free crisis lines for the help card (server lib/care-check.ts). Official
 * numbers only, checked 2026-11-26 against each operator / health ministry:
 *   US/CA 988 · UK/IE Samaritans 116 123 · AU Lifeline 13 11 14 ·
 *   CN 12356 (NHC national line, all provinces since 2025-05-01) · HK 18111 ·
 *   TW 1925 (MOHW) · JP いのちの電話 (MHLW list) · KR 109 (MOHW, since 2024) ·
 *   ID 119 ext 8 / Healing119 (Kemenkes) · RU 8-800-2000-122 (children's line) ·
 *   ES 024 (Ministerio de Sanidad) · MX Línea de la Vida 800 911 2000.
 * Everywhere else, and always as "another country": findahelpline.com.
 */

export interface Hotline {
  name: string;
  number: string;
  /** tel: target (digits only). */
  tel: string;
  /** Can also take a text message. */
  sms?: boolean;
  /** Hours or audience, in the line's own language; omitted when 24/7 for anyone. */
  note?: string;
  url?: string;
}

export const HOTLINES: Record<string, Hotline[]> = {
  US: [{ name: "988 Suicide & Crisis Lifeline", number: "988", tel: "988", sms: true }],
  CA: [{ name: "9-8-8 Suicide Crisis Helpline", number: "988", tel: "988", sms: true }],
  GB: [{ name: "Samaritans", number: "116 123", tel: "116123" }],
  IE: [{ name: "Samaritans", number: "116 123", tel: "116123" }],
  AU: [{ name: "Lifeline", number: "13 11 14", tel: "131114" }],
  CN: [{ name: "心理援助热线", number: "12356", tel: "12356" }],
  HK: [{ name: "情緒通 精神健康支援熱線", number: "18111", tel: "18111" }],
  TW: [{ name: "安心專線", number: "1925", tel: "1925" }],
  JP: [
    { name: "いのちの電話（フリーダイヤル）", number: "0120-783-556", tel: "0120783556", note: "毎日 16:00–21:00・無料" },
    { name: "いのちの電話（ナビダイヤル）", number: "0570-783-556", tel: "0570783556", note: "10:00–22:00・通話料有料" },
  ],
  KR: [{ name: "자살예방상담전화", number: "109", tel: "109" }],
  ID: [{ name: "Healing119 (Kemenkes)", number: "119, lalu tekan 8", tel: "119", url: "https://healing119.id" }],
  RU: [{ name: "Детский телефон доверия", number: "8-800-2000-122", tel: "88002000122", note: "для детей, подростков и родителей" }],
  ES: [{ name: "Línea 024 de atención a la conducta suicida", number: "024", tel: "024" }],
  MX: [{ name: "Línea de la Vida", number: "800 911 2000", tel: "8009112000" }],
};

export const COUNTRY_NAMES: Record<string, string> = {
  US: "United States", CA: "Canada", GB: "United Kingdom", IE: "Ireland", AU: "Australia",
  CN: "中国大陆", HK: "香港", TW: "台灣", JP: "日本", KR: "대한민국", ID: "Indonesia",
  RU: "Россия", ES: "España", MX: "México",
};

/** Time zones that name a country well enough for this (a person in another
 *  country picks it from the list). Unlisted zones fall back to the language region. */
const ZONE_COUNTRY: Array<[RegExp, string]> = [
  [/^Asia\/(Shanghai|Chongqing|Harbin|Urumqi|Kashgar)$/, "CN"],
  [/^Asia\/Hong_Kong$/, "HK"],
  [/^Asia\/(Taipei)$/, "TW"],
  [/^Asia\/Tokyo$/, "JP"],
  [/^Asia\/Seoul$/, "KR"],
  [/^Asia\/(Jakarta|Pontianak|Makassar|Jayapura)$/, "ID"],
  [/^(Europe\/(Moscow|Kaliningrad|Samara|Volgograd|Kirov|Ulyanovsk|Astrakhan|Saratov)|Asia\/(Yekaterinburg|Omsk|Novosibirsk|Barnaul|Tomsk|Novokuznetsk|Krasnoyarsk|Irkutsk|Chita|Yakutsk|Khandyga|Vladivostok|Ust-Nera|Magadan|Sakhalin|Srednekolymsk|Kamchatka|Anadyr))$/, "RU"],
  [/^(Europe\/Madrid|Atlantic\/Canary|Africa\/Ceuta)$/, "ES"],
  [/^America\/(Mexico_City|Cancun|Merida|Monterrey|Matamoros|Chihuahua|Ciudad_Juarez|Ojinaga|Mazatlan|Bahia_Banderas|Hermosillo|Tijuana)$/, "MX"],
  [/^Europe\/London$/, "GB"],
  [/^Europe\/Dublin$/, "IE"],
  [/^Australia\//, "AU"],
  [/^America\/(Toronto|Vancouver|Edmonton|Winnipeg|Halifax|St_Johns|Regina|Moncton|Glace_Bay|Goose_Bay|Whitehorse|Dawson|Dawson_Creek|Yellowknife|Iqaluit|Rankin_Inlet|Resolute|Cambridge_Bay|Inuvik|Swift_Current|Creston|Fort_Nelson|Atikokan|Blanc-Sablon)$/, "CA"],
  [/^(America\/(New_York|Chicago|Denver|Los_Angeles|Phoenix|Anchorage|Juneau|Sitka|Metlakatla|Yakutat|Nome|Adak|Boise|Detroit|Indiana\/.+|Kentucky\/.+|North_Dakota\/.+|Menominee)|Pacific\/Honolulu)$/, "US"],
];

/** Best guess at the player's country: their time zone, then their language's region. */
export function guessCountry(timeZone: string | undefined, languages: readonly string[]): string | null {
  if (timeZone) {
    for (const [re, cc] of ZONE_COUNTRY) if (re.test(timeZone)) return cc;
  }
  for (const lang of languages) {
    const region = lang.split(/[-_]/)[1]?.toUpperCase();
    if (region && region.length === 2) return region;
  }
  return null;
}

export function browserCountry(): string | null {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const langs = typeof navigator !== "undefined" ? (navigator.languages?.length ? navigator.languages : [navigator.language]) : [];
    return guessCountry(tz, langs);
  } catch {
    return null;
  }
}

/** findahelpline.com for a country (its own page when it has one), or its index. */
export function findAHelplineUrl(country: string | null): string {
  return country ? `https://findahelpline.com/${country.toLowerCase()}` : "https://findahelpline.com";
}
