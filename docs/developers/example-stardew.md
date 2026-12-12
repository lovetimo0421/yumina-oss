---
title: "Stardew Valley AI mod on the Yumina kit"
description: "Build a Stardew Valley AI mod with the Yumina kit: a SMAPI project where villagers answer what the player types, remember it, and give gifts."
---

# Stardew Valley: a mod on the Yumina kit

This page is for mod makers who want Stardew Valley villagers to answer what the player types, remember it, and give gifts. You start from Yumina's Stardew kit, a library named `Yumina.Games.Stardew`, so you don't write the mod from scratch. The developer console makes a SMAPI project from your game's manifest, and that project builds and plays without changes.

## From the console to the game

You need Stardew Valley, [SMAPI](https://smapi.io) and the .NET 6 SDK or newer.

1. **Register the game.** On yumina.io, go to Developers → Register a game or mod. Choose the kind "A mod for someone else's game" and enter Stardew Valley's Steam id, `steam:413150`.
2. **Write the manifest.** Manifest → Start from a template → "Stardew Valley (Yumina kit)". The kit handles every input and action in the template. Change what you like: what villagers may give, from how many hearts (each action's "When it's on offer"), and how often.
3. **Try it.** Talk to a villager in Try it and check the lines and the actions.
4. **Download the starter project.** Code → Download the starter project. Unzip it and run `dotnet build <Project>`. The build installs the mod into the game's Mods folder.
5. **Play.** Start the game with SMAPI, load a save, face a villager and press **Q**. The first time, the player signs in with one click in the browser, or picks a provider in the settings and pastes their own API key.
6. **Submit for review** from Overview when the mod is ready. Until it is approved, only you and your testers can sign in.

## What the kit does

| Area | What the kit does |
| --- | --- |
| Talking | Uses the game's own UI: Stardew's text box, dialogue box and question menu. Gifts come from the game's backpack grid. |
| Settings | Drawn like the game's menus, in a section at the top of the Options tab and on F9. Includes help pages, a connection test and Generic Mod Config Menu support. |
| Finding it | Lewis sends a letter the day after install, and the talk key shows in a speech bubble over the villager you face. |
| Villager cards | Built from the player's own game: age, manner, birthday, gift tastes and some of the villager's real lines, in the game's language. Villagers from other mods work too. No game text ships with the mod. |
| Actions | Gifts, items, gold and plans to meet follow the game's rules and are reported back to the character. A villager waits where you agreed, and remembers if you didn't come. |
| Memory | Lives in the save, so loading an older save rewinds what villagers know. The player can read what each villager remembers, a page per villager. |

Players choose how to pay for the AI. With a Yumina account they get free mushies (Yumina's credits) every month. Or they use their own API key: DeepSeek, OpenAI, OpenRouter, Gemini, Claude, Kimi, SiliconFlow, a local Ollama, or any OpenAI-compatible API.

When a player with their own key is also signed in to Yumina, the key goes with each turn and is never stored, so memory, action checks and your stats work as usual. Signed out, or on a local model, turns run on the player's PC.

## The ids the kit knows

| Kind | ids |
| --- | --- |
| inputs | player_name, hearts, relationship, date, season, day, year, time, weather, location, holding, gifted_today, first_talk_today, your_birthday_today, festival_today, player_spouse, player_money, farm_name |
| actions | give_item (item: the game's item name, in English or the player's language), give_gold (amount), invite (place: a location's name such as Stardrop Saloon or Beach; hour) |
| output | friendship_delta (capped per day; players can change the cap) |

Any other id in your manifest gets a stub in the starter project's `ModEntry.cs`:

```csharp
var valley = Valley.Start(this, new ValleyOptions { ClientId = "ym_…", Name = "My Mod" });
valley.Input("quest_board", npc => Game1.player.questLog.Count);          // an input of your own
valley.Action("teach_recipe", ctx =>                                      // an action of your own
{
    string recipe = ctx.Action.Text("recipe");
    Game1.player.cookingRecipes.TryAdd(recipe, 0);
    ctx.Report(true, "the player learned " + recipe);
});
```

Where you can, put rules in the manifest (an action's "When it's on offer") and not in code. Yumina checks manifest rules every turn, and the character declines with your reason.

## Let players change it without code: content packs

Add a `packs` block to the manifest and your game's page on yumina.io offers "Make a content pack". In it a player can:

- write who each villager is and what the whole town knows
- turn each action on or off, and set how close the player must be, which items and how much money
- try the result in the browser
- download one folder to drop into Mods

The kit reads every content pack in Mods whose `ContentPackFor` is your mod. Each pack is a `yumina-pack.json`. Its words go into the villager's card, and its rules into each turn's `allow` and `blocked`. A pack can only narrow what your manifest allows. It can't add actions.

```json
"packs": {
  "loader": "smapi",
  "modId": "your mod's UniqueID",
  "characters": [{ "id": "Abigail", "name": "Abigail", "names": { "zh": "阿比盖尔" } }]
}
```

`characters` lists the people the editor offers, by the game's internal name (`NPC.Name`). Adding `packs` is a manifest change, and it is reviewed like any other.

## Where the kit's files are

The kit ships as compiled files. Its source is not published.

- The starter project carries the DLLs in its `lib` folder and already references them.
- The same files are on yumina.io: [Yumina.Games.dll](https://yumina.io/downloads/games-sdk/dotnet/Yumina.Games.dll), [Yumina.Games.Stardew.dll](https://yumina.io/downloads/games-sdk/dotnet/Yumina.Games.Stardew.dll), and their API notes for IntelliSense, [Yumina.Games.xml](https://yumina.io/downloads/games-sdk/dotnet/Yumina.Games.xml) and [Yumina.Games.Stardew.xml](https://yumina.io/downloads/games-sdk/dotnet/Yumina.Games.Stardew.xml).

For the smallest working example, download the starter project for a manifest made from the unchanged template. Its `ModEntry.cs` is one `Valley.Start` call, because the kit handles every id in that manifest.
