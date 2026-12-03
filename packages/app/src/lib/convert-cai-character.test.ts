import assert from "node:assert/strict";
import test from "node:test";
import { avatarUrlFor, convertCaiCharacter, isCaiCharacter, splitCaiDefinition } from "./convert-cai-character";
import { detectFormat, parseImportedFile, parseImportedJson } from "./import-world";
import { writePngTextChunk, utf8ToBase64 } from "./png-metadata";

// The shapes below follow the exporters' own code (CAI Tools scripts/content.js,
// DownloadCharacter) and Character.AI's character record; the character is made up.
const DEFINITION = [
  "Mirelle keeps the lighthouse on Gull Rock and talks to the fog like an old friend.",
  "",
  "{{char}}: *She sets down the lamp.* You came up all those stairs for me?",
  "{{random_user_1}}: The light went out.",
  "{{char}}: It does that when it's sulking.",
  "END_OF_DIALOG",
  "{{user}}: Do you ever leave?",
  "{{char}}: Only when the gulls ask nicely.",
  "END_OF_DIALOG",
].join("\n");

const CAI_TOOLS_META = {
  version: 1, created: 1795800000000, modified: 1795800000000, source: null,
  tool: { name: "CAI Tools", version: "2.4.1", url: "https://www.github.com/irsat000/CAI-Tools" },
};

const CAI_TOOLS_HYBRID = {
  char_name: "Mirelle",
  char_persona: "A lighthouse keeper in her sixties. Dry humor, warm heart.",
  char_greeting: "*The door creaks.* Wipe your boots, {{user}}. The fog follows people in.",
  world_scenario: "",
  example_dialogue: DEFINITION,
  name: "Mirelle",
  description: "A lighthouse keeper in her sixties. Dry humor, warm heart.",
  first_mes: "*The door creaks.* Wipe your boots, {{user}}. The fog follows people in.",
  scenario: "",
  mes_example: DEFINITION,
  personality: "The keeper of Gull Rock light",
  metadata: CAI_TOOLS_META,
};

const CAI_RECORD = {
  external_id: "Qm3vX0z-test-id",
  title: "The keeper of Gull Rock light",
  name: "Mirelle",
  visibility: "PUBLIC",
  copyable: false,
  greeting: "*The door creaks.* Wipe your boots, {{user}}. The fog follows people in.",
  description: "A lighthouse keeper in her sixties. Dry humor, warm heart.",
  identifier: "id:00000000-0000-0000-0000-000000000000",
  avatar_file_name: "uploaded/2026/11/27/mirelle-test.webp",
  definition: DEFINITION,
  default_voice_id: null,
  starter_prompts: { phrases: [] },
  img_gen_enabled: false,
  user__username: "someone",
  participant__name: "Mirelle",
  participant__num_interactions: 1234,
};

test("each Character.AI export shape is recognized, and plain cards are not", () => {
  assert.equal(detectFormat(CAI_TOOLS_HYBRID), "cai-character");
  assert.equal(detectFormat({ character: CAI_RECORD }), "cai-character");
  assert.equal(detectFormat({ info: { status: "OK", character: CAI_RECORD }, histories: { histories: [] } }), "cai-character");
  assert.equal(detectFormat(CAI_RECORD), "cai-character");
  assert.equal(detectFormat({ char_name: "Mirelle", char_persona: "keeper", char_greeting: "hi", world_scenario: "", example_dialogue: "" }), "cai-character");
  // A SillyTavern V1 card stays a SillyTavern card.
  assert.equal(detectFormat({ name: "Naoko", description: "A neighbor.", first_mes: "Hi!" }), "tavern-card");
  assert.equal(isCaiCharacter({ name: "Naoko", description: "x", first_mes: "y", title: "z" }), false);
});

test("the definition's prose joins the character; its chats become examples SillyTavern-style", () => {
  const { prose, examples } = splitCaiDefinition(DEFINITION);
  assert.equal(prose, "Mirelle keeps the lighthouse on Gull Rock and talks to the fog like an old friend.");
  assert.equal(examples, [
    "<START>",
    "{{char}}: *She sets down the lamp.* You came up all those stairs for me?",
    "{{user}}: The light went out.",
    "{{char}}: It does that when it's sulking.",
    "<START>",
    "{{user}}: Do you ever leave?",
    "{{char}}: Only when the gulls ask nicely.",
  ].join("\n"));
  assert.deepEqual(splitCaiDefinition("Just a description, no chats."), { prose: "Just a description, no chats.", examples: "" });
});

