---
title: "HTTP reference: the AI NPC API"
description: "The Yumina AI NPC API over plain HTTPS and JSON, for Unreal, C++, Lua, Rust or Python: player sign-in with PKCE, character turns, whole worlds, the player's own key, speech, limits and errors."
---

# HTTP reference

This page is the reference for calling Yumina's AI NPC API directly. Use it when your engine or language has no Yumina SDK: C++ (Unreal, custom engines), GDScript, Lua, Rust, Python. Everything the SDKs do is HTTPS and JSON, and this page lists each request: player sign-in, character turns, whole worlds, speech, hearing the player, limits and errors. The base URL is `https://yumina.io`.

## Sign the player in

Your game is a public OAuth client, so it has no secret. Use Authorization Code with PKCE (S256).

### Authorize URL

Open this URL in a browser, or hand it to the QR relay under [Scan to sign in](#scan-to-sign-in):

```
GET /api/auth/oauth2/authorize
  ?response_type=code&client_id=<client_id>
  &redirect_uri=<redirect>
  &scope=openid profile offline_access ai:chat wallet:read cards:read
  &code_challenge=<base64url(sha256(verifier))>&code_challenge_method=S256
  &state=<random, 16+ chars>
  &resource=https://yumina.io/api/ai/v1
```

`redirect` is one of three:

- `http://127.0.0.1:<port>/callback` with a port from 47613 to 47617, registered for every game
- Yumina's relay, `https://yumina.io/api/apps/link/callback`
- an https page you added to your game in the developer console

### Token

```
POST /api/auth/oauth2/token        (application/x-www-form-urlencoded)
grant_type=authorization_code&code=…&redirect_uri=…&client_id=…&code_verifier=…&resource=https://yumina.io/api/ai/v1
grant_type=refresh_token&refresh_token=…&client_id=…&resource=https://yumina.io/api/ai/v1
```

The response has `access_token` (valid 15 minutes), `refresh_token` and `expires_in`. The refresh token rotates on every use, so always keep the newest one. Reusing a spent one revokes the sign-in.

To sign the player out, call `POST /api/auth/oauth2/revoke` with `token`, `token_type_hint=refresh_token` and `client_id`.

### Scan to sign in

A game that can't open a browser can show a QR code that the player scans with their phone:

```
POST /api/apps/link   { "client_id": "…", "authorize_url": "<authorize URL with the relay as redirect_uri>" }
→ { "user_code": "ACDE-2345", "verification_uri": "https://yumina.io/l",
    "verification_uri_complete": "https://yumina.io/l/ACDE2345",
    "qr": { "size": 29, "rows": ["1111111010…", …] },
    "poll_token": "…", "interval": 2, "expires_in": 600 }
```

The authorize URL must carry `prompt=consent`. A scan always shows the consent screen with the code your game displays, so a QR code that someone else posted can't connect a player without their knowing. Show `user_code` and `verification_uri` next to the QR code for players who type the code by hand.

Draw each `qr.rows[r][c] == "1"` as a dark square, with a light border 4 squares wide. Then poll every `interval` seconds:

```
POST /api/apps/link/poll   { "poll_token": "…" }
→ { "status": "pending" } | { "status": "ready", "code": "…", "redirect_uri": "…" } | { "status": "denied" }   (410 when expired)
```

Exchange the code at the token endpoint with your verifier and the relay `redirect_uri`. The poll hands the code out once. A link expires after `expires_in` seconds (600), and polling it then returns 410 with `{ "status": "expired" }`. Poll more than 40 times a minute and you get 429 with `{ "status": "slow_down", "interval": 5 }`: wait `interval` seconds before the next poll.

`POST /api/apps/link` answers errors the OAuth way, `{ "error", "error_description" }`:

- `invalid_request` (400): `error_description` says what is wrong with the authorize URL: it must be Yumina's authorize URL for your `client_id`, with `response_type=code`, PKCE S256, `prompt=consent` and a `state` of 16 to 200 URL-safe characters. A `state` used before gets "This state was already used."
- `invalid_client` (400): unknown `client_id`, or the relay is not among your game's redirect URIs.
- `temporarily_unavailable` (503): try again shortly.

## Character turns

All calls below take `Authorization: Bearer <access_token>`.

```
POST /api/ai/v1/turns
{
  "character": "abigail",                         // your id for who is speaking; one memory per character per save
  "card": { "id": "<published card id>" },        // or { "world": { …a Yumina card… } }
  "text": "Morning! Anything warm?",              // what the player said, or a [stage direction]
  "inputs": { "hearts": 3, "weather": "foggy" },  // your manifest's inputs
  "allow": ["invite", { "id": "give_item", "params": { "item": { "enum": ["Bandage"] } } }],
                                                  // optional: actions your rules allow this turn; an object narrows
                                                  // a param for this turn ("enum" for strings, "min"/"max" for numbers)
  "blocked": { "give_gold": "Her purse is empty." },  // optional: why an action is out right now; the character declines with it
  "period": "y1-spring-3",                        // optional: for per-period limits
  "memory": { "head": "<head from the save, or null>" },
  "conversation": "<id from the last turn>",      // optional: continue it; omit to start a new one
  "results": [{ "turnId": "…", "action": "give_item", "applied": true, "note": "got a coffee" }],
  "language": "en",                               // optional: "en", "zh-Hans", "ja"… or a language name
  "model": "…",                                   // optional: an id from GET /models
  "manifest": { … },                              // optional: overrides the registered manifest
  "stream": true
}
```

Send one turn at a time per player and game, each with the memory head the previous one returned. A second turn sent while the first is still answering gets `429 request_in_progress`. The SDKs queue turns for you.

Without `stream`, the answer is `{ "turn": Turn }`. With `stream: true` it is server-sent events:

| Event | Data |
| --- | --- |
| `text` | `{ "delta": "…" }`: append it. `{ "replace": "…" }`: replace what you showed. Only the spoken line, never the model's bookkeeping. |
| `line` | `{ "text": "…" }`: the whole line, final. Show it now. Yumina is still checking what the line promised, so act on nothing until `turn`. |
| `turn` | `{ "turn": Turn }`: the finished turn. Apply actions and save the memory head from this one. |
| `error` | `{ "error": { "message", "code" } }` |

```json
Turn = {
  "id": "…", "character": "abigail", "conversation": "…",
  "text": "Up since four? You look it.",
  "choices": ["Thanks, Mira.", "Extra strong is right.", "What do I owe you?"],
  "outputs": { "friendship_delta": 5 },
  "action": { "id": "give_item", "params": { "item": "coffee" }, "status": "accepted" },
  "memory": { "head": "…" },
  "model": "…",
  "yumina": { "cost": 0.3, "balance": 1999.7 }
}
```

`action` is `null` when there is none. A refused action has `"status": "rejected"` and these fields:

- `code`: `limit`, `not_allowed`, `invalid_params`, `unknown_action` or `said_not_done`
- `reason`, in the request's `language`
- `params`, what the character asked for
- `said`, for `said_not_done` only: what the line handed over

Never apply a refused action. On its next turn the character is told it did not happen. To allow no action at all this turn, send `"allow": []`.

`card.world` is your game's own card, built at runtime. See [Characters your game builds](./cards).

### The player's own key

A player who set their Yumina account to their own AI key plays on it automatically: nothing is charged and `yumina.ownKey` is `true`. A game can also pass a key for one call, for any OpenAI-compatible chat API, without it being stored: put the key in the `X-Own-Key` header and say where it goes in the body:

```
POST /api/ai/v1/turns
X-Own-Key: <the player's API key>
{ …, "ownKey": { "url": "https://api.deepseek.com/v1", "model": "deepseek-chat" } }
```

This works on `/turns` and on the `/worlds/…` calls below. `url` must be reachable from the internet; a local model such as Ollama only works from the game itself. A card whose author keeps it on Yumina's models answers `card_needs_yumina_models` to a player on their own key.

## Whole worlds

A character turn is one person answering. A world is a whole card as its author built it: every AI in it answering in turn, the values they share, the card's behaviors and sounds, and the AIs your game calls by name. Your game keeps the `session` with its save and sends it back with each call; Yumina stores nothing about the world's play. The [JavaScript SDK](./javascript#a-whole-world) wraps these calls.

All four take `card` (`{ "id": "<published card id>" }` or `{ "world": { … } }`), need the `ai:chat` scope, and accept `X-Own-Key` with `ownKey`. The body is up to 8 MB for the card and 4 MB for the session.

```
POST /api/ai/v1/worlds/open
{ "card": { "id": "…" }, "variables": { "gold": 10 }, "greeting": 0 }
→ { "session": { "version": 1, "state": { … }, "history": [ … ] }, "events": [ … ],
    "ais": [{ "id": "…", "name": "Fortune Mushroom", "when": { … }, "returns": [ … ] }] }
```

Starts a world: the opening values (yours in `variables` written over the card's) and the card's greeting (`greeting` picks one, 0 to 99). No model call, nothing charged. `ais` lists the AIs the card declares.

```
POST /api/ai/v1/worlds/turns
{ "card": { … }, "text": "Evening. Anything warm?", "session": { … },
  "scene": { "scene": { "place": "the bar" }, "events": [{ "name": "lock_door", "when": "someone closes up" }] },
  "variables": { "hour": 22 }, "language": "en", "model": "…", "stream": false }
→ { "events": [ … ], "session": { … }, "model": "…", "yumina": { "cost": 0.6, "balance": 1999.4, … } }
```

One turn. `text` is 1 to 8,000 characters. `scene` is what your game shows right now (`scene`, a string or an object) and the story events the AIs may set off (`events`, each `{ name, when }`). `variables` are written into the session before the turn. Every AI that answers is one model call, charged on its own; `yumina.cost` is the sum.

With `stream: true` the answer is server-sent events: `text` (`{ ai, speaker, delta }` or `{ ai, speaker, replace }`: a line while it is written, never value changes), `events` (`{ events }`: what one AI's answer came to, as soon as it finishes), then `done` with the same body as above, or `error`.

An AI of the card that makes a picture or speech adds two events to `events`: `{ "type": "make", "ai", "name", "product": "picture" | "speech", "text" }` (what is to be made), then, when Yumina made it, `{ "type": "made", "ai", "name", "product", "url", "id", "assetId", "cost" }`. A picture still being drawn has `"url": null` and an `id` for `GET /api/ai/v1/images/{id}`. Pictures need the `ai:media` scope; without it only `make` comes back. The `ais` list that `POST /api/ai/v1/worlds/open` returns says what each AI `makes`.

```
POST /api/ai/v1/worlds/ai
{ "card": { … }, "ai": "Fortune Mushroom", "input": "Will it rain?", "session": { … } }
→ { "answer": { "text": "…", "fields": { … }, "fallback": false }, "skipped": null, "say": "…",
    "events": [ … ], "session": { … }, "model": "…", "yumina": { … } }
```

Calls one AI the card declares, by name or id. `input` is up to 16,000 characters. `answer.fields` holds the fields the card declares for it; `fallback` is true when every try failed and the card's fallback line stands in. `skipped` is `"cooldown"` when the AI is still cooling down.

```
POST /api/ai/v1/worlds/quiet
{ "card": { … }, "session": { … } }
→ { "reason": "not-due", "speaker": null, "spoke": false, "events": [], "session": { … } }
```

Call it from your game's idle clock: does an AI speak up in the silence? `reason` is `"none"` (no AI on the card does that), `"not-due"` (not yet) or `null` (one ran; `speaker` is `{ id, name }`). When none is due it answers at once and charges nothing.

Each event in `events` has a `type`:

| `type` | Fields |
| --- | --- |
| `line` | `speaker` (an AI's name, or null for the narrator), `voice`, `text` |
| `state` | `changes`: each `{ variableId, newValue, … }` |
| `event` | `name`: one of the story events you offered in `scene.events` |
| `audio` | `effects`: tracks the card cues |
| `notification` | `notifications`: what the card's behaviors want shown |
| `written` | `ai`, `name`, `text`: an AI behind the scenes wrote this for the other AIs |
| `archived` | `scenario`, `name`, `run`, `text`: a scenario ended and this is its memory |

## Other calls

| Call | Scope | Returns |
| --- | --- | --- |
| `GET /api/ai/v1/me` | wallet:read | name, username, balance, plan, defaultModel, plansUrl, voice |
| `GET /api/ai/v1/models` | ai:chat | the models the player can pick, in yumina.io's order |
| `GET /api/ai/v1/cards` | cards:read | published cards made for your game; the ones this player added on Game Mods come first, with `picked: true` |
| `GET /api/ai/v1/memory?character=…&head=…` | ai:chat | what a character remembers in that save, newest first |
| `GET /api/ai/v1/manifest` | ai:chat | the manifest your game runs with |
| `POST /api/ai/v1/chat/completions` | ai:chat | OpenAI-compatible chat, when you build prompts yourself |
| `GET /api/ai/v1/voices` | ai:chat | the voices a line can be read in: `id`, `name`, `language`, `gender` |
| `POST /api/ai/v1/speech` | ai:chat | a line read aloud (below) |
| `POST /api/ai/v1/images`, `POST /api/ai/v1/music` | ai:media | a picture or a piece of music (below) |
| `POST /api/ai/v1/transcriptions` | ai:chat | a recorded clip turned into text (below) |
| `POST /api/ai/v1/listen` | ai:chat | an open microphone in a browser: your WebRTC offer in, the answer out (below) |
| `POST /api/ai/v1/listen/usage` | ai:chat | how much speech one open-microphone session carried |

## Speech

To have a character's line read aloud:

```
POST /api/ai/v1/speech
{ "text": "Up since four? You look it.", "voice": "<id from GET /voices>", "language": "en" }
→ { "speech": { "url": "https://yumina.io/cdn/tts/…", "format": "mp3", "voice": "…", "cached": false },
    "yumina": { "cost": 0.4 } }
```

`text` is 1 to 1,000 characters. Leave `voice` out to get the default voice for `language`. Download the mp3 from `url` and play it. The same line in the same voice is made once. Asking again returns the same file with `"cached": true` and costs nothing.

Speech is paid the same way as a voice readout on yumina.io: on the player's own OpenRouter key when they use one, otherwise from their mushies (Yumina's credits). A player who has voice turned off in their Yumina settings gets `403 voice_off`, and nothing is made or charged. Show them the message and carry on with text.

`GET /me` says so ahead of time: `"voice": { "on": false, "settingsUrl": "https://yumina.io/app/settings?ask=voice#display" }`. When `on` is false, open `settingsUrl` in a new tab from the player's click. Yumina asks them there, and one yes turns voice readout on. Read `GET /me` again when they come back.

## Hearing the player

There are two ways to turn what the player says into text. Both are free for the player. One player gets 20 clips and sessions a minute in total, across yumina.io and every game.

### A recorded clip

```
POST /api/ai/v1/transcriptions        (multipart/form-data)
file=<the recording>   language=en   hint=Mira, Stardrop Saloon
→ { "text": "Morning! Anything warm?" }
```

`file` is up to 2 MB of webm, mp4, m4a, ogg, mp3, wav or aac. As 16 kHz mono 16-bit wav, that is about a minute. Its part must carry its `Content-Type`: `audio/webm`, `audio/mp4`, `audio/x-m4a`, `audio/ogg`, `audio/mpeg`, `audio/wav` or `audio/aac`. `language` is a code such as `en` or `zh-Hans`. Leave it out, or send one other than zh, en, ja, es, ko, fr, de, ru or pt, and the model works the language out. `hint` is up to 400 characters of names and unusual words, separated by commas.

This is the call for an engine with no browser: record, post the clip, and send `text` as the player's line.

### An open microphone

In a browser the microphone can stay open, and the words arrive while the player talks. Make an `RTCPeerConnection`, add the microphone track and a data channel named `oai-events`, then post your offer:

```
POST /api/ai/v1/listen
{ "sdp": "<your offer>", "language": "en", "hint": "Mira, Stardrop Saloon", "variant": "mini", "silenceMs": 450 }
→ 201   Content-Type: application/sdp   X-Voice-Model: gpt-4o-mini-transcribe
<the answer>
```

Set the body as the remote description, with `type: "answer"`. The sound goes from the browser straight to the transcription session, and no key reaches the page. Only `sdp` is required.

- `variant`: `mini` (the default) gives each line about half a second after the player stops. `4o` does the same with a larger model. `live` sends words while the player is still talking and no `completed` event: take the text once it has not changed for about half a second. It does not use `hint` or `silenceMs`.
- `silenceMs`: how long a silence ends an utterance, in milliseconds, from 200 to 1200. The default is 450.

Events arrive on the data channel as JSON:

| `type` | What it means |
| --- | --- |
| `input_audio_buffer.speech_started` | The player started talking. |
| `input_audio_buffer.speech_stopped` | The player stopped. |
| `conversation.item.input_audio_transcription.delta` | `delta` is more words for the utterance `item_id`. Append it. |
| `conversation.item.input_audio_transcription.completed` | `transcript` is that utterance, finished. |

Mute the microphone track while your game's own voices play, so they are not heard as the player. Close the connection when you stop listening, and after 15 minutes at the latest. Then report how much speech it carried, which is the time between each `speech_started` and its `speech_stopped`, with the model from `X-Voice-Model`:

```
POST /api/ai/v1/listen/usage   { "model": "gpt-4o-mini-transcribe", "speechMs": 8200 }
→ { "ok": true }
```

The report charges nothing. The JavaScript SDK does all of this in [`yumina.listen`](./javascript#hearing-the-player).

## Pictures and music

Both need the `ai:media` scope. Add it to the scopes you ask for at sign-in; the player sees one more line on the consent screen. The player pays, and what is made is kept in their Yumina library.

```
POST /api/ai/v1/images
{ "prompt": "a lighthouse at dusk, oil painting", "aspect": "16:9", "requestId": "scene-0042" }
```

```json
{
  "id": "scene-0042", "status": "succeeded",
  "images": [{ "url": "https://yumina.io/cdn/…", "assetId": "…" }],
  "model": "…",
  "yumina": { "cost": 21.6, "balance": 478.4, "paidBy": "player" }
}
```

- The call waits up to 45 seconds. A slower picture answers `202` with `"status": "running"`; read it with `GET /api/ai/v1/images/{id}` until it is `succeeded` or `failed`. Send `"wait": false` to get the `202` at once.
- `requestId` (8 to 64 letters, digits, `-` or `_`) is the picture's id and makes a retry safe: the same id never draws twice. Leave it out and Yumina makes one.
- `model` and `aspect` are optional. `GET /api/ai/v1/images/models` lists the models with what one picture is expected to cost.
- A failed picture has `"error": { "code": "…" }` and costs nothing.

```
POST /api/ai/v1/music
{ "prompt": "a slow harbor theme, piano", "length": "clip" }
```

```json
{ "music": { "url": "https://yumina.io/cdn/…", "assetId": "…", "seconds": 30, "format": "mp3" }, "yumina": { "cost": 48, "paidBy": "player" } }
```

`length` is `clip` (30 seconds, the default) or `full`. The call answers when the music is made.

### Picture, sound, video and 3D tools

```
GET  /api/ai/v1/media/tools        the tools, the inputs each takes, and maxCost
POST /api/ai/v1/media/quote        { "tool": "song", "inputs": { "prompt": "a sea shanty" } }  →  { "cost": 96, "allowed": true, "seconds": 60 }
POST /api/ai/v1/media              { "tool": "sfx", "inputs": { "prompt": "a heavy door creaks", "seconds": 4 }, "confirmMushies": 9.6, "requestId": "door-0001" }
GET  /api/ai/v1/media/{id}
```

```json
{
  "id": "door-0001", "tool": "sfx", "status": "succeeded",
  "outputs": [{ "url": "https://yumina.io/cdn/…", "assetId": "…", "kind": "audio" }],
  "yumina": { "cost": 9.6, "balance": 470.4, "paidBy": "player" }
}
```

- Same `ai:media` scope. The tools are the ones on Yumina's own workbench: sound effects, songs, a line in a named voice, removing a background, upscaling, a still turned into a talking video, a picture turned into a 3D model and more.
- A tool that takes a picture, sound or video takes the `assetId` of one of the player's files, such as one an earlier call gave back.
- The player agrees to every run's price. Call `quote`, show the player `cost`, and once they say yes send it as `confirmMushies`. Without it, or with another number, `POST /media` answers `402 confirm_required` with the price, and nothing is charged.
- If the price moved since the quote, the run answers `409 price_changed`. Quote again and ask again.
- One run may cost a player at most `maxCost` (1500 mushies). `quote` answers `allowed: false` for a dearer one, and `POST /media` refuses it with `402 price_too_high` before anything is charged.
- The call waits up to 20 seconds. A slower run answers `202` with `"status": "running"`; read it with `GET /media/{id}`. A failed run is refunded.

## Limits

| What | Limit |
| --- | --- |
| Character turns and world calls | 30 a minute per player and game. One at a time per player and game (`request_in_progress`) |
| Calls in flight across all games | 2 per player |
| `/worlds/quiet` | Its own 30 a minute, so an idle clock never uses up the player's turns |
| `/speech` | 30 a minute per player |
| `/images`, `/music` | 20 an hour each per player and game |
| Hearing the player | 20 clips and sessions a minute per player, across yumina.io and every game |
| QR poll | 40 a minute per link |

Over a limit you get 429 with a `Retry-After` header.

## Errors

Errors are `{ "error": { "message", "type", "code" } }`. Handle these codes:

| Code | Status | Do this |
| --- | --- | --- |
| `invalid_token`, `missing_token` | 401 | Refresh; if that fails, sign the player in again. |
| `insufficient_balance` | 402 | Tell the player and open `plansUrl` from `/me`. |
| `app_in_development` | 403 | Only you and your testers can sign in until the game is live. |
| `unknown_head` | 409 | The save's memory belongs to another account. Send no head to start fresh. |
| `rate_limit_exceeded`, `request_in_progress` | 429 | Wait `Retry-After` seconds. One turn at a time per player. |
| `invalid_manifest`, `invalid_request` | 400 | The message says which field. |
| `voice_off` | 403 | The player has voice turned off in Yumina. Keep the line as text. |
| `voice_input_unavailable` | 503 | Speech-to-text is not running. Let the player type. |
| `unsupported_audio_format` | 415 | Send webm, mp4, m4a, ogg, mp3, wav or aac, with its `Content-Type`. |
| `request_too_large` | 413 | The body is over the limit. A clip is at most 2 MB. |
| `provider_error`, `timeout`, `rate_limited`, `bad_request` | 502, 504, 429 | The model behind the call failed, took too long or was busy. Try again. |
| `app_not_reviewed` | 403 | Until your game is live, it plays only cards you or your testers published. |
| `card_not_found` | 404 | No published card with this id. |
| `card_not_for_this_game` | 403 | The card was not made for your game. Its author sets the game in Studio. |
| `card_rating` | 403 | Only all-ages cards play inside games. |
| `club_only` | 403 | The card is for its creator's club members. The player joins the club on yumina.io. |
| `invalid_card` | 400 | `card.world` is missing something; the message says what. |
| `card_too_large` | 413 | The card in `card.world` is too big. |
| `model_not_available` | 400 | The player's plan can't use that `model`. Pick one from `GET /models`. |
| `empty_reply` | 502 | The model returned nothing. Nothing was charged; try again. |
| `card_needs_yumina_models` | 403 | The player is on their own key and the card's author keeps it on Yumina's models. The player switches AI to Yumina in their settings. |
| `own_key_url` | 400 | `X-Own-Key` came without `ownKey`, or the `url` can't be used. |
| `own_key_model_missing` | 400 | The player's account uses its own key but no model is picked there. |
| `own_key_unavailable` | 400 | The player's own key can't run that model. |
| `own_key_rejected` | 400 | The player's provider turned the key down. Show them the message. |
| `own_key_no_credit` | 400 | The player's key has no credit left. |
