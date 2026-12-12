---
title: "World schema"
description: "The complete JSON shape of a Yumina world file, WorldDefinition, field by field: identity, entries, variables, behaviors, scenarios, interface, pictures, audio, reply processing, settings and multiplayer."
---

# World Schema

A Yumina world is stored as a JSON object called `WorldDefinition`. This is the complete schema.

## Top-Level Structure

```json
{
  "id": "uuid",
  "version": "21.0.0",
  "name": "World Name",
  "description": "Short description",
  "author": "Creator Name",

  "entries": [],
  "variables": [],
  "rules": [],
  "reactions": [],
  "worldbooks": [],
  "replyRules": [],

  "rootComponent": null,
  "components": [],
  "loreUiBindings": [],
  "backgrounds": [],
  "sceneImages": [],
  "audioTracks": [],
  "bgmPlaylist": null,
  "conditionalBGM": [],
  "customUI": [],

  "entryFolders": [],
  "customTags": [],
  "customTagColors": {},
  "editorMode": "advanced",

  "settings": {
    "maxTokens": 12000,
    "maxContext": 200000,
    "temperature": 1.0,
    "playerName": "User",
    "lorebookScanDepth": 2,
    "lorebookRecursionDepth": 0
  }
}
```

## Field Reference

### Identity

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | UUID, auto-generated |
| `version` | string | Schema version, currently `"21.0.0"` |
| `name` | string | World name. The editor allows 1 to 50 characters |
| `description` | string | The card's public description. The editor allows up to 100,000 characters |
| `author` | string | Creator's display name |
| `language` | string (optional) | BCP 47 language code (`"en"`, `"zh"`, `"ja"`, etc.) |

### Content

