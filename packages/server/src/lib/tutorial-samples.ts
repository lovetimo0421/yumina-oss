// The Studio tutorial writes a sample character into a card ("Yumina", a talking mushroom) and a
// sample "she likes you" entry, so a lesson has something to point at. A creator who then asks the
// assistant for a card about something else kept the mushroom: built in as a real setting, it walked
// into a convenience-store night (2026-11-26). The texts below are those samples as the tutorial
// writes them, in every interface language (packages/app/src/locales/*/learning.json, sample.*).

const SAMPLE_TEXTS: ReadonlySet<string> = new Set([
  "You play Yumina, a small talking mushroom who smiles a lot and says little. Answer the player in one or two short lines, and never decide for them.",
  "Yumina has fallen for the player: she starts conversations, notices everything they do and gets flustered when complimented, but would never admit it.",
  "Interpretas a Yumina, una pequeña seta parlante que sonríe mucho y habla poco. Responde al jugador en una o dos frases cortas y nunca decidas por él.",
  "Yumina se ha enamorado del jugador: inicia conversaciones, se fija en todo lo que hace y se pone nerviosa con los elogios, aunque jamás lo admitiría.",
  "Kamu berperan sebagai Yumina, jamur kecil yang bisa bicara, banyak tersenyum dan sedikit bicara. Jawab pemain dalam satu atau dua kalimat pendek, dan jangan pernah mengambil keputusan untuk mereka.",
  "Yumina jatuh hati pada pemain: dia mulai mengajak ngobrol, memperhatikan semua yang pemain lakukan, dan salah tingkah saat dipuji, tapi tidak akan pernah mengakuinya.",
  "あなたは Yumina、よく笑って口数の少ない、しゃべる小さなキノコです。プレイヤーには一言二言の短い返事で応え、プレイヤーの代わりに決めないでください。",
  "Yumina はプレイヤーを好きになっている。自分から話しかけ、プレイヤーの一挙一動が気になり、褒められると照れるが、口では絶対に認めない。",
  "당신은 말을 하는 작은 버섯 Yumina예요. 잘 웃고 말수는 적어요. 플레이어에게 한두 줄로 짧게 답하고, 플레이어 대신 결정하지 마세요.",
  "Yumina는 플레이어를 좋아하게 됐어요. 먼저 말을 걸고, 플레이어의 행동을 하나하나 눈여겨보고, 칭찬을 받으면 당황하지만 절대 인정하지 않아요.",
  "Ты играешь Yumina, маленький говорящий грибочек, который много улыбается и мало говорит. Отвечай игроку одной-двумя короткими фразами и никогда не решай за него.",
  "Yumina влюбилась в игрока: сама начинает разговоры, замечает каждый его шаг и смущается от комплиментов, но ни за что в этом не признается.",
  "你扮演 Yumina，一只会说话的小蘑菇，爱笑，话不多。用一两句短话回应玩家，别替玩家做决定。",
  "Yumina 已经喜欢上玩家了：会主动找话题，在意玩家的一举一动，被夸会害羞，但嘴上绝不承认。",
  "你扮演 Yumina，一隻會說話的小蘑菇，愛笑，話不多。用一兩句短話回應玩家，別替玩家做決定。",
  "Yumina 已經喜歡上玩家了：會主動找話題，在意玩家的一舉一動，被誇會害羞，但嘴上絕不承認。",
]);

const norm = (text: string) => text.replace(/\s+/g, " ").trim();
const SAMPLES = new Set([...SAMPLE_TEXTS].map(norm));

/** Entries still holding the tutorial's sample text, word for word. */
export function tutorialSampleEntries<E extends { id: string; name?: string; content?: string }>(entries: ReadonlyArray<E> | undefined): E[] {
  return (entries ?? []).filter((entry) => typeof entry.content === "string" && SAMPLES.has(norm(entry.content)));
}

/** Said to the build: these are the lesson's, not the creator's. Empty when the card has none. */
export function describeTutorialSamples(entries: ReadonlyArray<{ id: string; name?: string; content?: string }> | undefined): string {
  const samples = tutorialSampleEntries(entries);
  if (!samples.length) return "";
  const list = samples.map((entry) => `"${entry.name ?? ""}" (${entry.id})`).join(", ");
  return `
<tutorial-samples>${list}: the Studio tutorial's sample text (Yumina, a talking mushroom), unchanged since the tutorial wrote it, not something the creator wrote. If the card the creator is making is not about Yumina, delete these or rewrite them into the card's own content; never build around them or leave a mushroom in a card about something else.</tutorial-samples>
`;
}
