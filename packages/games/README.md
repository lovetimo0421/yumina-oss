# @yumina.io/games

Put AI characters in your game. The player signs in with their Yumina account and their own balance pays for the AI, so your build holds no model key and you get no AI bill.

```
npm install @yumina.io/games
```

Runs in browsers and in Node 18 or later. No dependencies.

## A talking character

```js
import { Yumina, Card } from "@yumina.io/games";

const yumina = new Yumina({ clientId: "ym_…", language: "en" });

// Sign the player in. On a PC this shows a code they scan with their phone.
if (!(await yumina.isSignedIn())) {
  const link = await yumina.startQrSignIn();
  drawQr(link.qr.rows);                 // rows[r][c] === "1" is a dark square
  await link.wait();
}

const mira = yumina.character("mira", Card.inline({
  name: "Mira",
  entries: [{ content: "You are Mira, who runs the saloon. Dry, kind underneath." }],
}));

const turn = await mira.say("Morning! Anything warm?", {
  inputs: { hearts: 3 },
  onText: (line) => (bubble.textContent = line),
});

if (turn.action?.accepted && turn.action.id === "give_item") {
  const ok = inventory.add(turn.action.params.item);
  mira.report(turn, ok, ok ? "the player got it" : "backpack full");
}

save.yumina = yumina.save();   // when the game saves
yumina.load(save.yumina);      // when a save is loaded (null for a new game)
```

Get a `clientId` by registering your game at [yumina.io/app/developer](https://yumina.io/app/developer). The full guide is in [the developer docs](https://docs.yumina.io/developers/javascript).

Using a coding assistant? Point it at [`AGENTS.md`](AGENTS.md) in this package first. It tells the assistant what Yumina already does, so it does not write its own prompt and memory code.

## What it does

| Call | Does |
| --- | --- |
| `signInWithRedirect(url)`, `handleRedirect()` | Web game: send the page to Yumina and back |
| `startQrSignIn()` | Anywhere: a code the player scans |
| `signInWithLoopback(open)` | Node or Electron: the system browser and a local port |
| `character(id, card).say(text, options)` | One turn: the line, replies, outputs, one checked action |
| `character.report(turn, applied, note)` | Tell the character what your game did with its action |
| `world(card).open()`, `.say(text, options)`, `.callAi(name, input)` | A whole card: every AI in it, shared values, AIs called by name |
| `save()`, `load(saved)` | One object for your save file: characters' memory and every world's session |
| `speak(text, { voice })`, `voices()` | Have a line read aloud |
| `picture(prompt)`, `music(prompt)` | A picture or a piece of music, paid by the player and kept in their library (`media: true`) |
| `media(tool, inputs)`, `mediaTools()`, `mediaQuote()` | Picture, sound, video and 3D tools: sound effects, songs, voices, upscaling, a talking video, a 3D model |
| `listen({ onEvent })` | Browser: open the microphone and get the player's words while they talk |
| `transcribe(blob)` | One recorded clip to text, for push-to-talk or where `listen` cannot run |
| `me()`, `models()`, `cards()` | The player (balance, plan, whether voice is on), their models, cards made for your game |
| `capabilities()`, `supports(feature)` | What this host can do, asked once with no sign-in |

Calls throw `YuminaError` with `status`, `code`, `needsSignIn` and `needsMushies`.

## License

Apache-2.0.
