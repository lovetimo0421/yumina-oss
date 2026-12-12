---
name: world-design
description: Use when a request builds or changes 3+ things at once or a whole card — a stat system (HP, sanity, willpower), relationships/affinity, a combat loop, branching choices or routes, an inventory, a time/day cycle, a roster or group card where the player picks who appears, or a whole-card build. Pattern library for systems that span variables, behaviors, entries and the interface.
---

# Skill: World Design Patterns

This skill is a pattern library. When a user asks for "a combat system" or "relationship tracking", reach for the matching pattern below — don't invent from scratch. A world is a **designed experience** assembled from these recurring compositions, not a loose pile of entries + variables + behaviors.

**Numbers and precise tracking.** A new number, boolean, or string with `options` is precise-tracked by default (variables skill): a judge sets it after each reply, and a number moves at most `deltaDown`/`deltaUp` per turn (default 15% of max−min). Size those windows to the biggest swing the design allows (a lethal hit, a full heal); together they can't exceed 254 (`deltaDown + deltaUp`), so a value that must jump further in one turn, or one behaviors or the interface own, takes `precise: false`. A number that follows from others (attack from level, days left) is a `formula`, not something the AI keeps in step. Values the player should follow go on screen: a `meter` part (ui-doc) on a document or plain-chat card, or the card's own frontend.

---

## Pattern 1 — Stat System (HP, mana, stamina, willpower, etc.)

**What it is:** A numeric resource with meaningful thresholds, visible to the player, changed by narrative events.

**Use when:** The user wants tracked numbers that influence the story (health, willpower, corruption, sanity).
**Skip when:** The number is purely cosmetic and never affects behavior — that's flavor, not a system.

**Composition:**
1. A **numeric variable** with `min`, `max`, clear defaults, and a per-turn window that fits its biggest swing.
2. Precise `behaviorRules` with **ranges** and **threshold meanings**.
3. Optional **threshold behaviors** (`state:crossed`) to trigger narrative beats.
4. A **meter part** (or the card frontend) so the player sees the value.

**Worked example — willpower with temptation:**

```
write_variable {
  id: "willpower",
  name: "Willpower",
  type: "number",
  defaultValue: 80, min: 0, max: 100,
  deltaDown: 25, deltaUp: 10,          // a major transgression may cost 25 in one turn
  category: "stat",
  behaviorRules: "Player's resistance to temptation.
    80-100 = strong, clear-headed, resists easily.
    40-79 = wavering, internal conflict visible in narration.
    20-39 = weak, craves the forbidden, intrusive thoughts.
    0-19 = broken, describes compulsive behavior.
    Decrease 5-10 when player engages with tempting scenes.
    Decrease 15-25 on major transgressions.
    Increase 5-10 on moments of clarity or refusal."
}

write_behavior {
  id: "willpower-crisis",
  name: "Willpower crisis trigger",
  when: { eventType: "state:crossed",
          match: { variableId: { operator: "eq", value: "willpower" },
                   direction: { operator: "eq", value: "drops-below" },
                   threshold: { operator: "eq", value: 30 } } },
  then: [{ type: "set", path: "@prompt.directive.willpower-crisis",
           value: { content: "Player is in willpower crisis. Describe intrusive thoughts, shaking hands, involuntary attraction to the forbidden. They are not in full control.",
                    position: "after_char", persistent: true } }],
  maxFireCount: 1,
  description: "One-shot: injects crisis narration when willpower breaks below 30."
}
```

**Variant — a warning at low values:**
```
write_behavior {
  id: "critical-health-warning",
  when: { eventType: "state:changed",
          match: { variableId: { operator: "eq", value: "health" } } },
  conditions: [{ variableId: "health", operator: "lt", value: 20 }],
  then: [{ type: "set", path: "@ui.notification", value: "Health is critically low!" }],
  priority: 80,
  cooldownTurns: 3
}
```
The effect targets `@ui.notification`, not the triggering variable, so there is no self-loop; `cooldownTurns` rate-limits the toast.

