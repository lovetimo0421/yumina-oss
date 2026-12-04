/**
 * The genre pages: yumina.io/ai-rpg, /ai-roleplay, /ai-text-adventure,
 * /ai-games, /ai-chat, /multiplayer-ai-games, /ai-visual-novel,
 * /ai-story-games, /ai-dungeon-master, /ai-simulator, /ai-dating-sim,
 * /ai-isekai, /ai-fanfiction, /ai-romance, /ai-anime-roleplay,
 * /ai-fantasy-rpg, /ai-mystery-games, /ai-horror-games, /ai-kpop and
 * /ai-otome-games. Each address opens
 * Discover for one kind of play.
 *
 * This is the short copy the server and the app both show: the server writes
 * it into the HTML for search engines (server lib/landing-public.ts, which
 * adds the steps and the questions), and the app puts it in Discover's hero
 * (app lib/discover-genre.ts). The facts follow the help pages named in
 * landing-public.ts. Change a fact there first, then here.
 */
export interface GenrePage {
  /** The address without its slash: "ai-rpg" is yumina.io/ai-rpg. */
  slug: string;
  /** The search phrase, as it is written in a sentence, in links and in the hero. */
  phrase: string;
  /** The browser tab and search result title. */
  title: string;
  description: string;
  h1: string;
  /** Two or three sentences under the headline, one paragraph each. The first is the hero's line. */
  intro: string[];
  /** The tag Discover opens with (a canonical value from tags.ts), or null to list every world. */
  discoverTag: string | null;
  /**
   * The world whose art the hero shows and whose play button it offers: the
   * short id that ends the world's address (/@creator/name-<id>). Without it,
   * or when that world is gone, private or has no cover to show, the hero uses
   * the genre's most played world.
   */
  heroWorld?: string;
}

