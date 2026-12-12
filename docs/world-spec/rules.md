---
title: "Rules and reactions"
description: "The behavior objects in a world file: reactions with when, conditions and then, the older rules format, triggers, operators, random values and effects."
---

# Rules & Reactions

Rules fire automatically between turns based on events. They handle precise mechanics without AI involvement.

For new cards, prefer `reactions` with `when`, `conditions`, and `then` (see the Reaction schema below). `rules` with `trigger` and `actions` is the older, supported format. The Behaviors editor shows both; editing behaviors converts legacy rules while preserving their trigger settings. Do not store the same behavior in both arrays, as it would execute twice.

## Rule Schema

```json
{
  "id": "low-health-warning",
  "name": "Low Health Warning",
  "description": "Warn the player when health is critical",
  "trigger": {
    "type": "variable-crossed",
    "variableId": "health",
    "direction": "drops-below",
    "threshold": 20
  },
  "conditions": [],
  "conditionLogic": "all",
  "actions": [
    {
      "type": "notify-player",
      "style": "warning",
      "message": "Your vision blurs. You're barely standing."
    },
    {
      "type": "inject-directive",
      "directiveId": "critical-health",
      "content": "The player is near death. Describe their physical deterioration: stumbling, blurred vision, trembling hands.",
      "position": "after_char",
      "persistent": true
    }
  ],
  "priority": 50,
  "enabled": true,
  "cooldownTurns": null,
  "maxFireCount": null
}
```

## Trigger Types

| Type | Fields | Fires When |
|------|--------|-----------|
| `variable-crossed` | `variableId`, `direction` (`rises-above` \| `drops-below`), `threshold` | Variable crosses a threshold |
| `state-change` | | Any variable changes. `variableId` is not used: to react to one variable, add a condition on it, or use `variable-crossed` |
| `turn-count` | `atTurn` (number), `everyNTurns` (number) | At a specific turn number, or every N turns |
| `session-start` | | First message of a new session |
| `keyword` | `keywords[]`, `matchWholeWords?`, `secondaryKeywords?`, `secondaryKeywordLogic?` | Player message contains any keyword |
| `ai-keyword` | same as `keyword` | AI response contains any keyword |
| `every-turn` | | After every single turn |
| `action` | `actionId` (string) | Interface code calls `api.executeAction(actionId)` (a button, say) |
| `manual` | | Checked on every variable change; fires when its conditions hold |

## Conditions

Optional state checks that must pass for the rule to fire:

```json
"conditions": [
  {
    "variableId": "story-phase",
    "operator": "eq",
    "value": "act2"
  },
  {
    "variableId": "health",
    "operator": "gt",
    "value": 0
  }
]
```

Operators: `eq`, `neq`, `gt`, `lt`, `gte`, `lte`, `contains`

`conditionLogic`: `"all"` (AND) or `"any"` (OR)

To compare two variables, give `valueRef` instead of a literal: another variable's id or a dot-path into a JSON variable. `value` is then ignored.

```json
{ "variableId": "gold", "operator": "gte", "value": 0, "valueRef": "shop.price" }
```

## Action Types

### `modify-variable`
Change a variable value.
```json
{
  "type": "modify-variable",
  "variableId": "hunger",
  "operation": "subtract",
  "value": 5
}
```
Operations: `set`, `add`, `subtract`, `multiply`, `toggle`, `append`, `merge`, `push`, `delete`

`valueRef` (optional) takes the value from another variable (id or dot-path) instead of `value`.

### `inject-directive`
Add instructions to the AI's prompt for future turns.
```json
{
  "type": "inject-directive",
  "directiveId": "romance-mode",
  "content": "The character has developed feelings. Write romantic tension naturally.",
  "position": "after_char",
  "persistent": true
}
```
Positions: `auto` (default), `top`, `before_char`, `after_char`, `depth`, `bottom`

`persistent` defaults to `true`: the directive stays until it is removed. `persistent: false` = one-shot, removed after one turn.

`duration`: optional number. When set, the directive auto-removes after N turns.

### `remove-directive`
Remove a previously injected directive.
```json
{
  "type": "remove-directive",
  "directiveId": "romance-mode"
}
```

### `notify-player`
Show a toast notification.
```json
{
  "type": "notify-player",
  "style": "warning",
  "message": "You're running low on supplies."
}
```
Styles: `info`, `achievement`, `warning`, `danger`

### `play-audio`
Trigger an audio track.
```json
{
  "type": "play-audio",
  "trackId": "bgm-battle",
  "action": "play"
}
```

### `toggle-entry`
Enable or disable a lorebook entry.
```json
{
  "type": "toggle-entry",
  "entryId": "secret-lore",
  "enabled": true
}
```

### `toggle-rule`
Enable or disable another rule (chain reactions).
```json
{
  "type": "toggle-rule",
  "ruleId": "phase-2-triggers",
  "enabled": true
}
```

### `send-context`
Send a one-shot context message to the AI on the next turn.
```json
{
  "type": "send-context",
  "message": "The player just triggered a hidden event. React accordingly.",
  "role": "system"
}
```
`role`: `"system"` (default) or `"user"`. It decides how the context is injected into the conversation.

## Rule Options

| Field | Type | Description |
|-------|------|-------------|
| `priority` | number | Higher = fires first when multiple rules trigger (default: 0) |
| `cooldownTurns` | number \| null | Minimum turns between fires |
| `maxFireCount` | number \| null | Total times this rule can ever fire (null = unlimited) |
| `chance` | number (optional) | 0 to 100: the chance it fires when it otherwise would. Absent = always |
| `enabled` | boolean | Can be toggled by other rules |
| `worldbookId` | string (optional) | The scenario it belongs to. It runs only while that scenario is open |

