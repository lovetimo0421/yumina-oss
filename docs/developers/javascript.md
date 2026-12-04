---
title: "JavaScript SDK for AI characters in web games"
description: "The @yumina.io/games JavaScript SDK puts AI NPCs in web games, Electron and Node 18+: sign-in, character turns, memory in the save, voice. No dependencies."
---

# JavaScript SDK

`npm install @yumina.io/games`. Its source is in [`packages/games`](https://github.com/lovetimo0421/yumina-oss/tree/main/packages/games), under Apache-2.0.

`@yumina.io/games` runs in browsers (web games, itch.io, Electron renderers, game engines that export to the web) and in Node 18+ (Electron main, multiplayer servers, tools). No dependencies.

## Set up

```js
import { Yumina, Card } from "@yumina.io/games";

const yumina = new Yumina({ clientId: "ym_…", language: "en" });
```

In a browser the refresh token is kept in `localStorage`; elsewhere in memory unless you pass a `tokenStore` (`{ load(), save(token) }`).

## Sign in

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

`turn.choices` holds three replies in the player's voice. `mira.endConversation()` when the player walks away.

A refused action has `accepted: false` and a `code` (`limit`, `not_allowed`, `invalid_params`, `unknown_action`, `said_not_done` with `said`): never apply it, and add a word of narration, since the character's line already promised it. `turn.raw` is the turn as the server sent it. See [actions](./concepts#actions-the-ai-proposes-your-game-decides).

## Save and load

```js
save.yumina = yumina.save();     // when the game saves
yumina.load(save.yumina);        // when a save is loaded (null for a new game)
```

`yumina.save()` is one plain object with everything Yumina needs kept for that save: the characters' memory and every world's session. Call `yumina.load` whenever a save is loaded, before anyone speaks; until then the client still holds the last game played.

## Voice

```js
const { url } = await yumina.speak(turn.text, { voice: voiceId });   // an mp3 to play
const voices = await yumina.voices();                                // id, name, language, gender
```

A player who has voice turned off in Yumina gets a `YuminaError` with code `voice_off`. Keep the line as text.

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
- `model` is needed unless one is picked in the server's Settings → AI.
- Voice (`speak`, `voices`) is not there yet.

The server only answers its own machine. To let players reach it from elsewhere, put your own sign-in in front of it.

## A whole world

A character is one person answering. A world is the whole card as its author built it in the editor: every AI in it answering in turn, the values they share, the card's behaviors and sounds, and the AIs your code calls by name. Your game draws it; Yumina runs it.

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

Value changes are never typed out, and AIs behind the scenes are not typed out at all: you only hear what they came to. The `line` event is the final text; replace what `onText` showed with it.

Each event has a `type`:

| `type` | What to do |
| --- | --- |
| `line` | Show `text`. `speaker` is the AI's name, or null for the narrator. |
| `state` | Values changed: `changes[].variableId`, `newValue`. |
| `event` | An AI set off one of the story events you offered in `scene.events`. |
| `audio` | Tracks the card cues. |
| `notification` | What the card's behaviors want shown. |
| `written` | An AI behind the scenes wrote `text` for the other AIs. Show it (a ledger, a chronicle) or ignore it. |
| `archived` | A scenario ended and `text` is its memory. From now on the AIs read that in place of the scenario's lines. Show it (a chapter recap) or ignore it. |

On yumina.io the card must be published for your game, as with a character. Every AI in it runs on the model the player chose, and each AI's answer is charged to the player on its own, so `turn.cost` is the sum. On your own server the server's keys pay and an AI may run on the model its card names.

AIs that work behind the scenes (every few turns, on a condition, after another AI, when a scenario ends) run after the ones that answer the player, in the same turn.

An AI that speaks up when the player goes quiet runs when you call `world.quiet()`. Call it from your game's own clock while the player is idle. Until an AI has waited as long as its card says, the call returns at once with no model call and no charge.

## Errors

Calls throw `YuminaError` with `status`, `code`, `needsSignIn` and `needsMushies`.
