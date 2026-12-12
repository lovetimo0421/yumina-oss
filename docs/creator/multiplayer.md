---
title: "Multiplayer"
description: "Let friends play your card together: Standard, a shared story the AI narrates for everyone; or Custom, a game your card's own code runs, turn-based or realtime. Off until you turn it on."
---

# Multiplayer

Multiplayer lets friends play your card together. It is off by default: a card shows no way to play together until you turn it on.

The quickest way in is under the **Cover & blurb** card on the canvas: while multiplayer is off there is a dashed **Multiplayer** button; press it and multiplayer turns on, with a **Multiplayer** block under the cover. In the block you pick Standard or Custom, set the seats, see which code runs the game (one click takes you there), and find **Open a room**, with **Test it yourself** beside it on a Custom card. The rest (roles, AI seats) is behind the block's settings button, which is **Multiplayer** in **Card settings** (double-clicking the title bar of the card's frame on the canvas opens it too).

On the card page, the stats line says **Multiplayer · 2–6**, and how many rooms are open when there are any, and the card has a **Multiplayer** tab: the one place to open a room or find one (open a room, friends playing, public rooms, **Quick join**). When a friend is playing the card, a button beside **Start Playing** also says "Ann is playing · Join" and goes straight into their room. Inside the game there is only the room you are in. On a Standard card, **Multiplayer** in the game's top menu opens a room for this story (or its invite sheet, once it is open). On a Custom card, Yumina shows the room over the game: who is in, AI players, invite, and the host's **Start**; a player who pressed **Start Playing** without a room gets **Open a room** there. Friends can also be invited, from the friends list, a link or a short code; pressing **Join** takes them straight into the room.

## Which one to pick

- **Standard**: a story, an adventure, a tabletop-style scene. Everyone writes what they do, and your card's AI tells the story for all of them. No game to build. A card where each player has their own character needs that character's variables marked per player (see below).
- **Custom**: your card's own code runs the game, any game. For turn-based play (cards, board games, bluffing, voting) it uses a **Rules file** the server judges, with AI in the empty seats if you like; for a game that never stops moving (racing, shooting, tanks) it uses a **realtime rules file**, which the server runs too while each player's own moves show at once. A card can use both. With no multiplayer game in the card yet, click **Ask the assistant** and describe the game you want.

One question tells the two apart: do things in the game keep moving by themselves while nobody is pressing anything (a ball, a bullet, a car, a countdown you race against)? Yes: realtime. No, the game waits for someone to act: turn-based.

## Standard: a story together

**Players**: from 2 up to 12. The default is 2 to 6.

Each round, everyone writes what they do at the same time. When everyone online has written or pressed **I'm done**, when the countdown runs out, or when someone presses **AI's turn**, the AI gets one turn with every action, each line starting with the player's name, and writes one reply for everyone. The host picks the countdown in the room menu: 30 seconds, 1, 2 or 5 minutes, or **No limit** (it waits until everyone is ready or someone sends, however long that takes; when the host runs the turns, the host's **AI's turn** lights up once everyone has written). When the host runs the turns, only the host can send early, and the countdown still sends the round when it runs out. With fewer people than the card's minimum, the host can press **Start anyway**: the AI keeps playing the roles nobody took, whoever pays still pays, and the card's own minimum stays as you set it. Before the round goes, everyone can read what the others wrote; for games with secret moves the host can turn off **Everyone sees what others wrote** in the room menu.

**Roles to pick** are optional: without them, everyone joins as their own current persona, and the AI knows each player's persona name and description. Add the parts a player can take, from your characters in **Character and world** or as a plain name, with a one-line note. Switch on **Must pick a role** to make every joiner take a free one; a room then holds as many people as there are roles. The AI is told who plays whom.

A few lines in your lore help: tell the AI there are several players, to answer each of them, and to keep the group together unless they split up. The [Creation assistant](/creator/studio-ai) can do this for you: ask it to make the card ready for several players.

## Standard: each player's own character