| Field | Type | Description |
|-------|------|-------------|
| `entries` | WorldEntry[] | All content the AI reads: characters, lore, rules, greetings. See [Entries](./entries.md) |
| `variables` | Variable[] | Game state. See [Variables](./variables.md) |
| `rules` | Rule[] | WHEN/IF/THEN automation. See [Rules](./rules.md) |
| `reactions` | Reaction[] (optional) | Event-pattern rules (the newer system). See [Rules](./rules.md#reactions-event-pattern-system) |
| `worldbooks` | Worldbook[] (optional) | Scenarios: parts of the card that switch on and off, each with its own AI or none. See [Scenarios](#scenarios-worldbooks) |
| `replyRules` | ReplyRule[] (optional) | Reply processing: tags or patterns in the AI's reply that are hidden or sent somewhere. See [Reply processing](#reply-processing-replyrules) |

### Presentation

| Field | Type | Description |
|-------|------|-------------|
| `rootComponent` | RootComponent \| null | Custom UI virtual filesystem (React/TSX). See [Custom UI](./custom-ui.md) |
| `components` | GameComponent[] | Built-in UI components (stat bars, etc.) |
| `loreUiBindings` | LoreUiBinding[] (optional) | `{ slotId, entryId, conditions, conditionLogic }`: which entry each `<LoreSlot>` in the interface sends |
| `backgrounds` | BackgroundImage[] (optional) | Chat backgrounds. See [Backgrounds and scene images](#backgrounds-and-scene-images) |
| `sceneImages` | SceneImage[] (optional) | Pictures the AI can put in a reply. See [Backgrounds and scene images](#backgrounds-and-scene-images) |
| `audioTracks` | AudioTrack[] | BGM, SFX, and ambient tracks. See [Audio](./audio.md) |
| `bgmPlaylist` | BGMPlaylist \| null | Auto-play music configuration |
| `conditionalBGM` | ConditionalBGM[] | State-triggered music |
| `customUI` | CustomUIComponent[] | Legacy UI system (use rootComponent instead) |

### Organization

| Field | Type | Description |
|-------|------|-------------|
| `entryFolders` | EntryFolder[] | Folder structure for organizing entries |
| `variableSets` | VariableSet[] | Up to 40 named groups of variables, `{ "id", "name", "note"? }`, each id used once. A variable joins one with `setId`. See [Variables](./variables.md#more-variable-fields) |
| `memories` | MemoryName[] | Up to 40 names for what the card remembers, `{ "id", "name", "note"? }`, each id used once. Naming only. See [What a card remembers](#what-a-card-remembers) |
| `customTags` | string[] | Creator-defined tags for entries |
| `customTagColors` | Record\<string, string\> | Tailwind color classes for custom tags |
| `editorMode` | `"simple"` \| `"advanced"` | Editor complexity level |

### Settings

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `maxTokens` | number | 12000 | Reply length. Used only when the player has no reply-length setting of their own, which is rare: the player decides what a reply costs |
| `maxContext` | number | 200000 | Context budget, used when `contextPolicy` is `"author"` |
| `contextPolicy` | `"player"` \| `"author"` | `"player"` | Whose context budget a send uses: the player's own setting, or this card's `maxContext` (the plan and the model still cap it) |
| `samplingPolicy` | `"player"` \| `"author"` | `"player"` | Whose sampling the story AI uses. With `"author"`, the card's `temperature`, `topP`, `topK`, `minP` and penalties win, clamped to temperature 0 to 1.5, `topP` 0.05 to 1, `topK` 0 to 200, `minP` 0 to 0.5, penalties -1 to 1. Reply length and the model stay the player's |
| `temperature` | number | 1.0 | Sampling temperature (stored 0 to 2) |
| `topP` | number (optional) | | Nucleus sampling threshold (0 to 1) |
| `topK` | integer (optional) | | Limits candidate token count (min 0) |
| `minP` | number (optional) | | Minimum probability threshold (0 to 1) |
| `frequencyPenalty` | number (optional) | | Penalty for repeated tokens (-2 to 2) |
| `presencePenalty` | number (optional) | | Penalty for already-used tokens (-2 to 2) |
| `recommendedModel` | string (optional) | | A model shown to the player as a suggestion. Never forced |
| `historyLimit` | integer (optional) | | The story AI reads only the latest N messages (1 to 500). The chat history itself keeps everything |
| `storySummary` | object (optional) | | `{ enabled, focus? }`: keep a running summary of the messages that left the `historyLimit` window and send it ahead of them. `focus` is one line on what the summary must keep |
| `variablesToAi` | `"all"` \| `"changed"` \| `"none"` | `"all"` | Which variable values the story AI sees each turn: all of them, only the ones that differ from their default, or none |
| `playerName` | string | `"User"` | Default <code v-pre>{{user}}</code> replacement when the player has no persona |
| `lorebookScanDepth` | number | 2 | How many recent messages are scanned for keywords |
| `lorebookRecursionDepth` | number | 0 | How many levels of triggered entries triggering entries (0 to 10) |
| `speakerBubbles` | boolean (optional) | false | The default chat splits a reply into one bubble per speaker when lines start with a character's name |
| `composeAssist` | boolean (optional) | on | `false` turns off **Write for me** in the player's input box, for cards where the player's own words are the game |
| `narratorVoice` | string (optional) | | The voice narration is read in. A character without a voice of their own uses it too |
| `voiceInputMode` | `"confirm"` \| `"auto"` | `"confirm"` | When the player lets go of the mic: fill the input box, or send at once. The player can change it |
| `illustrationLora` | object (optional) | | `{ modelId, weight?, trigger? }`: an art style every story picture of this card is drawn with. `weight` 0 to 2 |
| `illustrationBase` | string (optional) | | The base model story pictures are drawn on |
| `structuredOutput` | boolean (optional) | false | Forces JSON output format |
| `multiplayer` | object (optional) | | Playing the card together. See [Multiplayer](#multiplayer) |
| ~~`lorebookBudgetPercent`~~ | ~~number~~ | | **Deprecated**: token budgets were removed; all triggered entries are included |
| ~~`lorebookBudgetCap`~~ | ~~integer~~ | | **Deprecated**: see above |
| ~~`layoutMode`~~ | ~~string~~ | | **Deprecated**: layout is automatic; field ignored |
| ~~`uiMode`~~ | ~~string~~ | | **Deprecated**: layout is automatic; field ignored |

### Multiplayer

`settings.multiplayer` is off unless `enabled` is `true`. What each mode does is on the [Multiplayer](/creator/multiplayer) page.

| Field | Type | Description |
|-------|------|-------------|
| `enabled` | boolean | Turn multiplayer on |
| `mode` | `"story"` \| `"rules"` | `"story"`: friends share one story and the card's AI narrates each round. `"rules"`: the card's own rules file runs the game |
| `minSeats`, `maxSeats` | integer | 2 to 12 players (defaults 2 and 6) |
| `roles` | array | Story mode: up to 24 roles a player can take, `{ id, name, entryId?, note? }`. `name` up to 40 characters, `note` up to 200. `entryId` links the character entry the role plays |
| `rolesRequired` | boolean | Story mode: a player must pick a free role to join |
| `rulesFile` | string | Rules mode: the rules file, a path inside `rootComponent.files`. See [Writing card code by hand](/creator/advanced/card-code) |
| `realtimeFile` | string | Rules mode: a realtime game's rules file. With it, Yumina opens the room, draws the lobby and starts the game |
| `ai` | object | Rules mode: AI players for empty seats. `names` (up to 12), `model`, `maxTokens` (each AI move's reply length, 50 to 8192; default 300) |

### Scenarios (worldbooks)

A scenario is a part of the card that opens and closes. While it is open, its entries and variables are in play and it may have its own AI. How they are used is on the [Scenarios](/creator/modules) and [AIs](/creator/ais) pages.

| Field | Type | Description |
|-------|------|-------------|
| `id`, `name` | string | |
| `description` | string (optional) | |
| `note` | string (optional) | The sticky note, up to 4000 characters. For the creator and the creation assistant; the AI playing the game never sees it |
| `enabled` | boolean (optional) | Master switch (default on) |
| `activation` | object | When it is open (below) |
| `station` | object (optional) | Its own AI (below). Absent: the card's AI keeps talking and also reads this scenario's content |
| `order`, `color` | | Display order and colour in the editor |

`activation.mode`:

| Mode | Fields | Open when |
|------|--------|-----------|
| `always` | | Always |
| `manual` | | Only when a behavior switches it on with `@worldbooks.on.<id>` (see [Rules](./rules.md#system-effect-paths)) |
| `conditions` | `conditions`, `conditionLogic` | The variable conditions hold |
| `greeting` | `greetingIds` | The game was started from one of these openings |
| `keywords` | `keywords`, `leaveKeywords?`, `exclusive?` | The player says one of the words (or a behavior switches it on). `leaveKeywords` close it again; `exclusive` closes other exclusive keyword scenarios |

`station` (an AI living in this scenario):

| Field | Description |
|-------|-------------|
| `kind` | `"narrator"` (answers the player), `"worker"` (runs behind the scenes) or `"custom"` (declared here, implemented in interface code with `api.callAi`) |
| `model` | A model id; absent uses the player's |
| `history` | `"shared"` (reads the whole chat) or `"own"` (only what was said in this scenario) |
| `memoryPool` | Scenarios with the same pool share one memory |
| `onClose` | `"archive"` (replace this stretch with a summary when the scenario closes) or `"keep"`. `archivePrompt` says what the summary must keep |
| `historyLimit` | Narrator: read at most this many recent messages (1 to 500) |
| `inputs` | Up to 12 things it reads from other scenarios: `{ kind: "memory" \| "worker" \| "variables" \| "transcript", from, as?: "history" \| "lore", limit? }` |
| `trigger` | Worker: when it runs. `{ on: "turns", every }` (1 to 100), `{ on: "after", from }` (after another AI), `{ on: "conditions", conditions }`, `{ on: "module-closed", from }`, `{ on: "quiet", seconds }` (15 to 3600 of silence), `{ on: "ui" }` (called from the interface) |
| `task` | Its instructions (up to 4000 characters) |
| `sees` | What it is shown besides its own entries: `{ variables?: [variable ids], history?: 0..60 recent messages, ownThread?: true, lore?: [lorebook ids] }`. In `variables`, a variable set's id stands for every variable in that set. `ownThread` keeps a memory of its own past calls. `lore` hands it chosen lorebooks, in the order listed, in place of the card's always-sent lore: `"card"` is the card's own, any other id is a scenario's entries, `[]` is its own entries only. Without `lore`, a called or quiet AI reads the card's always-sent lore and a background worker reads none |
| `writes` | Which variables it may change: `{ variables?: [variable ids] }`. A variable set's id stands for every variable in that set. Without it the usual rules apply (`aiAccess`, and whether the variable is in play). With a list it may change only those, and only the ones the usual rules already allow; `[]` means none. A shopkeeper with `{ "variables": ["coins"] }` may change Coins and nothing else. An `output` field sent to a variable outside the list is not written, and the answer still carries it |
| `pieces` | Up to 20 extra instructions sent only while their conditions hold: `{ conditions, conditionLogic?, text }` |
| `output` | Up to 20 answer fields `{ name, type: "text" \| "number" \| "choice" \| "list", options?, min?, max?, hint?, to? }`. `to` sends the field to `{ kind: "say" }` (spoken), `{ kind: "variable", variableId, op?: "set" \| "add" \| "push" }` or `{ kind: "event", name }` |
| `answer` | `"text"` or `"json"` |
| `maxTokens`, `temperature` | 50 to 4000; 0 to 1.5 |
| `cooldownSec` | 0 to 3600 |
| `onError` | `{ timeoutSec?: 5..120, retries?: 0..3, fallback?: [lines], randomChoice? }` |

### What a card remembers

A card remembers in four ways. Each one exists because a station field makes it, and `memories` only gives it a name.

| Memory | Id | What makes it |
|--------|----|---------------|
| The conversation | `conversation` | Every card has it. The card's AI and every narrator with `history: "shared"` read and write it |
| A scenario's own memory | `pool-<scenario id>`, or the pool's own id | A narrator with `history: "own"`, or several narrators with the same `memoryPool` |
| An AI's own thread | `thread:<AI id>` | A called AI with `sees.ownThread`. Only that AI reads and writes it |
| A worker's notes | `notes:<AI id>` | A worker with a `turns`, `after`, `conditions` or `module-closed` trigger. Another AI reads them with `inputs: [{ kind: "worker", from }]` |

```json
"memories": [{ "id": "pool-cellar", "name": "What the Rat King remembers", "note": "Folded into one summary when you climb out." }]
```

A name whose id matches no memory is kept on the card and used nowhere. The engine's `memoriesOf(world)` returns the list with who reads and who writes each.

### Reply processing (`replyRules`)

Up to 30 rules. Each finds a tag or a pattern in the AI's reply and decides where it goes. In the editor this is [Reply processing](/creator/reply-rules).

```json
{
  "id": "status",
  "name": "Status block",
  "enabled": true,
  "match": { "tag": "status" },
  "hide": true,
  "to": [
    { "kind": "variable", "variableId": "last-status", "op": "set" },
    { "kind": "channel", "channel": "status" }
  ]
}
```

- `match`: `{ "tag": "name" }` (a `<name>…</name>`, `【name】…【/name】` or `[name]…[/name]` block; the tag is up to 60 characters) or `{ "pattern": "regex" }` (up to 500 characters; its first group is the content, else the whole match)
- `hide`: remove the match from the reply the player sees
- `to` (up to 8 routes):
  - `{ kind: "fields" }`: each `name: value` line goes into the variable of that name or id
  - `{ kind: "variable", variableId, op?: "set" | "append" | "push" }`: the whole block into one variable, even one the AI may not write
  - `{ kind: "event", name? }`: a story event; interface code hears it with `api.onStoryEvent`
  - `{ kind: "channel", channel }`: interface code gets the text with `api.onAiOutput(channel, cb)`

### Backgrounds and scene images

A **background** sits behind the chat:

```json
{ "id": "bg1", "name": "Tavern", "url": "@asset:abc", "scene": "inside the tavern",
  "blur": 6, "dim": 40, "opacity": 100, "position": "center",
  "greetingIds": [], "allowAiControl": true, "isDefault": true }
```

- `blur` 0 to 20 (default 6), `dim` 0 to 80 (default 40), `opacity` 10 to 100 (default 100), `position` `"center"`, `"top"` or `"bottom"`
- `scene` tells the AI when to switch to it. The AI may switch to a background that has a `scene`, unless `allowAiControl` is `false`. `greetingIds` limits it to games started from those openings
- The AI switches with a `[bg: id]` line (see [Directives](./variables.md#platform-directives)). A behavior can switch it by setting a variable with the id `currentBg` to the background's id

A **scene image** is a picture the AI may put into a reply:

```json
{ "id": "img1", "name": "The duel", "url": "@asset:def", "scene": "when the duel starts",
  "hint": "optional extra guidance", "greetingIds": [], "allowAiControl": true }
```

The AI may use an image that has a `url` and a `scene`, unless `allowAiControl` is `false`, by writing `[image: id]`.
