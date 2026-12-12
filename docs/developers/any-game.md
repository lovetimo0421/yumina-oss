---
title: "Any game: an AI NPC mod without the developers"
description: "How to write an AI NPC mod for a single-player game that has no Yumina support, with the yumina-mod tool and notes from Lua, Unity and Unreal runs."
---

# Any game: a Yumina mod for a game that has no Yumina support yet

This page is for modders who want AI characters in a game whose developers haven't added Yumina. You, or the AI you work with, read the game and write a small mod. The mod lets the player talk to the game's characters, and the characters can do a few real things in the game.

The page was written from three runs in which an AI built such a mod alone: a Lua game (31 min), a Unity game (35 min) and an Unreal 5.4 game (40 min). With the tool and template described here, a fresh AI did the Unity game again in 25 minutes. The notes below are what those runs had to find out.

Do this only for single-player games you own. Never do it for a game with anti-cheat (EasyAntiCheat, BattlEye, GameGuard…), because players get banned. `yumina-mod detect` refuses those games.

## What you build

1. A key (or a dialogue option) lets the player type their own words to a character who is on screen.
2. The words go through Yumina with a card for that character, built from the player's own copy of the game at runtime (name, description, a few of its real lines). Nothing from the game ships in the mod.
3. The reply shows in the game, best in the game's own speech bubble or dialog.
4. A few manifest actions the game really performs (money, an item, healing, a discount, how the character feels about the player), reported back, and refused when the game's rules say no.
5. Memory follows the save: load an older save and the characters remember only what happened before it.

The code that is specific to one game came to 350 to 450 lines in each of the three runs.

## The Mod Workshop: let an AI do it

`yumina-mod workshop` opens a window that lists the Steam games on the PC and says which ones it can make a mod for. The player picks who does the work:

| Who | How it runs | Cost |
| --- | --- | --- |
| Yumina's AI | Nothing to install. Each step goes through Yumina (`POST /api/ai/v1/agent/completions`). | The player's mushies (Yumina's credits), at the Studio assistant's rate, up to a spending limit the player sets |
| The player's own Claude Code | Started headless with only the tools below. | No mushies |
| Any other AI with MCP (Codex, Cursor, Claude Desktop) | The window shows the server to add and the first message to send. | No mushies |

Whoever does the work gets the same tools, from `yumina-mod mcp --game "<game folder>"`:

- prepare: record the game folder, back up, decompile, install the loader, start the project
- read and search the game's code
- write the mod, build it and launch the game
- drive the test bridge and take screenshots
- finish

The AI writes only inside the mod project. A workshop mod's own code is checked when it builds, and the check refuses network calls, starting other programs, the registry, writing files, loading other code, and native or unsafe code.

Workshop mods share one client (`yumina-workshop`), send their manifest with each turn and sign in through the PC's browser, so the player registers nothing. Every call is logged to `activity.jsonl` in the work folder, and the window shows it. `finish` builds the mod for play, puts the saves back as they were before testing, and leaves the mod installed. The window's "Remove" takes it out again.

## The tool: yumina-mod

`yumina-mod` is a command-line tool that does the steps that are the same for every game. It is not published yet, as a download or as source. Until it is, write to support@yumina.io for it. If you get it as source (`tools/YuminaMod`), build it once with `dotnet build tools/YuminaMod -c Release`.

| Step | Command |
|---|---|
| What engine, which save folder, Steam id, anti-cheat | `yumina-mod detect "<game folder>"` |
| Record the game folder before touching it | `yumina-mod snapshot "<game>" --out <work>\before.json` |
| Back up saves and settings (Unity: LocalLow + PlayerPrefs) | `yumina-mod backup-saves "<game>" --work <work>` |
| The game's code, to read | `yumina-mod decompile "<game>" --out <work>\code` |
| Install the mod loader (Unity Mono: BepInEx 5, pinned and checksummed) | `yumina-mod install-loader "<game>" --work <work>` |
| A mod project from the template | `yumina-mod new "<game>" --out <work>\mod --name "<Mod name>" --client ym_… --base <Yumina address>` |
| Build, copy into the game, test bridge on | `yumina-mod build <work>\mod --dev` (`--restart` closes the game first and starts it again) |
| Start / close the game | `yumina-mod launch "<game>" --windowed` (`--direct` if Steam shows a launch options dialog) · `yumina-mod stop "<game>"` |
| Drive the running mod without the window in focus | `yumina-mod dev "help"`, `dev "people"`, `dev "talk 0"`, `dev "say …" --wait` (returns the reply), `dev "transcript"`, `dev "recall <character id>"`, `dev "log"`, `dev "shot C:\…\a.png"` |
| Put everything back | `stop` → `uninstall-loader --work --forget-signin` → `restore-saves --work` → `verify "<game>" --snapshot <work>\before.json` |

Today the tool covers every step for Unity Mono (64-bit) games. For other engines `detect` says what it found, and [What the three runs learned](#what-the-three-runs-learned) says how the runs did the rest by hand.

## The order that works

1. `detect`, `snapshot`, `backup-saves`. Nothing else before these.
2. Register the game on Yumina (Developers → Register a game or mod). One account can have 10, so delete an old one first if yours is full. Then write the manifest: the inputs the game will send each turn, and two or three actions the game can really do. `new` writes a `yumina-manifest.json` to start from. That file is built into the mod and sent with each turn while the game is in development, so you can change it without saving it on Yumina each time. Use conditions (`when`) for the game's rules where you can, and `blocked` with a reason for rules only the game knows.
3. `decompile` and read. Look for:
   - who is on screen now (a battle's enemies, a shop's keeper, an NPC in dialogue)
   - where their name, description and lines are, often a localization table, which you read in the game's current language
   - the player's money, items and health, and the functions the game itself uses to change them
   - the save and load functions
   - the input handlers, to keep the game's hotkeys quiet while the player types
4. `install-loader`, `new`, fill in `GameAdapter.cs`, `build --dev`, `launch`.
5. Sign in once. `dev "signin"` gives the URL a phone would open. Open it in a browser where you are signed in to Yumina, and allow.
6. Test every point in [What you build](#what-you-build) through the bridge, with screenshots: a reply in the game, each action applied (check that the number changed in the game's own UI), each refusal (a rule, a used-up limit), and memory after save, quit and load. Mark every shortcut you take for testing (setting an enemy's health, skipping a fight) as a shortcut.
7. Put everything back and `verify`. Delete `dev-bridge.on` before anyone else gets the mod.

## What the three runs learned

### Starting the game

Running the exe of a Steam game directly often makes Steam restart it, and the second copy says another is already running. Launch through Steam (`launch`). Some games show a Steam launch options dialog (DirectX 11/12) that automation can't click. Close it and use `--direct`, which runs the exe with `SteamAppId` set.

### Sending input

Keys and clicks posted into a game window don't reach most engines (SDL, Unreal input) unless the window has focus, and taking focus disturbs the person using the PC. Drive the mod through its own test bridge. The template has one, and it is off unless `dev-bridge.on` exists. For test shortcuts, call the game's own functions.

### Unity: surviving the first scene change

Many games destroy BepInEx's manager object, and the plugin's `Update` goes with it. The template puts everything on its own object (`DontDestroyOnLoad`, `HideFlags.HideAndDontSave`).

### Character ids that survive a load

Use the game's content id (a card tag, an enemy key), never an object's instance id. Instance ids change on every load, and the character forgets everything.

### Where the reply goes

The best place is the game's own speech bubble or dialog box, enlarged for long lines. A game with no dialogue at all, such as a card game, still has some popup with a text field (a naming dialog worked). The template's IMGUI window works everywhere as a fallback.

### Memory and saves

Keep the memory head per save slot in a small file next to the mod (`MemorySidecar` in the template). Commit it when the game writes a save, and restore it when the game loads one. Games often have several slots, and "Continue" may load a different one than you expect (This Turn vs GameSave). Hook the engine's save and load calls instead of a menu button.

### Unreal (UE4SS, Lua)

Pick the UE4SS build for the game's UE version. `detect` shows the version, and 5.4 needed an experimental build. UE4SS Lua can't make HTTPS calls, so run [Yumina Link](./link) next to the game and use its file drop-box (`<id>.yumina-request.json` → `<id>.yumina-response.json`, polled each tick). Hook the game's save functions (`GameplayStatics:SaveGameToSlot` / `LoadGameFromSlot`). Refresh the game's own widgets after changing a value. An attribute change alone didn't redraw the gold counter.

### Lua games with official mods (Klei)

The mod folder that the game's own comment names may be wrong. Look for the folder the engine really reads (`steam-<id>\mods`). The game's HTTP may give up after a few seconds while a turn takes 5 to 10, so use [Link's file drop-box](./link#file-drop-box).

### Steam Cloud

While you test, Steam may upload the session's saves. After restoring the local files, tell the player to choose the local files if Steam reports a cloud conflict next time.

## The manifest, from experience

A condition (`when`) is `{ "input": "<an input id>", "reason": "…" }` plus one of `"min"`, `"max"` (number inputs), `"is"` (equals) or `"in"` (one of a list). All of an action's conditions must hold for it to be on offer. `onlyWhenAsked: true` keeps a character from doing the action unasked.

- Write two or three actions that the game can do in one call each. Give money a range (`min`/`max`). Make items an enum that the game narrows each turn (`allow` with `Only`). Move a relationship one step at a time, with a per-period limit.
- Send the facts your conditions need as inputs (`hp_below_half`, `relationship`). Yumina then checks them every turn, and the character declines in its own words.
- A character may do an allowed action unasked (a wall "mended the town" twice without being asked). Describe each action as something the character does when the player asks or earns it.
- Limits count per character, so a new character id starts a fresh count.

## Checking that it works

- **Refusals.** They rarely show as `rejected`. An action that a condition or a limit rules out isn't offered at all, so the character declines in its own words and proposes nothing. Check the developer console's turn log. Each turn lists the actions not offered and why, and what the game sent as `blocked`.
- **Memory.** Ask neutral questions: "Have we met?", not "You remember my red die, right?". A model plays along with a leading question even when it remembers nothing. Check with `dev "recall <character id>"`, which shows what Yumina keeps for that character in the current save.
- **Roguelikes.** A save made mid-fight may carry the random state, so after loading you may never meet the same character again. Save where the game itself saves (leaving a map node), or check memory with `recall`.
- **Unity hotkeys.** The keys to silence while the player types are usually read with `Input.GetKeyDown` in several `Update` methods. Search the decompiled code for it and patch each one (`return !GameAdapter.Typing`).
- **Speech bubbles.** The game's own bubble is sized for its short lines. Measure the text (`TMP_Text.GetPreferredValues`), grow the background, text box and tail together, and keep the bubble up longer for longer lines.