export const GENRE_PAGES: readonly GenrePage[] = [
  {
    slug: "ai-rpg",
    phrase: "AI RPG",
    title: "AI RPG Games - Play Free Online",
    description:
      "Play an AI RPG free in your browser. The AI is the game master, and the game engine keeps your health, money and inventory. Pick a world and start.",
    h1: "Play an AI RPG",
    intro: [
      "An AI RPG is a role-playing game with an AI as the game master. You type what your character does and the AI tells you what happens.",
      "On Yumina the game engine keeps your health, money and inventory, not the model that writes the story.",
      "Playing is free. Every account has a free AI model with no message limit.",
    ],
    discoverTag: "RPG",
    // Oncin: Universal Simulator.
    heroWorld: "712b2702",
  },
  {
    slug: "ai-roleplay",
    phrase: "AI roleplay",
    title: "AI Roleplay - Free Roleplay With AI Characters",
    description:
      "AI roleplay with characters written by creators. They answer in their own voice and remember what you said hundreds of messages later. Free to play.",
    h1: "AI roleplay",
    intro: [
      "AI roleplay is a story you play with a character that a person wrote and an AI voices. You write your side, and the character answers in its own voice.",
      "It remembers what you said hundreds of messages later.",
      "Playing is free. Every account has a free AI model with no message limit.",
    ],
    discoverTag: "Roleplay",
  },
  {
    slug: "ai-text-adventure",
    phrase: "AI text adventure",
    title: "AI Text Adventure Games - Play Free Online",
    description:
      "Play an AI text adventure free in your browser. Type what you do and the AI answers inside a world a creator wrote. No command list, no fixed choices.",
    h1: "AI text adventures",
    intro: [
      "An AI text adventure is a story game you play by typing what you do. There is no command list and no fixed set of choices.",
      "The AI answers any action, inside a world a creator wrote.",
      "Playing is free. Every account has a free AI model with no message limit.",
    ],
    discoverTag: "Adventure",
  },
  {
    slug: "ai-games",
    phrase: "AI games",
    title: "AI Games - Play Free in Your Browser",
    description:
      "AI games where the AI runs the game while you play: it speaks for the characters and follows the creator's rules. Free to play in your browser.",
    h1: "AI games",
    intro: [
      "The AI runs these games while you play. It speaks for every character, tells you what happens and follows the rules the creator wrote.",
      "The game engine keeps the numbers, such as health and money.",
      "Playing is free. Every account has a free AI model with no message limit.",
    ],
    discoverTag: null,
  },
  {
    slug: "ai-chat",
    phrase: "AI chat",
    title: "AI Chat - Talk to AI Characters Free",
    description:
      "AI chat with characters written by creators. Each one answers in its own voice and remembers what you said hundreds of messages later. Free to use.",
    h1: "AI chat with characters",
    intro: [
      "AI chat on Yumina is a conversation with a character a creator wrote. You send a message and it answers in its own voice.",
      "It remembers what you said hundreds of messages later.",
      "Chatting is free. Every account has a free AI model with no message limit.",
    ],
    discoverTag: "角色卡",
  },
  {
    slug: "multiplayer-ai-games",
    phrase: "Multiplayer AI games",
    title: "Multiplayer AI Games - Play Free With Friends",
    description:
      "Multiplayer AI games you play with friends in your browser. Invite them from inside the game. In some games AI players take seats too. Free to play.",
    h1: "Multiplayer AI games",
    intro: [
      "A multiplayer AI game is a live game for several players where an AI can take a seat too. You invite friends from inside the game.",
      "In Avalon the host picks which seats are AI players, and each one gets a secret role and follows the same rules as the people.",
      "Playing is free. Every account has a free AI model with no message limit.",
    ],
    discoverTag: "联机",
  },
  {
    slug: "ai-visual-novel",
    phrase: "AI visual novel",
    title: "AI Visual Novel Games - Play Free Online",
    description:
      "Play an AI visual novel free in your browser. Type your own lines instead of picking from a list, and the AI writes what the characters say back.",
    h1: "AI visual novels",
    intro: [
      "In an AI visual novel you type your own lines instead of picking from a list. The AI writes what the characters say back.",
      "A creator wrote the characters and the setting, and the AI keeps to them.",
      "Playing is free. Every account has a free AI model with no message limit.",
    ],
    discoverTag: "Visual Novel",
  },
  {
    slug: "ai-story-games",
    phrase: "AI story games",
    title: "AI Story Games - Play Free Online",
    description:
      "Play AI story games free in your browser. You write what you do and the AI writes what happens next, inside a world a creator wrote.",
    h1: "AI story games",
    intro: [
      "An AI story game is a story you play. You write what you do, and the AI writes what happens next.",
      "Each story runs inside a world a creator wrote, with its own people, places and rules.",
      "Playing is free. Every account has a free AI model with no message limit.",
    ],
    discoverTag: "Scenario",
  },
  {
    slug: "ai-dungeon-master",
    phrase: "AI dungeon master",
    title: "AI Dungeon Master - Play Tabletop RPGs Free Online",
    description:
      "Play a tabletop-style game with an AI dungeon master, free in your browser. The AI tells the story, and the game engine keeps hit points and gold.",
    h1: "Play with an AI dungeon master",
    intro: [
      "An AI dungeon master runs a tabletop-style game for you. It sets the scene, plays every other character and answers what you try.",
      "The game engine keeps hit points, gold and inventory, not the model that tells the story.",
      "Playing is free. Every account has a free AI model with no message limit.",
    ],
    discoverTag: "DND",
  },
  {
    slug: "ai-simulator",
    phrase: "AI simulator",
    title: "AI Simulator Games - Play Free Online",
    description:
      "Play AI simulator games free in your browser: life, school and world simulators where the AI runs the world and the game engine keeps your stats.",
    h1: "AI simulator games",
    intro: [
      "An AI simulator is a world that runs on its own rules while you live in it. You type what you do and the AI tells you what changes.",
      "The game engine keeps the numbers, such as money, grades or reputation, not the model that writes the story.",
      "Playing is free. Every account has a free AI model with no message limit.",
    ],
    discoverTag: "模拟器",
  },
  {
    slug: "ai-dating-sim",
    phrase: "AI dating sim",
    title: "AI Dating Sim Games - Play Free Online",
    description:
      "Play an AI dating sim free in your browser. You write what you say, the character answers in their own voice, and the engine tracks how they feel.",
    h1: "AI dating sims",
    intro: [
      "An AI dating sim is a romance story you play. You write what you say and do, and the character answers in their own voice.",
      "The game engine keeps how each character feels about you as a number that rises and falls with what you do.",
      "Playing is free. Every account has a free AI model with no message limit.",
    ],
    discoverTag: "恋爱",
    // Sakura Season.
    heroWorld: "5c9c88e8",
  },
  {
    slug: "ai-isekai",
    phrase: "AI isekai",
    title: "AI Isekai Games - Start Over in Another World",
    description:
      "Play an AI isekai free in your browser. You wake up in another world, type what you do, and the AI and the game engine run everything else.",
    h1: "Play an AI isekai",
    intro: [
      "An AI isekai drops you into another world and lets you live there. You type what you do and the AI tells you what happens.",
      "Each world is written by a creator, with its own magic, people and rules, and the game engine keeps your level and inventory.",
      "Playing is free. Every account has a free AI model with no message limit.",
    ],
    discoverTag: "isekai",
  },
  {
    slug: "ai-fanfiction",
    phrase: "AI fan fiction",
    title: "AI Fan Fiction - Play Inside the Stories You Love",
    description:
      "Play AI fan fiction free in your browser. Step into a world a fan built from a story you know, as a character of your own, and write what you do.",
    h1: "Play AI fan fiction",
    intro: [
      "AI fan fiction on Yumina is a fan-made world you play in. You enter the story as your own character and write what you do.",
      "Each world is made by a fan of the original and is not official. The creator wrote its people, places and rules.",
      "Playing is free. Every account has a free AI model with no message limit.",
    ],
    discoverTag: "同人",
    // Oncin: Hogwarts Simulator.
    heroWorld: "8ea3e05a",
  },
  {
    slug: "ai-romance",
    phrase: "AI romance",
    title: "AI Romance Stories - Play Free Online",
    description:
      "Play AI romance stories free in your browser: slow-burn love stories where you write your own lines and the character remembers what you said.",
    h1: "AI romance stories",
    intro: [
      "An AI romance is a love story you play. You write your own lines, and the other character answers in their own voice.",
      "These are slow-burn stories written by creators, where how the character feels about you changes with what you do.",
      "Playing is free. Every account has a free AI model with no message limit.",
    ],
    // Slow-burn is the larger of the page's two tags (140 worlds against 38).
    discoverTag: "Slowburn",
  },
  {
    slug: "ai-anime-roleplay",
    phrase: "AI anime roleplay",
    title: "AI Anime Roleplay - Play Free Online",
    description:
      "AI anime roleplay, free in your browser. Step into an anime-style world as your own character, write what you do, and the AI plays everyone else.",
    h1: "AI anime roleplay",
    intro: [
      "AI anime roleplay puts you inside an anime-style world as your own character. You write what you do and the AI plays everyone else.",
      "Each world is written by a creator, with its own cast, setting and rules.",
      "Playing is free. Every account has a free AI model with no message limit.",
    ],
    discoverTag: "动漫",
  },
  {
    slug: "ai-fantasy-rpg",
    phrase: "AI fantasy RPG",
    title: "AI Fantasy RPG Games - Play Free Online",
    description:
      "Play an AI fantasy RPG free in your browser. Magic, kingdoms and monsters, with an AI as the game master and the engine keeping your stats.",
    h1: "Play an AI fantasy RPG",
    intro: [
      "An AI fantasy RPG is a role-playing game in a world of magic, kingdoms and monsters, with an AI as the game master.",
      "You type what your character does, and the game engine keeps your health, gold and inventory.",
      "Playing is free. Every account has a free AI model with no message limit.",
    ],
    discoverTag: "Fantasy",
  },
  {
    slug: "ai-mystery-games",
    phrase: "AI mystery game",
    title: "AI Mystery Games - Solve Cases Free Online",
    description:
      "Play AI mystery games free in your browser. Question suspects in your own words, search the scene, and name the culprit when you are ready.",
    h1: "AI mystery games",
    intro: [
      "An AI mystery game is a case you solve by asking your own questions. You talk to suspects, search the scene and decide who did it.",
      "The creator wrote the truth of the case ahead of time, and the AI plays the people who know parts of it.",
      "Playing is free. Every account has a free AI model with no message limit.",
    ],
    discoverTag: "推理",
  },
  {
    slug: "ai-horror-games",
    phrase: "AI horror game",
    title: "AI Horror Games - Play Free Online",
    description:
      "Play AI horror games free in your browser. You type what you do, the AI tells you what is in the dark, and the engine keeps your health.",
    h1: "AI horror games",
    intro: [
      "An AI horror game is a scary story you play. You type what you do, and the AI tells you what you find.",
      "The game engine keeps the numbers that matter, such as health and sanity, so the danger is real.",
      "Playing is free. Every account has a free AI model with no message limit.",
    ],
    discoverTag: "恐怖",
  },
  {
    slug: "ai-kpop",
    phrase: "AI K-pop",
    title: "AI K-pop Idol Simulators and Fan Stories - Play Free",
    description:
      "Play AI K-pop idol simulators and fan stories free in your browser. Train, debut and tour as your own character in worlds made by fans.",
    h1: "AI K-pop simulators and fan stories",
    intro: [
      "AI K-pop worlds are idol simulators and fan stories you play. You enter as your own character, such as a trainee, a manager or a fan.",
      "Fans make these worlds. They are fiction, and they are not connected to any artist or agency.",
      "Playing is free. Every account has a free AI model with no message limit.",
    ],
    discoverTag: "kpop",
  },
  {
    slug: "ai-otome-games",
    phrase: "AI otome game",
    title: "AI Otome Games - Play Free Online",
    description:
      "Play AI otome games free in your browser. Choose a story, write your own lines, and each love interest answers in their own voice.",
    h1: "AI otome games",
    intro: [
      "An AI otome game is a romance story told from the heroine's side. You write your own lines, and each love interest answers in their own voice.",
      "The game engine keeps how each character feels about you, so the route you end up on follows what you did.",
      "Playing is free. Every account has a free AI model with no message limit.",
    ],
    discoverTag: "女性向",
  },
];

/** The title of a tag page (/app/tag/<slug>), from the tag's English label. */
export function tagPageTitle(label: string): string {
  return `${label} AI Games & Roleplay`;
}