**Pitfalls:**
- **Vague behaviorRules kill the system.** "Goes up and down" → the value never moves meaningfully. Write ranges (variables skill).
- **Swings bigger than the per-turn window.** A rule that says "-40 on a critical hit" with the default window of 15 is silently clipped. Raise `deltaDown`/`deltaUp`.
- **No `maxFireCount` on threshold behaviors** → fires every turn after the crossing. Use `maxFireCount: 1` for one-shot beats.
- **Stat without narrative consequence** → player ignores the number. Tie at least one threshold to a directive or entry.

---

## Pattern 2 — Relationship System (NPC affinity, trust, romance)

**What it is:** Per-NPC affinity variables that gate dialogue and unlock story branches.

**Use when:** The world has 1-5 key NPCs whose closeness to the player matters.
**Skip when:** >5 NPCs need tracking — use a JSON variable (see Multi-NPC Variant below).

**Composition:**
1. One numeric variable per NPC, range -100 to 100 (hostile → beloved).
2. Clear threshold semantics in behaviorRules.
3. Threshold behaviors that inject directives or toggle entries.
4. Optional: conditional entries gated on affinity (unlock new lore at high trust).

**Worked example — two NPCs:**

```
write_variable {
  id: "rel-alice",
  name: "Alice trust",
  type: "number", defaultValue: 0, min: -100, max: 100,
  category: "relationship",
  behaviorRules: "Alice's trust in the player.
    -100 to -50 = hostile, refuses to help, may attack.
    -49 to -1 = distrustful, minimal dialogue, no information.
    0 = neutral, polite but distant.
    1 to 49 = friendly, shares small talk.
    50 to 79 = close, shares secrets, offers to accompany player.
    80 to 100 = loyal, will die for the player.
    +5 to +10 for helping or agreeing. +20 for major aid.
    -5 to -15 for rudeness. -30 for betrayal or harming her allies."
}

# Entry gated on high trust — only surfaces when earned
write_entry {
  id: "alice-secret",
  name: "Alice's secret past",
  content: "Alice was once the prince's lover...",
  section: "chat-history",
  keywords: ["past", "history", "alice"],
  conditions: [{ variableId: "rel-alice", operator: "gte", value: 50 }],
  conditionLogic: "all"
}
```

**Multi-NPC variant (6+ NPCs):** use one JSON variable:
```
write_variable {
  id: "relationships", type: "json", defaultValue: {},
  behaviorRules: "Object keyed by NPC id. Each has: trust (-100 to 100), met (boolean).
    Use dot-path: relationships.alice.trust. Create entries on first meeting."
}
```

**Pitfalls:**
- **Symmetric updates** (+5 for helping, -5 for rudeness) feel mechanical. Vary magnitudes based on severity.
- **Forgetting the gated content.** If no entry or directive depends on the relationship, the number is decorative.
- **Initializing at 50.** Starting at neutral (0) and earning trust is more rewarding than starting high.

---

## Pattern 3 — Combat Loop (turn-based resource management)

**What it is:** Player takes action → damage is computed → HP updates → death or reward triggers.

**Use when:** The world has explicit combat (RPG, battle arena, survival).
**Skip when:** Combat is narrative-only (describe a fight without tracking numbers).

**Composition:**
1. Resource variables: `hp` (player), optionally `enemy-hp`, `stamina`, `mana`, with per-turn windows wide enough for a lethal blow and a full heal.
2. Precise behaviorRules on **damage ranges** and **death semantics**.
3. Death threshold behavior (`state:crossed drops-below 1`) → directive that changes the game mode to "defeated".
4. Optional: `enemy-id` variable for current enemy + enemy lore entries gated on it.
5. Optional: a combat HUD (meter parts for the HP values, a text part for the enemy name).

**Worked example:**

