# What stays the same

A game you ship today has to keep working. This page says what Yumina promises so that it does, and how a game finds out what a host can do.

## The promise

- **Everything under `/api/ai/v1` keeps working.** A field in a response today stays, with the same meaning. A request your game sends today keeps being accepted.
- **New things are added, never swapped in.** A new feature is a new field, a new event type or a new endpoint. Ignore what you do not know.
- **A card from any version still loads.** Cards are converted forward when they are read. You do not re-export old cards.
- **If the promise ever has to break**, it becomes a new version beside this one (`/api/ai/v2`) and version 1 keeps being served.

The requests and fields games rely on are pinned by tests in the server, so a change that would break a shipped game fails before it is merged.

## What to write so it holds

- Read the fields you need and ignore the rest.
- Handle an event `type` you do not know by skipping it.
- Do not depend on the exact wording of a message. Depend on `code`.

## Ask the host what it can do

The same API runs on yumina.io and on a self-hosted server, and they do not offer the same things. Ask once, before sign-in:

```js
const caps = await yumina.capabilities();
if (await yumina.supports("speech")) showVoiceButton();
```

Over HTTP it is `GET /api/ai/v1/capabilities`, with no token:

```json
{
  "protocol": 1,
  "host": "yumina",
  "pays": "player",
  "signIn": true,
  "features": { "turns": true, "worlds": true, "speech": true }
}
```

| Field | Meaning |
| --- | --- |
| `protocol` | The API's version. 1 today. |
| `host` | `yumina` for yumina.io, `self-hosted` for your own server. |
| `pays` | `player`: the signed-in player's balance or their own key. `server`: the server's own API keys. |
| `signIn` | Whether the player must sign in before your game can call. |
| `features` | Each feature by name, true or false. |

| Feature | What it is | yumina.io | Your server |
| --- | --- | --- | --- |
| `turns`, `turnStream` | A character turn, and streaming it | yes | yes |
| `memory`, `cards` | A character's memory; cards by id | yes | yes |
| `worlds`, `worldStream` | A whole card, and streaming it | yes | yes |
| `worldCallAi`, `worldQuiet` | An AI called by name; an AI that speaks up in a silence | yes | yes |
| `ownKey` | A key the player pasted into the game | yes | yes |
| `playerAccount` | Sign in with Yumina; the player's balance pays | yes | no |
| `chatCompletions`, `models` | Raw model calls in the OpenAI shape; the model list | yes | no |
| `speech` | A line read aloud | yes | no |
| `quests` | The quest board | yes | no |
| `listen` | The player's microphone, heard live | yes | no |
| `transcriptions` | One recorded clip turned into text | yes | no |
| `images` | A picture from a prompt | yes | no |
| `music` | A piece of music from a prompt | yes | no |
| `mediaTools` | Picture, sound, video and 3D tools: effects, songs, voices, upscaling, a talking video, a 3D model | yes | no |
| `worldMedia` | A card's own picture and speech AIs are made for you | yes | no (you get the description) |

A feature name is never renamed or reused. A host that does not answer this call is treated by the SDK as supporting none of the optional features.