A Standard room plays in one save, the host's. So every variable is shared. That is fine for the world: the day, the place, the quest. It is wrong for a character sheet. If players build a character in your card, or it tracks each player's health, class or bag, mark those variables **Each player has their own (multiplayer)**. The switch is in the variable's settings, next to **Show on the player screen**. It shows once multiplayer is on and set to Standard. A variable that has it on says **Each player's own** on its row in the canvas.

- Each player sees and changes their own value in your card's interface. A friend never changes yours.
- The AI sees everyone's values, by name, and changes the right player's.
- Every player starts from the variable's initial value.
- Playing alone, it is an ordinary variable.
- Behaviors that use it run once for each player, on that player's value: with "health reaches 0 → down", whoever's health reaches 0 goes down. After the AI answers a round they run for everyone; a button press runs them only for whoever pressed it. Cooldowns and how many times a behavior may fire are per player too, and "the player says …" listens only to that player's own lines.
- `{{name}}` in your lore still reads the host's value.
- It is not a secret. The AI sees everyone's, and your card's code can read everyone's, so hidden roles belong in a Custom card.

What you can build with it:

- Every friend who joins makes their own character on your creation screen.
- A party where each player has their own health, bag and gold.
- A romance for several players, where the heroine likes each player a different amount.
- A split party, where each player's location is their own.
- Each player's own goal or quest step.

### Making an existing card multiplayer

1. Turn on multiplayer and pick Standard.
2. Mark every variable that describes one player per player: their name, background, stats, inventory, and the switch that says their character is made.
3. In your interface, keep the input and buttons on for friends. A friend playing in a room is a player: `api.readOnly` is false for them.
4. Show your character creator when the viewer's own sheet is empty, so each friend who joins gets it with a blank sheet. Its start button saves their choices and sends a line introducing the character, which becomes their action for the round.
5. Only the host can switch the opening, run your card's own AI calls, save to session storage or add pictures. A friend who presses one sees a short notice; keep those for the host (`api.storyRoom.isHost`).
6. Add a line to your lore that several people may play, each with their own character.

The [Creation assistant](/creator/studio-ai) knows all of this: ask it to make your card multiplayer. To try it, open a room and join from a second account with the invite link.

## Custom: turn-based (rules file)

A **Rules file** is a small JavaScript file in your interface files that holds the game: who moves when, which moves are allowed, what each player may see, who wins. It runs on Yumina's game server, so nobody can peek at another player's hand.

You don't have to write it. With no multiplayer game in the card yet, click **Ask the assistant** and describe the game. The assistant writes the file, plays a few hundred test games against it on the server to catch errors and hidden cards that leak to the wrong player, and builds the table in your interface. To write it yourself instead, pick **Write it myself**: you start from a small game that works. Everything a rules file can do is in [Writing card code by hand](/creator/advanced/card-code).

## Custom: realtime games (realtime rules file)

Both modes above move in turns. A game that never stops moving (racing, shooting, tanks) is written as a **realtime rules file**: a small file in your interface files (say `game.ts`) that says how a game starts (`setup`) and how it changes each step (`step`). The game runs on Yumina's game server; each player's browser runs the same rules a little ahead for that player's own moves, so a key press shows at once, and it lines up with the server's result when that arrives. Syncing, prediction, corrections and reconnecting are the platform's job; the card writes none of it.

You don't have to write it: click **Ask the assistant** and ask for "a realtime game friends can play online". After writing the file, the assistant runs it on the server once to check for errors, how long a step takes and how much data it sends, then builds the game screen. The file can also say how a computer player plays (`bot`): then the host can add AI players in the room. To write it yourself, pick **Write it myself** for a small realtime game that works, and see [Writing card code by hand](/creator/advanced/card-code).

In the interface the card only plays the game: get it (`const rt = api.room.realtime("game.ts", game)`), report what the player is pressing with `rt.input(...)` and draw `rt.state()` every frame. Yumina opens the room, starts the game, shows who won and offers **Play again**.

Good to know:

- A room holds 2 to 16 people, signed in, and the same people who may play the card may join it (for a draft: you, its editors and its testers).
- The first person in hosts. When the host leaves, the game goes on and whoever has been in longest takes over; when a player's connection drops (a phone switching networks, a Yumina update), Yumina reconnects them by itself, back in their own seat, and the game carries on; so does one who reloads the page and comes back in.
- Every player's browser receives the whole game state, so a realtime game cannot hide anything (a hand, a fog of war). A game with hidden information uses a turn-based rules file.
- A step must be quick: a step over 60 ms stops the game, and the state holds at most 64 KB. The assistant's check says how far from the limits you are.

People in the room can talk too: after joining, `api.room.voice("join", "live:CODE")`, then `api.room.voice("mic", true)` to open the mic.

A live room can also just pass messages, with no rules file: send with `api.room.send(data, to)` (to everyone else by default, or `"host"` or one person) and receive on `api.room.onFrame`. That is enough for things that don't run on a clock: a shared drawing board, a lobby chat, a quiz buzzer. Older realtime cards run the whole game this way, in the host's browser. They still work, but other players' moves take a trip to the host before they show, and the game slows for everyone when the host's tab is in the background. Write new realtime games as a realtime rules file.

## AI in empty seats

In a rules game the host can fill empty seats with AI players. Under **AI takes empty seats** you can name them and pick the model they play with. An AI seat writes a short reply by default, enough for a move; if your AI seats should also talk during the game, raise `multiplayer.ai.maxTokens` (up to 8192, ask the assistant). An AI seat sees only what a person in that seat would see. Any number of AI seats can move at once: they take turns in line for the host's AI, so none of them plays at random because the others are busy.

Someone who joins after the game started watches. If your rules file allows it (`takeOver`), a watcher can take over an AI seat, or the seat of someone who has been gone for 2 minutes, and play on from there.

## Who pays, adult cards

