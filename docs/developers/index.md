---
title: "Yumina for Games: AI NPCs players talk to in their own words"
description: "Add an AI NPC to a Unity, Godot or web game with the Yumina SDK for C# and JavaScript. Free for the developer: the player's own account pays for the AI."
---

# Yumina for Games

Yumina for Games puts AI characters in your game: NPCs the player talks to in their own words. This page is for a game or mod developer who has not used Yumina before. It says what you get, then takes you from registering a game to a first conversation in five steps.

Each one stays in character, reacts to what is happening in the game and remembers what was said in that save. It can also ask your game to do something (give an item, change friendship, start a quest). Your game checks the request and applies it with its own rules.

## What you get

It costs you nothing. Players sign in with their Yumina account, and their own mushies (Yumina's credits) pay for the AI. You get no AI bill and your build holds no key.

Memory follows the save. Every turn returns a memory id that your game stores in its save file. Load an older save and the characters remember that timeline, with nothing from a branch the player didn't save.

The AI only proposes. You declare what characters may do, with parameters and limits. Yumina checks each request against that, and your game still decides and applies it.

Writers can make characters for your game. Register it once and they write cards for it in Yumina Studio, the card editor on yumina.io. Your game lists them with one call.

It works from any engine:

| Your game | Use |
| --- | --- |
| C#: Unity, Godot .NET, MonoGame, BepInEx / MelonLoader / SMAPI mods | [C# SDK](./dotnet) |
| Godot with GDScript | [Godot](./godot) |
| JavaScript: web games, Electron, Node | [JavaScript SDK](./javascript) |
| Anything else that can send HTTPS | [Plain HTTP](./http) |
| Mods that can only run scripts | [Yumina Link](./link) |

## Get a character talking in five steps

### 1. Register your game

Sign in at [yumina.io](https://yumina.io), open **Developers** from your avatar menu ([yumina.io/app/developer](https://yumina.io/app/developer)), and register your game or mod. You get a `client_id`. Pick a manifest template and talk to a character under **Try it** before you write any code. While the game is in development, only you and the testers you name can sign in to it.

### 2. Sign the player in

On a PC the SDK can open the browser. Anywhere else (Steam Deck, consoles, full screen), show a QR code that the player scans with their phone:

::: code-group

```csharp [C#]
var yumina = new YuminaClient(new YuminaOptions {
    ClientId = "ym_…",
    TokenStore = FileTokenStore.ForApp("MyGame"),
});
if (!yumina.IsSignedIn) {
    var link = await yumina.StartQrSignInAsync();
    ShowQr(link.Qr, link.UserCode, link.VerificationUri);   // draw link.Qr.IsDark(row, col) as squares
    await link.WaitAsync();
}
```

```js [JavaScript]
// npm install @yumina.io/games
import { Yumina, Card } from "@yumina.io/games";

const yumina = new Yumina({ clientId: "ym_…" });      // a browser keeps the sign-in in localStorage
if (!(await yumina.isSignedIn())) {
  const link = await yumina.startQrSignIn();
  showQr(link.qr.rows, link.userCode, link.verificationUri);   // rows[r][c] === "1" is a dark square
  await link.wait();
}
```

:::

### 3. Talk

`inputs` is what your game knows right now. `period` is your game's current day, week or run, which per-period limits count against.

::: code-group

```csharp [C#]
var mira = yumina.Character("mira", CardRef.Inline(miraCardJson));     // or CardRef.Hub(publishedCardId)
var turn = await mira.SayAsync("Morning! Anything warm?",
    inputs: new { hearts = 3, weather = "foggy" }, period: "spring-3",
    onText: line => bubble.Text = line);                                // streams, clean
ShowChoices(turn.Choices);                                              // three replies in the player's voice
```

```js [JavaScript]
const mira = yumina.character("mira", Card.inline(miraCard));          // or Card.id(publishedCardId)
const turn = await mira.say("Morning! Anything warm?", {
  inputs: { hearts: 3, weather: "foggy" }, period: "spring-3",
  onText: (line) => (bubble.textContent = line),                       // streams, clean
});
showChoices(turn.choices);                                             // three replies in the player's voice
```

:::

### 4. Apply what the character asked for, and report what happened

::: code-group

```csharp [C#]
if (turn.Action is { Accepted: true } a && a.Id == "give_item") {
    bool ok = inventory.TryAdd(a.Text("item"));
    mira.Report(turn, ok, ok ? "the player got a coffee" : "backpack full");
}
```

```js [JavaScript]
if (turn.action?.accepted && turn.action.id === "give_item") {
  const ok = inventory.tryAdd(turn.action.params.item);
  mira.report(turn, ok, ok ? "the player got a coffee" : "backpack full");
}
```

:::

### 5. Keep the memory with the save

::: code-group

```csharp [C#]
save.YuminaMemory = yumina.Memory.Head;      // when the game saves
yumina.Memory.Load(save.YuminaMemory);       // when a save is loaded (null for a new game)
```

```js [JavaScript]
save.yumina = yumina.save();     // when the game saves
yumina.load(save.yumina);        // when a save is loaded (null for a new game)
```

:::

Next, read [how it works](./concepts), then the page for your engine in the table above. The [Stardew Valley example](./example-stardew) shows all five steps inside a real game.

To run a card inside your own app with your own model call and no Yumina server, use the [engine package](./engine).
