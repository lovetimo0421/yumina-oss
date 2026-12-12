---
title: "How an AI NPC turn works in Yumina"
description: "How an AI NPC turn works: one HTTP call with your game's manifest and inputs, actions your game checks and applies, and memory that follows the save file."
---

# How it works

This page explains what happens in a character turn: the manifest, actions, memory, cards, sign-in and billing. Read it before you use an SDK, or if you call the [HTTP API](./http) yourself.

A character turn is one HTTP call. Your game says who is speaking, what the player said, and what the game knows right now. Yumina runs the character on its servers with the save's memory. It answers with the line, three suggested replies, the values your game reads back, and at most one action for your game to apply.

```
game ──► POST /api/ai/v1/turns { character, card, text, inputs, allow, period, memory.head, results }
     ◄── { text, choices, outputs, action, memory.head }          (or streamed as server-sent events)
```

Your game never sees the card's prompt. Any published card made for your game can therefore play inside it, including cards whose authors keep their lore private, as on yumina.io.

## The manifest

The manifest is a JSON document that says what your game sends a character each turn, what it reads back, and what a character may ask it to do. Every character in your game runs under it. Register it on your game's page (**Developers → your game → Manifest**). Every version is kept.

```json
{
  "version": 1,
  "game": { "id": "steam:413150", "name": "Stardew Valley" },
  "rules": "What every character in this game knows, and how they speak.",
  "inputs": [
    { "id": "hearts", "type": "number", "description": "Friendship hearts with the player, 0 to 14.", "example": 3 }
  ],
  "outputs": [
    { "id": "friendship_delta", "type": "number", "min": -20, "max": 20, "description": "Friendship this line earns or costs." }
  ],
  "actions": [
    {
      "id": "give_item",
      "description": "Hand the player something you would plausibly have on you.",
      "params": { "item": { "type": "string", "enum": ["coffee", "a daffodil"] } },
      "limits": { "perPeriod": 1 }
    }
  ],
  "choices": 3
}
```

| Part | What it does |
| --- | --- |
| `game.id` | `steam:<appid>`, or a lowercase slug. Cards declare the same id to be playable in your game. |
| `rules` | Shown to every character before their own card: the world, the tone, length limits. |
| `inputs` | What your game sends each turn. The character reads them and can't change them. `example` is what Studio playtests with. |
| `outputs` | Numbers, strings or booleans the character sets each turn. Clamped to `min`/`max`, reset to `default` every turn. |
| `actions` | What a character may ask your game to do. Parameters are checked (types, ranges, `enum`), and so are the limits. An action can also carry `when`, conditions on your inputs (`{ "input": "hearts", "min": 2, "reason": "you barely know the player" }`), and `onlyWhenAsked: true`, so the character never offers it unasked. |
| `choices` | How many suggested replies to write in the player's voice (0 to 5). |

Card authors write only the person. The manifest adds its rules, inputs, outputs and actions to the card on every turn, so a writer cannot break your game by renaming a variable.

While you iterate you can send the manifest with each turn instead (`YuminaOptions.Manifest`, or `manifest` in the request). That works for you and your testers with your own cards. Players always run the version Yumina reviewed when it made your game live. Newer versions reach only your team until the next review.

## Actions: the AI proposes, your game decides

Each turn the character may propose one action. Yumina checks it before you see it:

1. Is it an action of this game, with valid parameters?
2. Did your game allow it this turn? Send `allow: ["give_item"]` to apply your own rules (hearts, story flags, inventory). Leave `allow` out to allow every action. `allow: []` allows none.
3. Are its parameters within this turn's range? When what a character can give depends on the moment, such as what this NPC carries, narrow the parameter in `allow`: `{ "id": "give_item", "params": { "item": { "enum": ["Bandage", "Rice wine"] } } }`. The character sees only those values, and any other is refused. Numbers take `min` and `max`.
4. Is it within its limits? `perConversation` counts this conversation. `perPeriod` counts the current `period` you send (a day, a week, a run). Both count from the save's own memory, so loading an older save gives the limits back.

### What the character is told

Yumina tells the character what it can't do this turn, and why: a spent limit, an action your `allow` leaves out, an empty pocket. The character can then turn the player down in its own words instead of promising. Send your own reasons in `blocked`: `{ "give_item": "you barely know the player" }`.

The character's words and its action must agree. Handing something over in words means proposing that action in the same reply.

### Rejected actions

`action.status` is `"accepted"`, or `"rejected"` with a `code` and a `reason`:

| `code` | Meaning |
| --- | --- |
| `limit` | Used up for this conversation or this period |
| `not_allowed` | Your game doesn't allow it this turn (left out of `allow`, or in `blocked`) |
| `invalid_params` | Bad parameters, or a value outside this turn's range |
| `unknown_action` | Not an action in your manifest |
| `said_not_done` | The character's line handed something over without proposing the action ([see below](#a-line-that-promises-without-proposing)) |