## Reactions (Event Pattern System)

Reactions are the newer, more flexible format. `when` names an event and, optionally, values its fields must have:

```json
{
  "id": "open-chest",
  "name": "Open the chest",
  "when": {
    "eventType": "action:fired",
    "match": { "actionId": { "operator": "eq", "value": "open-chest" } }
  },
  "conditions": [{ "variableId": "has-key", "operator": "eq", "value": true }],
  "conditionLogic": "all",
  "elseMessage": "It's locked.",
  "then": [
    { "type": "set", "path": "gold", "operation": "add", "value": 0,
      "valueRandom": { "kind": "dice", "count": 2, "sides": 6, "modifier": 3 } },
    { "type": "set", "path": "@audio.sfx", "value": "chest-open" },
    { "type": "emit", "event": { "type": "chest:opened" } }
  ],
  "priority": 0,
  "enabled": true
}
```

Each `match` field is `{ "operator": ..., "value": ... }`, with the condition operators plus `every`. `eventType` may end in `:*` to match a whole family (`"chest:*"`).

### Events

| `eventType` | Fields you can match | When |
|-------------|----------------------|------|
| `message:user` | `content` | The player sends a message |
| `message:ai` | `content` | The AI finishes a reply |
| `turn:complete` | `turnCount` | A turn ends. `{ "turnCount": { "operator": "every", "value": 3 } }` fires every 3 turns |
| `state:changed` | `variableId`, `oldValue`, `newValue` | A variable changed (one event per variable) |
| `state:crossed` | `variableId`, `threshold`, `direction` (`rises-above` \| `drops-below`) | A number variable crossed the threshold. Put all three in `match` |
| `session:start` | | A new session begins |
| `action:fired` | `actionId` | Interface code called `api.executeAction(actionId)` |
| your own | anything | An `emit` effect in another reaction |

### Reaction fields

| Field | Description |
|-------|-------------|
| `when` | `{ eventType, match? }`, above |
| `conditions`, `conditionLogic` | Must hold for it to fire, as for rules |
| `stopConditions` | While **any** of these holds, it does not fire. "Every 3 turns, until the bell rings" |
| `elseMessage` | Up to 500 characters shown to the player when the event happens but `conditions` don't hold ("Not enough gold") |
| `then` | The effects, below |
| `priority`, `cooldownTurns`, `maxFireCount`, `chance`, `enabled`, `worldbookId` | As for rules |
| `maxChainDepth` | How deep `emit` chains may go, 1 to 20 (default 5) |
| `custom` | `true`: implemented in code instead of `then`. It still fires on `when` and `conditions`, but its `then` effects are not run |
| `code` | Up to 20,000 characters of the creator's own code, run in the card's page when it fires (only while the game is open). It gets the [behavior code `ctx`](/creator/advanced/08-api-reference#behavior-code-ctx) |

### Effects

`{ "type": "set", "path", "value", "operation"? }` changes a variable (`path` is a variable id or a dot-path into a JSON variable) with the same operations as `modify-variable` (default `set`). Instead of `value` it can take:

- `valueRef`: another variable's value (id or dot-path)
- `valueRandom`: a value drawn when it fires:
  - `{ "kind": "range", "min": 1, "max": 10, "integer": true }`: a number in the range (whole numbers unless `integer` is `false`)
  - `{ "kind": "dice", "count": 2, "sides": 6, "modifier": 1 }`: 2d6+1
  - `{ "kind": "list", "candidates": ["a", "b"], "weights": [3, 1] }`: one item from a list, or from a JSON array variable with `candidatesVar`. With `historyVar` (a variable that keeps recent picks) and `cooldown: N`, the last N picks are not drawn again; `onExhausted` is `"full"` (draw from the whole list again) or `"keep"` (leave the value as it is) when nothing is left

`{ "type": "emit", "event": { "type": "name", ... } }` sends an event that other reactions can catch.

### System Effect Paths

A `set` effect can target a platform feature with an `@` path:

| Path | Value | Effect |
|------|-------|--------|
| `@audio.bgm`, `@audio.sfx`, `@audio.ambient` | track id | Play the track |
| `@audio.stop` | track id | Stop the track |
| `@prompt.directive.<id>` | string, object or `false` | A string adds a lasting directive. An object `{ content, position?, persistent?, duration? }` sets the details (`persistent` defaults to `true`). `false` removes it |
| `@prompt.entry.<id>` | boolean | Switch an entry on or off |
| `@prompt.context` | string | A one-shot message to the AI on the next turn |
| `@ai.context` | string | Same as `@prompt.context` |
| `@vars.enabled.<id>` | boolean | Switch a variable on or off |
| `@worldbooks.on.<id>` | boolean | Open or close a scenario whose activation is `manual` or `keywords` |
| `@rules.disabled.<id>` | boolean | `true` disables a rule or reaction, `false` enables it |
| `@ui.notification` | string | Show a notification |

Any other `@` path is ignored.

## Events Generated Each Turn

After the AI responds, these events are emitted and checked against all rules and reactions:

1. `message:user`: the player's message (with content for keyword matching)
2. `message:ai`: the AI's response (with content for keyword matching)
3. `turn:complete`: the turn finished (with turn count)
4. `state:changed`: one per variable that changed (with `variableId`, `oldValue`, `newValue`)
