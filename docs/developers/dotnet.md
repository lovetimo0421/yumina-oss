---
title: "C# SDK for AI NPCs in Unity, Godot .NET and mods"
description: "Yumina.Games is a C# SDK for AI NPCs in Unity, Godot .NET, MonoGame and BepInEx, MelonLoader or SMAPI mods. One .NET Standard 2.0 DLL, no dependencies. What it covers and what it leaves to the HTTP API."
---

# C# SDK

`Yumina.Games` is the C# SDK for putting Yumina's AI characters in a .NET game or mod. This page is for developers on Unity (Mono and IL2CPP), Godot 4 .NET, MonoGame / FNA, .NET 6+ or .NET Framework 4.6.2+, and for mods on BepInEx, MelonLoader or SMAPI. It covers setup, player sign-in, turns, actions, save memory, the player's own AI key, what the SDK leaves out, and errors.

## Get the DLL

The SDK is one .NET Standard 2.0 DLL with no third-party dependencies. It carries its own small JSON reader instead of Newtonsoft.Json, so it loads next to whatever your game or other mods ship.

Download [Yumina.Games.dll](https://yumina.io/downloads/games-sdk/dotnet/Yumina.Games.dll) and its IntelliSense file, [Yumina.Games.xml](https://yumina.io/downloads/games-sdk/dotnet/Yumina.Games.xml). The SDK ships as these compiled files. It is not on NuGet yet, and its source is not published.

On .NET Framework and Unity Mono, also reference the framework's own `System.Net.Http` (`<Reference Include="System.Net.Http" />`), or the build fails with CS0012.

## Set up

```csharp
using Yumina.Games;

var yumina = new YuminaClient(new YuminaOptions
{
    ClientId = "ym_…",                                   // yumina.io → Developers → your game
    TokenStore = FileTokenStore.ForApp("MyGame"),         // DPAPI-encrypted on Windows
    Language = "en",                                      // reply language, optional: "en", "zh-Hans", "ja", or a name
    UserAgent = "MyGame/1.0",
});
```

`BaseUrl` defaults to `https://yumina.io`. Change it only if Yumina gives you a test server.

Every method is async and thread-safe. Callbacks (`onText`, events) arrive on a background thread, so hand them to your main thread before you touch UI or game state. `MainThreadQueue` does that:

```csharp
readonly MainThreadQueue main = new MainThreadQueue();
void Update() => main.Drain();                                        // Unity, MonoGame; Godot: _Process, or CallDeferred

var turn = await npc.SayAsync(text, onText: line => main.Post(() => bubble.Text = line));
main.Post(() => Apply(turn));
```

A game that shows the whole line at once, such as a dialogue box, can pass `onLine` instead of `onText`. `onLine` gets the final line a few seconds before the turn returns, while Yumina still checks what the line promised. Show the line then, and apply the action only from the returned turn.

## Sign in

```csharp
if (!yumina.IsSignedIn)
{
    // PC: opens the browser; the code comes back to 127.0.0.1.
    await yumina.SignInWithBrowserAsync();

    // Or anywhere: a QR code the player scans with their phone.
    var link = await yumina.StartQrSignInAsync();
    for (int r = 0; r < link.Qr.Size; r++)
        for (int c = 0; c < link.Qr.Size; c++)
            if (link.Qr.IsDark(r, c)) DrawSquare(r, c);        // plus a light border of 4 squares
    ShowText($"{link.VerificationUri}  {link.UserCode}");
    await link.WaitAsync();
}
```

`link.Qr.ToRgba(pixelsPerModule)` returns pixels for a texture if you'd rather not draw squares. In Unity, set `OpenBrowser = Application.OpenURL` in the options.

## Talk

```csharp
var abigail = yumina.Character("abigail", CardRef.Hub(cardId));       // or CardRef.Inline(json)

Turn turn = await abigail.SayAsync(
    "Do you like amethysts?",
    inputs: new { hearts = 6, season = "summer", holding = "an amethyst" },
    allow: hearts >= 2 ? new[] { "give_item" } : new string[0],
    period: $"y{year}-{season}-{day}",
    onText: line => main.Post(() => bubble.Text = line),
    blocked: hearts < 2 ? new Dictionary<string, string> { ["give_item"] = "you barely know the player" } : null);

turn.Text;                                   // the clean line
turn.Choices;                                // three replies in the player's voice
turn.Outputs["friendship_delta"].AsNumber();
turn.Action;                                 // null, or Id / Params / Accepted / Code / Reason
turn.Raw;                                    // the turn as the server sent it, for your logs
```

`SayAsync` continues the same conversation until you call `EndConversation()`, which you do when the player walks away. When the game speaks instead of the player, send the text as a stage direction in square brackets: `"[The player hands you a parsnip.]"`.

## Narrow an action for this turn

When what a character can give depends on the moment (what this NPC carries, how much gold is in their purse), pass an `Allow` instead of a plain id. The character sees only these values, and Yumina refuses any other:

```csharp
var carried = npc.Inventory.Select(i => i.Name);                     // e.g. "Bandage", "Rice wine"
var turn = await npc.SayAsync(text, inputs: facts, allow: new object[]
{
    Allow.Action("give_item").Only("item", carried),
    Allow.Action("give_gold").Range("amount", 0, npc.Gold),
    "teach",                                                         // a plain id: as the manifest says
});
```

The manifest still sets the outer bounds. `Only` keeps values inside the manifest's own `enum` when it has one, and `Range` stays inside its `min`/`max`. If nothing is left (the NPC carries nothing), the action is not offered and the character is told so.

## Apply actions

```csharp
if (turn.Action is { Accepted: true } a)
{
    switch (a.Id)
    {
        case "give_item":
            bool ok = inventory.TryAdd(a.Text("item"));
            abigail.Report(turn, ok, ok ? "the player got it" : "backpack full");
            break;
        case "give_gold":
            player.Gold += (int)a.Number("amount");
            abigail.Report(turn, true);
            break;
    }
}
```

Report every accepted action, applied or not. The character hears the result on its next line, and an action that didn't happen doesn't count toward its limits. Reports wait in the `Character` object and go out with the next line. An accepted action that was never reported (the player quit first) counts as done.

A refused action (`Accepted == false`) has a `Code`: `limit`, `not_allowed`, `invalid_params`, `unknown_action` or `said_not_done`. `said_not_done` means the line handed something over without asking your game, and `Said` holds what. `Params` holds what the character asked for.

Never apply a refused action, but do handle it. The character's line already promised something, so add a word of narration ("He pats his empty sleeve."). On its next line the character is told it did not happen.

## Save and load

```csharp
yumina.Memory.Changed += head => currentSave.YuminaMemory = head;   // or read yumina.Memory.Head when saving
yumina.Memory.Load(loadedSave.YuminaMemory);                         // null for a new game
```

Call `Memory.Load` every time the player loads a save or starts a new game, before the next line. Until you do, the client still holds the head of whatever was played last, and the characters remember the wrong timeline.

## The player's own AI key

A player without a Yumina account can play on their own key for any OpenAI-compatible chat API (DeepSeek, OpenAI, OpenRouter, a local Ollama or LM Studio):

```csharp
var yumina = new YuminaClient(new YuminaOptions
{
    ClientId = "ym_…",
    OwnKey = new OwnKeyApi { Url = "https://api.deepseek.com/v1", Key = playerKey, Model = "deepseek-chat" },
});
var ms = await yumina.Options.OwnKey.TestAsync();                 // one short call to check key, address and model
var models = await yumina.Options.OwnKey.ListModelsAsync();       // empty when the API doesn't list them
```

`SayAsync` then runs the turn in the game against that API, with the same manifest, allowed actions and per-period limits, and nothing is charged. `IsLocal` is true for an address only this PC can reach. What the characters remember is kept in your save instead of on Yumina:

```csharp
currentSave.YuminaLocalMemory = yumina.LocalMemory.Export();   // when saving
yumina.LocalMemory.Import(loadedSave.YuminaLocalMemory);       // when loading; null for a new game
```

## What the C# SDK doesn't have

The C# SDK covers sign-in, character turns, actions, memory and the player's own key. It has no calls for these, which the [JavaScript SDK](./javascript) has. Call the [HTTP API](./http) directly for them:

- Voice: reading a line aloud (`POST /api/ai/v1/speech`, `GET /api/ai/v1/voices`)
- Hearing the player: `POST /api/ai/v1/transcriptions` for a recorded clip
- Whole worlds, a card with several AIs (`POST /api/ai/v1/worlds/…`)
- Your own server (the open-source edition)

The model is set for the whole client with `YuminaOptions.Model` (an id from `GetModelsAsync()`), not per turn.

## Errors

Every failed call throws `YuminaException` with `Status` (the HTTP status, or 0 when the request got no answer) and `Code`. Two helpers cover the common cases: `NeedsSignIn` means show sign-in again, and `NeedsMushies` means the player is out of mushies, Yumina's credits, so open the `PlansUrl` from `GetAccountAsync()`.

## Engines and mod loaders

| Where | Notes |
| --- | --- |
| Unity | Drop `Yumina.Games.dll` into `Assets/Plugins`. WebGL builds can't use `HttpClient`, so use the [JavaScript SDK](./javascript) there. For a mod with no UI of its own, Yumina has a ready IMGUI talk window (sign-in, streaming, suggested replies, refusals; you write one adapter class). It is not published yet, so write to support@yumina.io for it. |
| Godot 4 (.NET) | Reference the DLL from your `.csproj`. Marshal callbacks with `CallDeferred`. |
| BepInEx / MelonLoader | Ship the DLL next to your plugin. Tested in a Unity 2022.3 Mono game. |
| SMAPI (Stardew Valley) | Reference the DLL and ship it in your mod folder. The [Stardew example](./example-stardew) starts from a project that already does this. |