Never apply a rejected action, and always handle it. The line may already have promised it, so add a word of narration ("He pats his empty sleeve."). That turn comes with no suggested replies, because replies written for the promise would carry it on. The character's next line is told it did not happen.

A rejected action keeps the `params` the character asked for. For `said_not_done`, a narrowed parameter holds the one value that matches what was said, when exactly one does.

### A line that promises without proposing

Small models sometimes hand something over in words ("take it") without proposing the action. When your game has actions and a turn proposed none, Yumina reads the line once more with a small model. If the line promised one of your actions, you get that action back as `rejected` with code `said_not_done`, and `said` holds what it handed over, in the character's words.

The check runs only on turns that proposed no action. It is a small extra call on the player's mushies (about 0.1 to 0.2, an eighth to a quarter of a turn on the default model) and adds a moment before the turn ends.

### Accepted actions: apply, then report

Apply an accepted action your way, then report what happened: `Report(turn, applied, note)` in C#, `report` in JavaScript, `results` over HTTP. The character's next line is told. An action you report as not applied does not count toward its limits. One you never report (the player quit first) counts as done.

## Memory follows the save

Memory is a chain: each turn points at the one before it. Your game keeps only the newest id, `memory.head`, in its save file.

- New game: send no head.
- After each turn, store the new head. The SDKs hold it for you: `Memory.Head` in C#, `yumina.save()` in JavaScript.
- Load a save: send the head stored in it. With an SDK, call `Memory.Load(head)` (C#) or `yumina.load(saved)` (JavaScript) after loading, before the next line.

Loading an older save hands Yumina an older head, and every character remembers what happened up to that save. A branch the player never saved is never mixed in. One head covers every character in the save.

The memory belongs to the player's Yumina account, so it is the same on every device, and it is deleted with the account. A head from a different account is refused (`unknown_head`). The SDKs then start that save's memory fresh.

## Cards

A character runs a Yumina card: a published one (`card: { id }`) or your game's own (`card: { world: { … } }`, up to 256 KB). Your game can build its own card at runtime, which is how games with generated characters work. See [Characters your game builds](./cards). The Stardew example builds each villager's card from the player's installed game, so nothing copyrighted ships with the mod.

Writers make cards for your game in Yumina Studio. They open the card's **Game interface**, turn on **This card is a character in a game**, and enter your game's id. `GET /cards` lists the published, all-ages cards with your id, for an in-game character picker. Until your game is live it plays only cards you or your testers published. Other authors' cards always run under the manifest Yumina reviewed, never one sent inline.

## Signing in

Your game is a public OAuth 2.1 client, so it has no secret to protect. Players sign in with Authorization Code + PKCE.

| Where | How |
| --- | --- |
| PC, Mac, Linux | `SignInWithBrowserAsync` (C#) or `signInWithLoopback` (Node) opens yumina.io and listens on `127.0.0.1:47613–47617` for the code (RFC 8252). |
| Anywhere | `StartQrSignInAsync` / `startQrSignIn` returns a QR code (as a grid of squares) and a short code. The player signs in on their phone and the game polls. Use it on Steam Deck, consoles, VR, TVs, or in full screen. |
| Web games | `signInWithRedirect` / `handleRedirect` with your page's https URL added to the game's redirect URIs. |

The SDK keeps a refresh token and holds short-lived access tokens in memory. The C# file store encrypts the refresh token with DPAPI on Windows. A browser keeps it in `localStorage`. Refresh tokens rotate on every use. Players see your game under **Settings → Account → Connected apps** and can disconnect it at any time, which ends its access at once.

## Who pays

The player pays, in mushies (Yumina's credits). Each turn is charged to the player's own Yumina wallet at the model's real cost, and only when a reply was delivered. Players also earn free mushies from Yumina's daily quests. A turn that fails with `insufficient_balance` should send the player to `plansUrl`.

Players who set their Yumina account to use their own AI key (**Settings → AI Config**) play on that key instead and are charged nothing. They get the model they picked there, the game's `model` is ignored, and the turn's `yumina.ownKey` is `true`. Cards whose author keeps them on Yumina's models answer such players with `card_needs_yumina_models`.

You pay nothing either way.

## Going live

A new game is **in development**: only you and up to 50 testers (by Yumina username) can sign in, on their own mushies. When it's ready, upload your manifest and **submit for review**. Yumina checks what characters may do in your game and opens it to every player.

Your game's page shows turns, players and model cost for the last 30 days. The **Turn log** shows every turn you and your testers played (what your game sent, what came back, what it cost), so you can find out why a character did or didn't act. Players' own conversations never show there.
