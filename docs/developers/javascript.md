---
title: "JavaScript SDK for AI characters in web games"
description: "The @yumina.io/games JavaScript SDK puts AI NPCs in web games, Electron and Node 18+: sign-in, character turns, memory in the save, voice. No dependencies."
---

# JavaScript SDK

`@yumina.io/games` is the JavaScript SDK for Yumina characters. Use it in a browser (web games, itch.io, Electron renderers, game engines that export to the web) or in Node 18+ (Electron main, multiplayer servers, tools). This page covers sign-in, character turns, saving, voice, hearing the player, your own server and whole worlds.

```
npm install @yumina.io/games
```

The package has no dependencies. Its source is in [`packages/games`](https://github.com/lovetimo0421/yumina-oss/tree/main/packages/games), under Apache-2.0.

## Set up

```js
import { Yumina, Card } from "@yumina.io/games";

const yumina = new Yumina({ clientId: "ym_…", language: "en" });
```

`language` is the language characters reply in. A browser keeps the refresh token in `localStorage`. Elsewhere it stays in memory unless you pass a `tokenStore` (`{ load(), save(token) }`).

## Sign in

There are three ways to sign the player in. Use the one that fits where your game runs.

```js
// Web game: send the page to yumina.io and back. Add this page's URL to your game's redirect URIs.
if (!(await yumina.isSignedIn())) await yumina.signInWithRedirect(location.origin + "/play");
// …and on that page, before anything else:
await yumina.handleRedirect();

// Anywhere (kiosk, TV, Electron, Node): scan to sign in.
const link = await yumina.startQrSignIn();
drawQr(link.qr.rows);                 // rows[r][c] === "1" is a dark square
await link.wait();

// Node / Electron main: the system browser and a loopback port.
await yumina.signInWithLoopback((url) => shell.openExternal(url));
```

## Talk

```js
const mira = yumina.character("mira", Card.id(cardId));   // or Card.inline(cardObject)

const turn = await mira.say("Morning! Anything warm?", {
  inputs: { hearts: 3, weather: "foggy" },
  allow: [{ id: "give_item", params: { item: { enum: npc.carrying } } }],   // or plain ids: ["give_item"]
  blocked: { invite: "You are working until five." },                     // why an action is out right now
  period: "spring-3",
  onText: (line) => (bubble.textContent = line),            // streams, clean
  // onLine: (line) => showDialogue(line),                   // or: the whole line once final, before the turn resolves
});

if (turn.action?.accepted && turn.action.id === "give_item") {
  const ok = inventory.add(turn.action.params.item);
  mira.report(turn, ok, ok ? "the player got it" : "backpack full");
}
```

The turn holds:

| Field | What it is |
| --- | --- |
| `turn.text` | The character's line. |
| `turn.choices` | Three replies in the player's voice. Empty after a rejected action. |
| `turn.outputs` | The values the character set for your manifest's outputs. |
| `turn.action` | The action the character proposed, or `null`. |
| `turn.cost`, `turn.balance` | What the turn cost the player and what they have left, or `null` when the server does not report them. |
| `turn.raw` | The turn as the server sent it. |

Call `mira.endConversation()` when the player walks away. The next line then starts a new conversation.

A rejected action has `accepted: false` and a `code`: `limit`, `not_allowed`, `invalid_params`, `unknown_action`, or `said_not_done` (with `said`). Never apply it. Add a word of narration, because the character's line already promised it. See [actions](./concepts#actions-the-ai-proposes-your-game-decides).

## Save and load

```js
save.yumina = yumina.save();     // when the game saves
yumina.load(save.yumina);        // when a save is loaded (null for a new game)
```

`yumina.save()` is one plain object with everything Yumina needs kept for that save: the characters' memory and every world's session. Call `yumina.load` whenever a save is loaded, before anyone speaks. Until then the client still holds the last game played.

## Voice

```js
const { url } = await yumina.speak(turn.text, { voice: voiceId });   // an mp3 to play
const voices = await yumina.voices();                                // id, name, language, gender
```

A player who has voice turned off in Yumina gets a `YuminaError` with code `voice_off`. Keep the line as text.

To know before a line fails, read `(await yumina.me()).voice`. It is `{ on, settingsUrl }`. When `on` is false, open `settingsUrl` in a new tab from the player's click. Yumina asks them there, and one yes turns voice readout on. Call `yumina.me()` again when they come back.

## Hearing the player

In a browser, `listen` opens the microphone and gives you the player's words while they talk:

```js
const mic = yumina.listen({
  hint: "Mira, Stardrop Saloon",                          // names and unusual words to expect
  onEvent: (e) => {
    if (e.k === "partial") caption.textContent = e.text;  // the words so far
    if (e.k === "final" && e.text) void talk(e.text);     // one utterance, finished
    if (e.k === "level") ring.style.opacity = e.v;        // loudness, 0 to 1
  },
});

async function talk(text) {
  const turn = await mira.say(text);
  mic.pause(true);                                        // so the character's own voice is not heard as the player
  try { await play((await yumina.speak(turn.text)).url); }
  finally { mic.pause(false); }
}

const result = await mic.ended;                           // after mic.stop(), or when it could not run
if (!result.ok) showTextBox(result.reason);
```

`onEvent` gets these:

| `k` | What it means |
| --- | --- |
| `ready` | The microphone is open. `model` names the transcription model. |
| `speech`, `pause` | The player started talking, and stopped. |
| `partial` | `text` is the words so far for one utterance. The `id` stays the same until its `final`. |
| `final` | `text` is that utterance, finished. Send this one to `say`. |
| `level` | `v` is the input loudness from 0 to 1, for an "I'm listening" ring. |

`mic.ended` never rejects. It resolves `{ ok: true }` after `mic.stop()`. When a session could not run it resolves `{ ok: false, reason }`:

| `reason` | What happened |
| --- | --- |
| `denied` | The player or the browser refused the microphone. |
| `unsupported` | There is no microphone or no WebRTC here. Node always gets this. |
| `unavailable` | This server has no speech-to-text. Your own server always gets this. |
| `rate-limited` | Too many sessions in one minute. Wait, then open it again. |
| `busy` | This client already has a session open. One runs at a time. |
| `error` | Anything else, such as a signed-out player or a dropped connection. |

The options:

| Option | What it does |
| --- | --- |
| `language` | The language the player speaks, such as `"en"` or `"zh-Hans"`. Defaults to the client's `language`. |
| `hint` | Up to 400 characters of names and unusual words, separated by commas, so they are heard right. |
| `variant` | `"mini"` (the default) gives each line about half a second after the player stops. `"4o"` does the same with a larger model. `"live"` sends words while the player is still talking and no `final`: take a `partial` once its `text` has not changed for about half a second. It does not use `hint` or `silenceMs`. |
| `silenceMs` | How long a silence ends an utterance, in milliseconds, from 200 to 1200. The default is 450. |

A session closes itself after 15 minutes and resolves `{ ok: true }`. Open another one to keep listening.

Where `listen` cannot run, or for a push-to-talk button, record a clip yourself and send it:

```js
const text = await yumina.transcribe(blob, { hint: "Mira, Stardrop Saloon" });   // a MediaRecorder blob
```

The clip is up to 2 MB of webm, mp4, m4a, ogg, mp3, wav or aac, with its `type` set. A minute from a `MediaRecorder` is well under that. `transcribe` also works in Node.

Hearing the player is free for the player. One player gets 20 clips and sessions a minute in total, across yumina.io and every game.

## Pictures and music

A game can ask Yumina to draw a picture or make a piece of music. The player pays, and what is made is also kept in their Yumina library. Ask for the permission when you create the client; players then see one more line when they sign in.

```js
const yumina = new Yumina({ clientId: "your-client-id", media: true });

const scene = await yumina.picture("a lighthouse at dusk, oil painting", { aspect: "16:9" });
if (scene.status === "succeeded") show(scene.urls[0]);      // scene.cost: what the player paid

const theme = await yumina.music("a slow harbor theme, piano");   // a 30-second clip
play(theme.url);
```

- A picture takes from a few seconds to a minute or two. `picture()` waits for it. With `wait: false` it resolves at once as `running`, and `pictureStatus(id)` reads it later.
- Give `picture()` your own `requestId` to make a retry safe: the same id never draws twice.
- `music()` makes a 30-second clip, or a whole piece with `length: "full"`.
- A picture that fails costs nothing. `scene.error` says why.
- Check `await yumina.supports("images")` and `supports("music")` first: your own server cannot make either yet.

### Picture, sound, video and 3D tools

The media tools on Yumina are one call: sound effects, songs, a line in a named voice, removing a background, upscaling, a talking video, a 3D model and more. `mediaTools()` lists them with the inputs each takes. The player agrees to each run's price, and one run may cost at most 1500 mushies.

```js
// the player agrees to each price first
const { cost } = await yumina.mediaQuote("sfx", { prompt: "a heavy wooden door creaks open", seconds: 4 });
if (await askPlayer(`Make this sound for ${cost} mushies?`)) {
  const door = await yumina.media("sfx", { prompt: "a heavy wooden door creaks open", seconds: 4 }, { confirmMushies: cost });
  play(door.outputs[0].url);
}

// tools chain: a tool that needs a picture takes an id an earlier call gave back
const clean = await yumina.media("remove-bg", { image: scene.assetIds[0] });
```

- The player agrees to every run's price: `mediaQuote(tool, inputs)` gives `cost`; show it, and pass it as `confirmMushies` once they say yes. Without it the run is refused with `confirm_required` and nothing is charged.
- One run may cost a player at most `maxCost` mushies (from `mediaTools()`, 1500).
- Quick tools resolve when done. Slow ones are read until done, or pass `wait: false` and call `mediaStatus(id)` later.
- A failed run is refunded. `error` says why.

## Your own server

The open-source edition answers the same calls on the machine it runs on. Start it with `pnpm start`, add an API key in its Settings, and point the SDK at it:

```js
const yumina = new Yumina({ clientId: "my-game", baseUrl: "http://localhost:3000", selfHosted: true });
const mira = yumina.character("mira", Card.id("<card id>"));
const turn = await mira.say("Morning!", { model: "openai/gpt-4o-mini" });
```

What differs from yumina.io:

- There is no sign-in and no balance. The server's own keys pay, and `turn.cost` is 0.
- `Card.id(id)` names a card made in that server's editor, published or not. Edit the card and the next turn plays the new version.
- `clientId` is any short name for your game. Two names keep two separate memories.
- `model` is needed unless one is picked in the server's Settings → AI Config.
- There is no model list: `yumina.models()` fails. Name the model in `say`, or pick one in the server's Settings → AI Config.
- Voice (`speak`, `voices`) is not there. Neither is hearing the player: `listen` ends with `unavailable`, and `transcribe` throws `voice_input_unavailable`.

The server only answers its own machine. To let players reach it from elsewhere, put your own sign-in in front of it.

## A whole world

A character is one person answering. A world is the whole card as its author built it in the editor: every AI in it answering in turn, the values they share, the card's behaviors and sounds, and the AIs your code calls by name. Yumina runs the world and your game draws it.

```js
const world = yumina.world(Card.id("<card id>"));

const opened = await world.open();                       // the card's greeting; no model call
play(opened.events);

const turn = await world.say("Evening. Anything warm?", {
  scene: { scene: { place: "the bar" }, events: [{ name: "lock_door", when: "someone closes up for the night" }] },
});
play(turn.events);                                       // in order
hud.trust = turn.variables.trust;

const fortune = await world.callAi("Fortune Mushroom", "Will it rain?");
show(fortune.answer.fields);                             // the fields the card declares for that AI

const idle = await world.quiet();                        // from your idle clock, every few seconds
if (idle.events.length) play(idle.events);               // a quiet AI spoke up, or moved a value

save.yumina = yumina.save();                             // when the game saves: worlds and characters together
yumina.load(save.yumina);                                // when a save is loaded
```

A turn with several AIs takes several model calls. To show it as it happens, pass `onText` (a line while it is being written) and `onEvents` (what each AI's answer came to, as soon as it finishes):

```js
await world.say("Evening. Anything warm?", {
  onText: (line, speaker) => bubble.show(speaker ?? "Narrator", line),   // the whole line so far
  onEvents: (events) => play(events),                                    // then its final line and changes
});
```

`onText` never carries value changes. An AI that works behind the scenes sends nothing to `onText`, so you only get its result in `onEvents`. The `line` event is the final text. Replace what `onText` showed with it.

Each event has a `type`:

| `type` | What to do |
| --- | --- |
| `line` | Show `text`. `speaker` is the AI's name, or null for the narrator. |
| `state` | Values changed: `changes[].variableId`, `newValue`. |
| `event` | An AI set off one of the story events you offered in `scene.events`. `name` says which. |
| `audio` | Tracks the card cues, in `effects`. |
| `notification` | What the card's behaviors want shown, in `notifications`. |
| `written` | An AI behind the scenes wrote `text` for the other AIs. Show it (a ledger, a chronicle) or ignore it. |
| `archived` | A scenario ended and `text` is its memory. From now on the AIs read that in place of the scenario's lines. Show it (a chapter recap) or ignore it. |
| `make` | An AI that makes a picture or speech wrote what is to be made: `product` and `text` (the description, or the line). |
| `made` | What Yumina made for the `make` before it: `url` to show or play. A picture not finished yet has `url: null` and an `id` for `pictureStatus(id)`. |

On yumina.io the card must be published for your game, as with a character. Every AI in it runs on the model the player chose, and each AI's answer is charged to the player on its own, so `turn.cost` is the sum. On your own server the server's keys pay and an AI may run on the model its card names.

AIs that work behind the scenes (every few turns, on a condition, after another AI, when a scenario ends) run after the ones that answer the player, in the same turn.

An AI that speaks up when the player goes quiet runs when you call `world.quiet()`. Call it from your game's own clock while the player is idle. Until an AI has waited as long as its card says, the call returns at once with no model call and no charge.

### AIs that paint or speak

A card can have an AI that makes a picture, or one whose line is spoken aloud. Your game does not call an image or voice service for them: the AI writes what is to be made and Yumina makes it.

```js
const { events } = await tavern.callAi("Painter", "the lighthouse at dusk");
const picture = events.find((e) => e.type === "made" && e.product === "picture");
if (picture?.url) show(picture.url);
```

- You always get a `make` event with the description or the line. A `made` event follows it when Yumina made it.
- Speech is made for any signed-in player with voice turned on. Pictures need the media permission (`media: true`).
- A painter that works behind the scenes every turn does not hold the turn up. Its `made` event may have `url: null` and an `id`; read it with `pictureStatus(id)`.
- When there is no `made` event (your own server, or the player did not allow pictures), you still have the description and can draw it your own way, or show nothing.

## Other calls

| Call | What it returns |
| --- | --- |
| `yumina.me()` | The player: name, balance, plan, default model, `plansUrl`, where they top up, and `voice`, whether they have voice readout on. |
| `yumina.models()` | The models this player can pick. Pass an id as `model` in `say`. |
| `yumina.cards()` | Published cards made for your game. The ones this player picked come first. |
| `mira.remembers()` | What this character remembers in the current save, newest first. |
| `yumina.signOut()` | Disconnects the game from the player's account on this device. |

## Errors

Calls throw `YuminaError` with `status` and `code`. `needsSignIn` is true when the player has to sign in again. `needsMushies` is true when the player is out of balance: send them to `(await yumina.me()).plansUrl`. The codes are in the [HTTP reference](./http#errors).