```
write_variable {
  id: "hp", name: "HP", type: "number",
  defaultValue: 100, min: 0, max: 100, category: "stat",
  deltaDown: 100, deltaUp: 50,         // a lethal blow and a potion both land in one turn
  behaviorRules: "Player health.
    100 = full, 50 = bloodied (narrate visible wounds), 20 = critical (hands shaking, vision blurs), 0 = defeated.
    Light hit: -5 to -15. Solid blow: -20 to -35. Critical strike: -40 to -60. Lethal: set to 0.
    Resting: +10 to +30. Healing potion: +50."
}

write_variable {
  id: "enemy-hp", name: "Enemy HP", type: "number",
  defaultValue: 0, min: 0, max: 999, category: "stat",
  precise: false,                      // jumps to the enemy's max in one turn: too wide for precise tracking
  behaviorRules: "Current enemy's health. Default 0 = no enemy. Set to enemy's max on encounter.
    Decrease as player attacks. At 0, enemy is defeated — narrate conclusion, set enemy-id to empty."
}

write_behavior {
  id: "player-defeated",
  name: "Player reaches 0 HP",
  when: { eventType: "state:crossed",
          match: { variableId: { operator: "eq", value: "hp" },
                   direction: { operator: "eq", value: "drops-below" },
                   threshold: { operator: "eq", value: 1 } } },
  then: [{ type: "set", path: "@prompt.directive.defeated",
           value: { content: "Player is defeated. Describe them losing consciousness. The next scene begins after they recover (or at a game-over screen if the world has one).",
                    position: "top", persistent: false, duration: 3 } }],
  maxFireCount: 1
}
```

**Pitfalls:**
- **Default per-turn window on a combat stat** → a critical strike or a potion is clipped to 15. Set `deltaDown`/`deltaUp`, or `precise: false` when behaviors compute the damage.
- **No `maxFireCount` on death trigger** → fires every turn after HP hits 0.
- **Damage ranges overlap with healing ranges** → numbers never change meaningfully. Keep damage > healing for tension.
- **No enemy-hp tracking** → combat is vague ("you fight it for a while"). Track the enemy for pacing.
- **Over-precise damage** (e.g., "subtract exactly 7 on a punch") → mechanical. Give a range.

---

## Pattern 4 — Choice Branching (player picks A/B/C, story diverges)

**What it is:** Key decisions that set a flag or variable, which gates later content.

**Use when:** The user wants meaningful choices (route selection, moral dilemmas, faction alignment).
**Skip when:** The story is fully emergent and the AI should decide consequences freely.

**Composition:**
1. A variable capturing the choice: a string with `options`, `aiAccess: "read"` so the AI narrates it but cannot change it.
2. The interface writes it: a `choice` part or buttons with a `set-variable` action, hidden once the choice is made. Interface writes (set-variable, choice, `api.setVariable`) raise no `state:changed`: a behavior that must react to the pick listens for `action:fired` from a `run-behavior` step on the same button.
3. Entries (conditional, chat-history) with different content per outcome.
4. Optional: a directive that shifts overall tone/arc based on the choice.

**Worked example — moral alignment:**

```
write_variable {
  id: "alignment", name: "Alignment", type: "string",
  defaultValue: "undecided",
  options: ["undecided", "light", "dark", "neutral"],
  aiAccess: "read",                    // only the player's pick writes it; AI directives are dropped
  behaviorRules: "Player's moral path, chosen once at the trial. Narrate consistent consequences."
}

# Interface: a choice part on the trial screen, hidden once alignment is set
#   options: Spare him → set alignment "light" · Execute him → "dark" · Walk away → "neutral"
#   each option's actions: set-variable alignment, then { kind: "run-behavior", actionId: "alignment-chosen" }
#   visibleWhen: { variableId: "alignment", operator: "eq", value: "undecided" }

write_behavior {
  id: "alignment-decided",
  when: { eventType: "action:fired",
          match: { actionId: { operator: "eq", value: "alignment-chosen" } } },
  conditions: [{ variableId: "alignment", operator: "neq", value: "undecided" }],
  then: [{ type: "set", path: "@prompt.directive.alignment-tone",
           value: { content: "Player has chosen {{alignment}}. Let NPCs remember this and react accordingly — fear, admiration, or indifference.",
                    position: "after_char", persistent: true } }],
  maxFireCount: 1
}

# Entry that only surfaces on the light path
write_entry {
  id: "light-path-reward",
  content: "The village welcomes {{user}} back, calling them the light-bringer...",
  section: "chat-history",
  keywords: ["village", "return", "welcome"],
  conditions: [{ variableId: "alignment", operator: "eq", value: "light" }]
}
```

