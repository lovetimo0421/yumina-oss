---
title: "Variables and directives"
description: "The variable object in a world file, its fields, the four types, and the bracket directives the AI writes in a reply to change a value, switch the background, show a picture or name the speaker."
---

# Variables & Directives

Variables are the world's game state. The AI reads current values each turn and writes bracket directives in its response to update them.

## Variable Schema

```json
{
  "id": "health",
  "name": "Health",
  "type": "number",
  "defaultValue": 100,
  "min": 0,
  "max": 100,
  "liveCanonEditable": false,
  "description": "Player's physical health",
  "behaviorRules": "0 = death. 1-20 = critical. 20-50 = wounded. 50-80 = bruised. 80-100 = healthy. Decrease on physical damage: punch -5 to -10, slash -15 to -25, fall -20 to -40. Rest +5, healing +10 to +30. Max change per turn: 30."
}
```

`liveCanonEditable` defaults to `false`. When a published world also enables
Lore Shift, setting this to `true` lets a player manually change this primitive
value for their current session. It does not let them create variables, edit
JSON values, or change the author's source world.

## More Variable Fields

All optional:

| Field | What it does |
|-------|--------------|
| `aiAccess` | `"write"` (default): the AI sees it and may change it. `"read"`: the AI sees it but its directives on it are dropped, for state the engine owns (a phase, a score). `"none"`: never shown to the AI, for interface-only state |
| `formula` | A number worked out from other variables after every change, like `base_attack + weapon.attack * (1 + level * 0.1)` or `min(alive, 40 - len(dead))`. Names are variable names or ids (dot-paths into JSON work); `{a-b}` quotes one with symbols in it. Functions: `min`, `max`, `floor`, `ceil`, `round`, `abs`, `len`, `sum`, `clamp`, `if`. Up to 1000 characters. The AI reads it but never writes it |
| `persist` | `"player"`: keep the value for this player across every playthrough of the card (endings reached, pictures collected). A new session starts from the saved value |
| `options` | For a `string`: the fixed values it may take |
| `precise` | After each reply a separate judge, not the story AI, decides the new value. A `number` needs `deltaDown` and `deltaUp` (the most it may fall or rise in one turn); a `string` needs `options` |
| `onceTrue` | For a `boolean`: once true, normal writes can't make it false again |
| `scope` | `"setup"`: a choice made once at the start (the cast the player picked). It survives switching the opening, reverting and branching. Default `"narrative"` |
| `activation` | When the variable is in play: `{ "mode": "always" }` (default), `{ "mode": "manual" }` (switched by a behavior with `@vars.enabled.<id>`), `{ "mode": "conditions", "conditions": [...], "conditionLogic": "all" }`, `{ "mode": "greeting", "greetingIds": [...] }`. A variable that isn't in play can't be read or written by the AI |
| `enabled` | Default on. A behavior can override it at play time with `@vars.enabled.<id>` |
| `worldbookId` | The scenario it belongs to. It is in play only while that scenario is open; its value is kept either way |
| `setId` | The named set it is grouped in, one of the card's `variableSets` (`{ "id": "tavern-stats", "name": "Tavern stats" }`). Grouping only: it changes nothing about when the variable is in play, whether it is kept or who may write it. A custom AI is shown the whole set by naming it, `"sees": { "variables": ["tavern-stats"] }`. A `setId` naming a set the card does not have is no set |
| `fields` | For a `json`: up to 64 named parts, `{ "path": "weather", "type"?, "label"?, "description"?, "writer"?: "ui" \| "ai" \| "behavior" \| "ai-call" }`. Only for the editor and the creation assistant; play never reads it |

## Variable Types

### `number`

Numeric values with optional min/max bounds.

**Directive syntax:**
```
[health: set 50]       → set to 50
[health: +10]          → add 10 (alias: add)
[health: -15]          → subtract 15 (alias: subtract)
[health: *2]           → multiply by 2 (alias: multiply)
[gold: 100]            → implicit set (no operator)
```

### `string`

Text values.

**Directive syntax:**
```
[location: set "dark forest"]
[mood: set "suspicious"]
[notes: append " Found a clue."]
```

### `boolean`

True/false flags.

**Directive syntax:**
```
[has-key: toggle]        → flip true ↔ false
[met-elder: set true]
[quest-active: set false]
```

### `json`

Complex structures: objects and arrays. Supports nested dot-path updates.