test("all shapes convert to the same character, tagline as the card's line, avatar from Character.AI", () => {
  for (const shape of [CAI_TOOLS_HYBRID, { character: CAI_RECORD }, { info: { character: CAI_RECORD } }]) {
    const { card, tagline } = convertCaiCharacter(shape);
    assert.equal(card.data.name, "Mirelle");
    assert.equal(tagline, "The keeper of Gull Rock light");
    assert.equal(card.data.personality, "", "the tagline is not a personality");
    assert.match(card.data.description, /^A lighthouse keeper in her sixties\. Dry humor, warm heart\.\n\nMirelle keeps the lighthouse/);
    assert.match(card.data.first_mes, /Wipe your boots, \{\{user\}\}/);
    assert.ok(card.data.mes_example.startsWith("<START>\n{{char}}:"));
    assert.ok(!card.data.mes_example.includes("random_user"));
  }
  assert.equal(convertCaiCharacter({ character: CAI_RECORD }).avatarUrl, "https://characterai.io/i/400/static/avatars/uploaded/2026/11/27/mirelle-test.webp");
  assert.equal(convertCaiCharacter(CAI_TOOLS_HYBRID).avatarUrl, null);
});

test("the avatar is only ever fetched from Character.AI's image host", () => {
  const base = "https://characterai.io/i/400/static/avatars/";
  assert.equal(avatarUrlFor("uploaded/2026/11/27/a.webp"), `${base}uploaded/2026/11/27/a.webp`);
  assert.equal(avatarUrlFor("/uploaded/a.webp"), `${base}uploaded/a.webp`);
  assert.equal(avatarUrlFor("https://characterai.io/i/80/static/avatars/a.webp"), "https://characterai.io/i/80/static/avatars/a.webp");
  for (const hostile of [
    "https://evil.example/track.png",
    "https://characterai.io.evil.example/a.webp",
    "https://user:pw@characterai.io/a.webp",
    "http://characterai.io/a.webp",
    "//evil.example/a.webp",
    "javascript:alert(1)",
    "data:image/png;base64,AAAA",
    "../../../../logout",
    "..\\..\\..\\..\\logout",
    "%2e%2e/%2e%2e/%2e%2e/%2e%2e/logout",
    "",
  ]) {
    assert.equal(avatarUrlFor(hostile), null, hostile);
  }
  assert.equal(convertCaiCharacter({ character: { ...CAI_RECORD, avatar_file_name: "https://evil.example/x.png" } }).avatarUrl, null);
});

test("a Character.AI character becomes a one-character card", () => {
  const world = parseImportedJson({ character: CAI_RECORD });
  assert.equal(world.name, "Mirelle");
  assert.equal(world.description, "The keeper of Gull Rock light");
  const roles = world.entries.map((e) => e.role).sort();
  assert.deepEqual(roles, ["character", "example", "greeting"]);
  const character = world.entries.find((e) => e.role === "character")!;
  assert.equal(character.name, "Mirelle");
  assert.ok(!character.content.includes("Gull Rock light"), "the tagline stays out of the character");
});

test("CAI Tools' card PNG imports with its picture as the cover", async () => {
  const v1 = { name: "Mirelle", description: CAI_TOOLS_HYBRID.description, first_mes: CAI_TOOLS_HYBRID.first_mes, scenario: "", mes_example: DEFINITION, personality: CAI_TOOLS_HYBRID.personality, metadata: CAI_TOOLS_META };
  const tiny = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
  const png = writePngTextChunk(tiny, "chara", utf8ToBase64(JSON.stringify(v1)));
  const copy = new Uint8Array(png.byteLength);
  copy.set(png);
  // CAI Tools names the download after the character, without an extension.
  const { world, coverImage } = await parseImportedFile(new File([copy.buffer], "Mirelle", { type: "" }));
  assert.equal(world.name, "Mirelle");
  assert.equal(world.description, "The keeper of Gull Rock light");
  assert.ok(coverImage);
});

test("a chat export says it is a chat, not an unknown file", () => {
  assert.throws(() => parseImportedJson({ data: [["hi", "hello"]], data_visible: [["hi", "hello"]] }), /chat log/);
});