When the AI itself should judge the moment ("sparing an enemy → light"), keep `aiAccess: "write"` with `options`: precise tracking then picks one value each turn, and nothing locks it. A choice that must never change is written by the interface or a behavior, never by the AI.

**Route variant — pick the branch at the START (openings + worldbooks):** when the branch is chosen up front (which heroine, which scenario, which difficulty), don't make the AI infer it mid-play. Give the card **multiple openings (greetings)**, each seeding a route flag via `initialVariables` (e.g. `{ "route": "mayu" }`) and/or bound to a **worldbook** that holds only that route's lore. Picking an opening activates its worldbook and seeds its variables — the other routes' books stay off, so contradictory routes never bleed together. See the **lore** skill, "Modules (Worldbooks / Knowledge Bases)" → "Building routes". Use this instead of one big always-on book + conditions when routes are mutually exclusive and chosen at the opening.

**Pitfalls:**
- **Branch without consequence.** If the choice doesn't change any entry or directive, the player feels their choice didn't matter.
- **Too many branches.** 2-4 outcomes is tractable. 10+ becomes unmanageable.
- **Two always-on books that contradict.** Mutually-exclusive routes on `always`-mode worldbooks inject both at once. Gate each by its opening (greeting mode) or a route condition.

---

## Pattern 5 — Inventory (items, gear, consumables)

**What it is:** A collection the player accumulates, spends, or equips.

**Use when:** Items matter for gameplay (quest items, consumables, gear with stats).
**Skip when:** "Inventory" is narrative only — describe items without tracking them.

**Composition:**
1. A JSON variable, typically an array of item objects.
2. `behaviorRules` specifying the object schema and when items are added/removed.
3. Optional: capacity cap enforced in behaviorRules.
4. Optional: a `list` part (ui-doc) reading the array, or the card frontend.

**Worked example — simple inventory with capacity:**

```
write_variable {
  id: "inventory", name: "Inventory", type: "json",
  defaultValue: [],
  behaviorRules: "Array of item objects. Schema: { id, name, qty, type }.
    type is one of: 'quest', 'weapon', 'consumable', 'misc'.
    Add with push operation: [inventory: push { id: 'sword-01', name: 'Rusted sword', qty: 1, type: 'weapon' }].
    Remove with delete by id: [inventory: delete id='sword-01'].
    Max 10 items total — if full, force the player to drop one before adding.
    Stack consumables by id: if adding 'potion' and it already exists, increment qty instead of duplicating."
}
```

**Alternative — two separate variables for clarity:**
If items have meaningful categories (quest items never get dropped; consumables do), split:
```
write_variable { id: "quest-items", type: "json", defaultValue: [], behaviorRules: "..." }
write_variable { id: "consumables", type: "json", defaultValue: [], behaviorRules: "..." }
```

**Pitfalls:**
- **No schema in behaviorRules** → inconsistent object shapes; the list can't render reliably.
- **No capacity rule** → inventory bloats, clutters prompt.
- **Tracking items the narrative ignores** → pure overhead. Only track items the player can use or lose.

---

## Pattern 6 — Time / Day Cycle (turn count → time-of-day → scheduled events)

**What it is:** World time that advances with turns, gating events to specific times.

**Use when:** The world has time-sensitive content (shops that close at night, characters with schedules, NPC sleep cycles).
**Skip when:** Time is narrative flavor only — say "three days later" without tracking.

**Composition:**
1. A string variable with `options` for the current time period (the judge picks one each turn).
2. A day counter a behavior advances, and any per-turn decay driven by `turn:complete`.
3. Conditional entries or behaviors gated on the time value.