The host picks **Who pays** in the room menu. **My treat**: the host pays for every AI call in the room. **Split**: each round's cost is shared equally by the players who acted in it, from their own mushies; watching is free, and everyone sees and agrees to this before joining. If a player runs out, the host covers their share. A rules game's room offers the same choice in its invite sheet: with **Split**, each AI seat move and each game-master text is shared equally by everyone in the room, and each person agrees when they sit down, up to an amount of their own they see when agreeing (the room's limit, 5,000 when the room has none). They are asked again after the host, the mode or the limit changes, after they leave or give up their seat, and when their amount is used up (the host covers them until then). Everyone sees what they have paid in the room in the invite sheet. A story room has a **Spending limit** on the whole room, 5,000 mushies per 24 hours by default; the host sees what the room has spent in the room menu and can change it any time. At the limit the round stops, and one tap from the host raises it and carries on. A rules game's room has the same limit on its AI seats: at the limit they play simple fallback moves until the host raises it with one tap. Each player's own content rules still apply: on an adult card, everyone in the room must be 18 or older with their birth year in their profile.

## Public rooms, the host leaving

On a published card, a player can press **Open a public room** on the card page's **Multiplayer** tab, or turn on **Public room** in the room menu. Public rooms are listed on that tab, and anyone can walk in or press **Quick join**, no invite needed. A public room splits the cost by default; the host can switch it to their treat. In a public room, a player who has been gone for 10 minutes gives up their seat.

The host owns the room: when the host leaves, the room closes, and so it does when the host's page has been closed or offline for over 2 minutes. Everyone sees that the host left. A quick refresh or switching away for a moment does not close it.

A rules game goes on without its host: after 2 minutes the next person in the room becomes the host. AI seats only spend the new host's mushies once they agree; until then they play simple fallback moves.

A rules game's room and a live room both start private. The host can turn on **List this room** in the invite sheet: while the room has space and isn't locked, it shows on the card page's **Multiplayer** tab and anyone can walk in or press **Quick join**; a rules game already in play can be watched. Only a published card lists rooms, and one person can list two at a time. A room that ends or closes leaves the list by itself.

Friends can walk in without the room being listed: the host turns on **Friends can join** in the room, and the host's friends see "Name is playing · Join" on the card's **Multiplayer** tab and beside **Play**. The host can **Close room**, which sends everyone out. A player's own open rooms show under **Your room** on the **Multiplayer** tab (**Back to room**), and a room code from a friend can be typed there too. A card that draws its own lobby does the same with `api.room.sendCommand("friends", { open: true })` and `api.room.sendCommand("close", {})`.

A card can also build a full online lobby of its own instead, when Yumina's room isn't enough (teams, a map vote, a big room browser); then the card does everything itself and Yumina's room stays away. The host can name a room (`api.room.sendCommand("meta", { data: { name: "Friday night" } })`) or lock it with a password (`api.room.sendCommand("password", { password: "1234" })`). A password room shows a lock in the list, and joining takes the password (`api.room.join("live:CODE", { password })`); when a player reaches a password room from an invite or "friend is playing", the platform asks for the password once on the card's behalf. To keep strangers out, don't list the room and share its code with friends. Every language version of a card shares one room list, so a player on the English version can join a room opened in Chinese. Quick match and "N people matching" work too: ask the assistant for "an online lobby with quick match and public, password and private rooms". With many rooms, `api.room.listTables({ limit: 200 })` returns up to 200; the lobby searches them (name, host, code), filters them (waiting, open now) and scrolls them inside its own box so the page never grows. The assistant builds lobbies this way.

## Try it yourself first

On a custom card, press **Test it yourself** in the canvas's **Multiplayer** block: the card opens twice side by side (on a phone, as two tabs: **1** and **2**); player 1 on the left opens a room and player 2 on the right joins it by itself. Both are you (the right one is your second seat), so you can play both sides alone, without a friend or a second account. Then press **Open a room** and play a real game with a friend; in a rules game, add an AI seat or two and play it to the end. A Standard room is tried with a friend or a second account. The assistant's playtest plays the story alone; it can't join a multiplayer room.

Before the card is published, its rooms are open to you, your editors and the testers on the card's tester list, so you can try a full game together. Its leaderboards are test boards for the same people, kept apart from the ones players will see.

## For your card's interface

In Standard mode the card's own interface keeps working: everyone sees it, its input sends that player's action for the round, and presses on its buttons change the shared game for everyone. The platform shows a thin strip above the interface with who has acted, the countdown and 'AI's turn', so the card needs none of its own. To show the party inside your interface, add `<RoomParty />`: each player's role picture and role name, with a ring on whoever acted this round; outside a room it shows nothing. To draw it yourself, read `api.storyRoom`: each entry in `people` has a name, a role name and the role's picture, and `actedIds` lists who acted this round. Each role can also have a picture: click the box beside the role and pick one of the card's images; a role linked to a character uses its portrait.

On a Custom card your interface is just the game screen. Name the game's file in the Multiplayer settings (the rules file, or the realtime rules file) and Yumina runs the room around it: opening and joining rooms, invites, AI seats, the host's **Start**, who won and **Play again**. During the game it shows only a small room tag in a corner, so the card has the whole screen.

A rules game: draw the table from each player's view, which arrives on `api.room.onFrame`, and play moves with `api.room.act(move)`. The rules file can also set its own timers (they run on the server whoever is online), keep a phase's countdown steady while people talk, and hear when someone joins, leaves or takes over a seat. It can ask the AI for a text too, a narrator or a game master's lines: the server makes the call while anyone is in the room, the host pays and it counts toward the room's spending limit. A player whose turn it is and who has been away a minute gets a "your turn" notification that takes them back into the room, and the rules can mention a seat the same way; players turn these off under "Games" in notification settings. A card that draws its own lobby instead joins rooms itself (`api.room.join("rules:CODE")`), checks `api.room.pendingTable()` and `api.room.pendingHost()` when it starts (an invite, a new room asked for from outside), lists the card's public rooms with `api.room.listTables()` and lists or unlists the room it hosts with `api.room.setPublic(true)`. The assistant knows the details: ask it, or load its multiplayer skill if you work with your own AI through [Connect your AI](/creator/connect-your-ai).
