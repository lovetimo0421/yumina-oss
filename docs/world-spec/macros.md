---
title: "Macros"
description: "Every macro a world file can use in entry text, from user and char to random picks, dice rolls, time and variable values, and what they turn into."
---

<div v-pre>

# Macros

Macros are `{{placeholder}}` tokens in entry content that get replaced at runtime. They work in all entry types across all sections.

## Built-In Macros

### Identity
| Macro | Replaced With |
|-------|--------------|
| `{{char}}` | The name of the card's first enabled `character` entry that isn't inside a scenario with its own AI (else the first enabled character; else the world's name; else "Assistant") |
| `{{user}}` | Player name: the active persona's name, else the account's username, else `settings.playerName`, else "Player" |

### Persona
| Macro | Replaced With |
|-------|--------------|
| `{{persona}}` | All persona fields combined |
| `{{persona_name}}` | Active persona's name |
| `{{persona_appearance}}` | Active persona's appearance description |
| `{{persona_personality}}` | Active persona's personality description |
| `{{persona_backstory}}` | Active persona's backstory |

### Time
| Macro | Replaced With |
|-------|--------------|
| `{{time}}` | Current time (HH:MM format) |
| `{{date}}` | Current date (human-readable) |
| `{{weekday}}` | Current day of the week |
| `{{isodate}}` | ISO 8601 date |
| `{{isotime}}` | ISO 8601 time |
| `{{idle}}` | Time since last player message (human-readable, e.g., "5 minutes") |

### Game State
| Macro | Replaced With |
|-------|--------------|
| `{{turnCount}}` | Current turn number |
| `{{model}}` | Current LLM model ID |
| `{{lastMessage}}` | Content of the most recent message |
| `{{lastUserMessage}}` | Content of the most recent player message |
| `{{lastCharMessage}}` | Content of the most recent AI message |

### Randomization
| Macro | Replaced With |
|-------|--------------|
| `{{random::a::b::c}}` | Random selection from the options (re-rolls each turn) |
| `{{pick::a::b::c}}` | Deterministic selection (seeded, stable within a turn) |
| `{{roll::NdS}}` | Dice roll result, e.g., `{{roll::2d6+1}}` |

### Utility
| Macro | Replaced With |
|-------|--------------|
| `{{// comment}}` | Removed (invisible comments in entries) |
| `{{trim}}` | Removes the whitespace around it |
| `{{original}}` | Removed (kept for cards ported from SillyTavern) |

### Variable Macros

A variable ID works as a macro when it is made only of English letters, digits and `_`:

```
{{health}} → current value of the "health" variable
{{location}} → current value of the "location" variable
```

The value is printed as plain text. A list prints its items joined by commas; an object prints `[object Object]`, so for a JSON variable write the part you need into a `string` or `number` variable, or show it in the interface instead.

An ID with a hyphen or other characters (`story-phase`, `好感度`) is not read as a macro. If the macro doesn't match any built-in name or variable ID, it's left as-is (literal `{{unknown}}`).

</div>