**Worked example:**

```
write_variable {
  id: "time-period", name: "Time of day", type: "string",
  defaultValue: "Morning",
  options: ["Morning", "Afternoon", "Night"],
  behaviorRules: "Advance one period after every 2–4 player actions or one major event.
    Morning → Afternoon → Night → (new day) Morning.
    Shops closed at night, NPCs asleep, different ambience.
    Do not change mid-scene for narrative convenience — the cycle is authoritative."
}

# The day count belongs to the engine: a behavior adds 1 when a new Morning starts.
write_variable {
  id: "day-count", name: "Day", type: "number",
  defaultValue: 1, min: 1, max: 99, category: "stat",
  aiAccess: "read"
}

write_behavior {
  id: "new-day",
  when: { eventType: "state:changed",
          match: { variableId: { operator: "eq", value: "time-period" } } },
  conditions: [{ variableId: "time-period", operator: "eq", value: "Morning" }],
  then: [{ type: "set", path: "day-count", value: 1, operation: "add" }]
}

# Per-turn decay: a behavior drives it, the AI only restores it, so no precise tracking.
write_variable {
  id: "hunger", name: "Hunger", type: "number",
  defaultValue: 100, min: 0, max: 100, category: "stat",
  precise: false,
  behaviorRules: "100 = full, 50 = tired/weaker narration, 0 = starving (movement penalties, confusion).
    Drops 5 per turn on its own. Eating restores +20 to +40."
}

write_behavior {
  id: "auto-hunger-decay",
  when: { eventType: "turn:complete" },
  then: [{ type: "set", path: "hunger", value: 5, operation: "subtract" }],
  priority: 50
}

# Time-gated content — entry only surfaces at night.
write_entry {
  id: "shops-closed-at-night",
  content: "The shops are shuttered. Metal grates cover the doorways.",
  section: "chat-history",
  keywords: ["shop", "store", "market", "buy"],
  conditions: [{ variableId: "time-period", operator: "eq", value: "Night" }]
}
```

**Pitfalls:**
- **Self-loop trap:** a `state:changed` behavior whose effect writes back to the same variable re-fires forever — add `cooldownTurns` or target a different variable (`validate_world` flags `behavior-self-loop-risk`).
- **A behavior-driven value left precise-tracked** → the judge and the behavior both write it. `precise: false` (AI may still restore it) or `aiAccess: "read"` (only behaviors write it).
- **Mechanical advancement feels artificial** → consider advancing time only on travel/rest actions or major narrative beats, not raw turn count.
- **No entries or behaviors depend on time** → the variable is decorative.

---

## Pattern 7 — Cast / Roster Selection (player picks which characters are present)

**What it is:** The player chooses a subset of a large cast (idol group, harem, party, class roster) at the start, and ONLY the chosen characters appear in the story. Everyone else stays off-stage.

**Use when:** The world ships many characters and the player wants to focus on 1–N of them. "选两个成员，只有这两个出现" is exactly this pattern.
**Skip when:** All characters are always present (an ensemble where the whole cast matters every scene).

A selection variable alone changes nothing: profile entries the selection does not gate keep reaching the AI, and every character keeps showing up. The selection has to gate the profiles.

**Composition:**
1. A `json` variable (e.g. `selected-members`) holding the array of chosen names, `defaultValue: []`, **`scope: "setup"`** and `aiAccess: "read"`. Picking an opening resets session state to that opening's snapshot; only setup-scoped variables survive it, so without the scope the pick is wiped the moment the player taps an opening.
2. The selection UI writes it with `api.setVariable("selected-members", [...])` **before** `switchGreeting`, and hides itself once the variable is set (front-ui skill, persistence section).
3. **Each character's profile entry is gated on the selection:** conditions `[{ variableId: "selected-members", operator: "contains", value: "<exact name the UI writes>" }, { variableId: "selected-members", operator: "eq", value: [] }]` with `conditionLogic: "any"` (the second condition makes an empty selection mean everyone). Give profiles no keywords: an entry with conditions and keywords still needs a keyword match. A condition wins over `alwaysSend`, so the profile goes in while its character is picked (as a triggered entry: a lorebook budget cap, if set, applies to it, unlike always-send).
4. Optional gate entry: one short always-send rule naming who is on stage. Add it when other always-on entries (a group overview, the main description) mention the whole cast.