**Directive syntax:**
```
[inventory: push {"name": "Iron Sword", "damage": 10}]
[inventory: delete 0]
[inventory: set [{"name": "Potion", "qty": 3}]]

[npcs.aria.affinity: +5]
[npcs.aria.mood: set "happy"]
[npcs: merge {"aria": {"trust": 80}}]
[quest-log: push {"id": "q1", "status": "active"}]
[config: delete "deprecated-key"]
```

**Dot-path operations:**
- `[root.nested.field: op value]` updates a nested field within a JSON variable
- Auto-creates intermediate objects if they don't exist. A path through a plain value (`hp.max` while `hp` is 30) is refused
- Array index access: `[inventory.0.durability: -1]` or `[inventory[0].durability: -1]`
- On a dot-path, `set`, `add`, `subtract`, `merge`, `push` and `delete` work. `add`/`subtract` on a missing field start from 0, `merge` on a missing field creates the object, `push` creates the list
- `multiply`, `toggle` and `append` are not applied as operations on a dot-path: the field is overwritten with the value you give. To scale or flip a nested value, `set` the new value

## All Operations

| Operation | Types | Syntax | Behavior |
|-----------|-------|--------|----------|
| `set` | all | `[id: set value]` or `[id: value]` | Replace value |
| `add` / `+` | number | `[id: +10]` or `[id: add 10]` | Increment |
| `subtract` / `-` | number | `[id: -5]` or `[id: subtract 5]` | Decrement |
| `multiply` / `*` | number | `[id: *2]` or `[id: multiply 2]` | Scale |
| `toggle` | boolean | `[id: toggle]` | Flip true/false |
| `append` | string | `[id: append " text"]` | Concatenate |
| `merge` | json (object) | `[id: merge {"key": "val"}]` | Shallow merge |
| `push` | json (array) | `[id: push "item"]` or `[id: push {...}]` | Append to array |
| `delete` | json | `[id: delete "key"]` or `[id: delete 0]` | Remove key/index |

## Platform Directives

These lines in a reply are read by Yumina, not written into a variable. The AI is told about each one only when the card has something for it, and they are removed from the text the player sees.

| Directive | Where | What it does |
|-----------|-------|--------------|
| `[bg: id]` | On its own line | Switch the chat background to `backgrounds[].id`. The last one in a reply wins; unknown ids are dropped |
| `[image: id]` | In the text | Show the scene image `sceneImages[].id` there |
| `[speaker: Name]` | At the very start of the reply | Whose portrait shows with this reply (`narrator` for none). Asked for when several characters have portraits |
| `[face: name]` | At the start, or on its own line | The expression a live character shows in this reply |
| `[event: name]` | On its own line | Set off a story event the interface offered with `api.setScene(scene, { events })`. Names not offered are ignored |

See [Backgrounds and scene images](./schema.md#backgrounds-and-scene-images).

## Audio Directives

Audio is triggered through a separate directive format:

```
[audio: track-id play]
[audio: track-id stop]
[audio: track-id crossfade 2.5]
[audio: track-id volume 0.5]
[audio: track-id play chain:next-track]
```

## Behavior Rules

The `behaviorRules` field is plain English that gets injected into the AI's system prompt as a `<behavior-rules>` block. It teaches the AI when and how to update the variable.

**Effective behavior rules include:**
- What each value range means narratively
- What triggers changes (and in which direction)
- Magnitude guidelines (how much to change)
- Limits (max change per turn, absolute bounds)
- Relationships with other variables

**Example: a JSON variable**
```
"behaviorRules": "Array of party members. Push new object when recruiting: {\"name\": \"...\", \"class\": \"...\", \"trust\": 50}. Update trust via dot-path: [allies.0.trust: +5]. To remove an ally: [allies: delete 0] (its index). Trust below 20 = may betray."
```

## ID Conventions

- IDs must be unique within the world
- IDs that consist of English letters, numbers, and underscores are accessible as variable macros. For example, `player_health` is reachable as <code v-pre>{{player_health}}</code> in entries. IDs containing `-` are **not** matched by the macro resolver, so prefer `snake_case` (or `camelCase`) for any variable you plan to reference via the double-brace macro syntax.
- The variable directive parser (used inside AI replies) does accept `-` in IDs, so `kebab-case` IDs still work in directives like `[player-health: +5]`.
- Avoid reserved words: `audio`, `user`, `char`, `time`, `date`, `bg`, `image`, `speaker`, `face`, `event`