**Worked example:**

```
write_variable {
  id: "selected-members",
  name: "登场成员",
  type: "json",
  defaultValue: [],
  scope: "setup",
  aiAccess: "read",
  behaviorRules: "本场登场成员的名字，由开场选人界面写入。空数组 = 全员登场。"
}

write_entry {
  id: "profile-aria",
  name: "Aria",
  section: "system-presets",
  content: "...",
  keywords: [],
  conditions: [{ variableId: "selected-members", operator: "contains", value: "Aria" },
               { variableId: "selected-members", operator: "eq", value: [] }],
  conditionLogic: "any"
}

write_entry {
  id: "active-members-instruction",
  name: "登场成员限制",
  section: "system-presets",
  alwaysSend: true,
  content: "本场登场成员：{{selected-members}}（为空则全员登场）。只有这些成员出现在故事中；其他成员不登场、不被描写为在场、不中途加入。"
}
```

`{{selected-members}}` expands to the picked names separated by commas (empty when nothing is picked); the same value is in `<game-state>`.

**Pitfalls:**
- **Forgetting `scope: "setup"`.** The creator reports "I picked two members but the narrator says the list is empty." Check the scope first; frontend timing patches do not fix it.
- **A name mismatch.** `contains` compares exactly: the value in each profile's condition must be the string the UI writes.
- **Editing an existing card and doing only the visible half.** When a card already has all-character profiles and the creator asks for member selection, gate the profiles too; the UI and variable alone change nothing.

---

## Composing Patterns

Real worlds combine patterns:

- **A dungeon crawler** = Stat System (hp/mana) + Combat Loop + Inventory + optional Relationship System (for a party NPC).
- **A dating sim** = Relationship System (one var per love interest) + Choice Branching (date path selection) + Time/Day Cycle (scheduling dates).
- **A horror survival** = Stat System (sanity) + Inventory (rare consumables) + Choice Branching (morality) + Time/Day Cycle (night = danger spike).
- **An idol-group / large-cast simulator** = Cast/Roster Selection (player picks who's present) + Relationship System (one affinity var per chosen member) + optional Choice Branching (story routes).

When composing: create variables first, then behaviors, then gated entries last. That order lets you reference IDs that already exist.

### Package each mechanic as a MODULE

When a composed system has its own on/off state — a country the player can enter, a route, a chapter, a mini-game phase — put its entries + variables + behaviors + openings into ONE module (write_worldbook, then `{ worldbookId }` on every member; create the module FIRST so members can reference it in the same batch). One activation rule (opening pick or a condition like `location == "kingdom"`) then gates the whole mechanic: entries leave the prompt, variables leave `<game-state>`, behaviors stop firing. This beats copying the same IF condition onto every piece, keeps big cards within budget, and reads as one container on the Studio canvas.

## Pre-Flight Checklist (before writing a system)

Before calling write tools, answer:
1. **What experience does this create?** "Tension from willpower breaking" is a design goal; "a willpower variable" is not.
2. **Which pattern(s) apply?** Name them. If none apply, ask whether the user wants something truly novel or a mis-scoped request.
3. **What's the minimum entity set?** List each with its role ("variable X tracks Y, behavior Z triggers at threshold W").
4. **What are the threshold narrative beats?** Each threshold should change what the AI does. If not — drop the threshold.
5. **Who writes each value?** The judge (precise, with a window that fits), the AI by directive (`precise: false`), behaviors or the interface (`aiAccess: "read"`/`"none"`), or a `formula`.
6. **Does any part of this already exist?** Read the inventory. Extend, don't duplicate.

Skip the checklist only for trivial requests ("add a greeting", "rename this entry"). For any system spanning 3+ entities, run it.
