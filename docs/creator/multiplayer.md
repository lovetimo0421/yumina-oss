---
title: "Multiplayer"
description: "Let friends play your card together: Standard, a shared story the AI narrates for everyone; or Custom, a game your card's own code runs, turn-based or realtime. Off until you turn it on."
---

# Multiplayer

Multiplayer lets friends play your card together. It is off by default: a card shows no way to play together until you turn it on.

The quickest way in is under the **Cover & blurb** card on the canvas: while multiplayer is off there is a dashed **Multiplayer** button; press it and multiplayer turns on, with a **Multiplayer** block under the cover. In the block you pick Standard or Custom, set the seats, see which code runs the game (one click takes you there), and find **Open a room** (Standard) or **Open a table** and **Test it yourself** (Custom). The rest (roles, AI seats) is behind the block's settings button, which is **Multiplayer** in **Card settings** (double-clicking the title bar of the card's frame on the canvas opens it too).

Players see a **Multiplayer** badge on the card and a **Play with friends** button next to **Start Playing**. Friends join only by invite: from the friends list, a link, or a short code.

## Which one to pick

- **Standard**: a story, an adventure, a tabletop-style scene. Everyone writes what they do, and your card's AI tells the story for all of them. Nothing to build; your card works as it is.
- **Custom**: your card's own code runs the game, any game. For turn-based play (cards, board games, bluffing, voting) it uses a **Rules file** the server judges, with AI in the empty seats if you like; for a game that never stops moving (racing, shooting, tanks) it uses a **live room**. A card can use both. With no multiplayer game in the card yet, click **Ask the assistant** and describe the game you want.

## Standard: a story together

**Players**: from 2 up to 12. The default is 2 to 6.

Each round, everyone writes what they do at the same time. When everyone online has written or pressed **I'm done**, when the countdown runs out, or when someone presses **AI's turn**, the AI gets one turn with every action, each line starting with the player's name, and writes one reply for the whole table. The host picks the countdown in the room menu: 30 seconds, 1, 2 or 5 minutes, or **No limit** (it waits until everyone is ready or someone sends, and goes on its own 5 minutes after the round's first action, so one quiet player cannot hold the table). When the host runs the turns, only the host can send early, and the countdown still sends the round when it runs out. With fewer people than the card's minimum, the host can press **Start anyway**: the AI keeps playing the roles nobody took, whoever pays still pays, and the card's own minimum stays as you set it.

**Roles to pick** are optional: without them, everyone joins as their own current persona, and the AI knows each player's persona name and description. Add the parts a player can take, from your characters in **Character and world** or as a plain name, with a one-line note. Switch on **Must pick a role** to make every joiner take a free one; a table then holds as many people as there are roles. The AI is told who plays whom.

A few lines in your lore help: tell the AI there are several players, to answer each of them, and to keep the group together unless they split up. The [Creation assistant](/creator/studio-ai) can do this for you: ask it to make the card ready for several players.

## Custom: turn-based (rules file)

A **Rules file** is a small JavaScript file in your interface files that holds the game: who moves when, which moves are allowed, what each player may see, who wins. It runs on Yumina's game server, so nobody can peek at another player's hand.

You don't have to write it. With no multiplayer game in the card yet, click **Ask the assistant** and describe the game. The assistant writes the file, plays a few hundred test games against it on the server to catch errors and hidden cards that leak to the wrong player, and builds the table in your interface.

## Custom: realtime games (live rooms)

Both modes above move in turns. A game that never stops moving (racing, shooting, tanks) uses a **live room**: the server only passes messages between the people in the room, and the game runs in the host's browser, the same code the card runs alone. No rules file needed: set **Rules file** to **None**. The room works while you build; once the game works, switch multiplayer on and pick **Custom** so the card page shows the multiplayer badge and **Play with friends**. A room holds 2 to 16 people, signed in, and the same people who may play the card may join it (for a draft: you, its editors and its testers).

Join with `api.room.join("live:CODE")`, send with `api.room.send(data, to)` (to everyone else by default, or `"host"` or one person), and receive on `api.room.onFrame`. The first person in hosts; when the host leaves, whoever has been in longest takes over. Invites work the same way: `api.room.invite({ roomId: "live:CODE" })` and `api.room.pendingTable()`. When a player comes in through **Play with friends**, `api.room.pendingHost()` returns true (once), so the card can open its own multiplayer lobby straight away. People in the room can talk too: after joining, `api.room.voice("join", "live:CODE")`, then `api.room.voice("mic", true)` to open the mic. The host's browser is trusted, so it suits friends and party games, not ranked play with prizes. To build one, ask the assistant to make the game playable online in realtime.

## AI in empty seats

In a rules game the host can fill empty seats with AI players. Under **AI takes empty seats** you can name them and pick the model they play with. An AI seat writes a short reply by default, enough for a move; if your AI seats should also talk at the table, raise `multiplayer.ai.maxTokens` (up to 8192, ask the assistant). An AI seat sees only what a person in that seat would see. Any number of AI seats can move at once: they take turns in line for the host's AI, so none of them plays at random because the others are busy.

Someone who joins after the game started watches. If your rules file allows it (`takeOver`), a watcher can take over an AI seat, or the seat of someone who has been gone for 2 minutes, and play on from there.

## Who pays, adult cards

The host picks **Who pays** in the room menu. **My treat**: the host pays for every AI call at the table. **Split**: each round's cost is shared equally by the players who acted in it, from their own mushies; watching is free, and everyone sees and agrees to this before joining. If a player runs out, the host covers their share. A rules table offers the same choice in its invite sheet: with **Split**, each AI seat move and each game-master text is shared equally by everyone at the table, and each person agrees when they sit down, up to an amount of their own they see when agreeing (the table's limit, 5,000 when the table has none). They are asked again after the host, the mode or the limit changes, after they leave or give up their seat, and when their amount is used up (the host covers them until then). Everyone sees what they have paid at the table in the invite sheet. A story room has a **Spending limit** on the whole room, 5,000 mushies per 24 hours by default; the host sees what the room has spent in the room menu and can change it any time. At the limit the round stops, and one tap from the host raises it and carries on. A rules table has the same limit on its AI seats: at the limit they play simple fallback moves until the host raises it with one tap. Each player's own content rules still apply: on an adult card, everyone at the table must be 18 or older with their birth year in their profile.

## Public rooms, the host leaving

On a published card, a player can press **Open a public room** on the card page's **Multiplayer** tab, or turn on **Public room** in the room menu. Public rooms are listed on the card page, and anyone can walk in or press **Quick join**, no invite needed. A public room splits the cost by default; the host can switch it to their treat. In a public room, a player who has been gone for 10 minutes gives up their seat.

The host owns the table: when the host leaves, the room closes, and so it does when the host's page has been closed or offline for over 2 minutes. Everyone sees that the host left. A quick refresh or switching away for a moment does not close it.

A rules game goes on without its host: after 2 minutes the next person at the table becomes the host. AI seats only spend the new host's mushies once they agree; until then they play simple fallback moves.

A rules game's table starts private. Its host can list it with **List this table** in the invite sheet: the table then shows on the card page's **Multiplayer** tab with its seats, and anyone can sit down or press **Quick join**; a game already in play can be watched. Only a published card lists tables, and one person can list two at a time. A table that ends or closes leaves the list by itself.

Live rooms can be public too: the host turns on **List this room** in the invite sheet, and while the room has space and isn't locked it is listed on the card page's **Multiplayer** tab for anyone to walk in. The card's own online menu can list them with `api.room.listTables()`.

A card can build a full online lobby too. The host can name a room (`api.room.sendCommand("meta", { data: { name: "Friday night" } })`, also shown on the card page) or lock it with a password (`api.room.sendCommand("password", { password: "1234" })`). A password room shows a lock in the list, and joining takes the password (`api.room.join("live:CODE", { password })`). To keep strangers out, don't list the room and share its code with friends. Every language version of a card shares one room list, so a player on the English version can join a room opened in Chinese. Quick match and "N people matching" work too: ask the assistant for "an online lobby with quick match and public, password and private rooms". With many rooms, `api.room.listTables({ limit: 200 })` returns up to 200; the lobby searches them (name, host, code), filters them (waiting, open now) and scrolls them inside its own box so the page never grows. The assistant builds lobbies this way. The card page's **Multiplayer** tab shows six first; **Show all** opens the rest.

## Try a table yourself

On a custom card, on a computer, press **Test it yourself** in the canvas's **Multiplayer** block: the card opens twice side by side; player 1 on the left opens a room and player 2 on the right joins it by itself. Both are you (the right one is your second seat), so you can play both sides alone, without a friend or a second account. Then press **Open a table** and play a real game with a friend; in a rules game, add an AI seat or two and play it to the end. A Standard room is tried with a friend or a second account. The assistant's playtest plays the story alone; it can't sit at a table.

Before the card is published, its tables are open to you, your editors and the testers on the card's tester list, so you can try a full game together. Its leaderboards are test boards for the same people, kept apart from the ones players will see.

## For your card's interface

A rules game's table is your card's own code. It joins a table with `api.room.join("rules:CODE")`, plays moves with `api.room.act(move)`, gets each player's view from `api.room.onFrame`, and opens the invite sheet with `api.room.invite({ roomId })`. When a friend comes in through the invite link and presses **Start Playing**, `api.room.pendingTable()` returns that table's code (once), so the card can seat them straight away. A card that draws its own lobby lists the card's public tables with `api.room.listTables()` (seats, phase, whether you can sit down) and lists or unlists the table it hosts with `api.room.setPublic(true)`. The rules file can also set its own timers (they run on the server whoever is online), keep a phase's countdown steady while people talk, and hear when someone joins, leaves or takes over a seat. It can ask the AI for a text too, a narrator or a game master's lines: the server makes the call while anyone is at the table, the host pays and it counts toward the table's spending limit. A player whose turn it is and who has been away a minute gets a "your turn" notification, and the rules can mention a seat the same way; players turn these off under "Games" in notification settings. The assistant knows the details: ask it, or load its multiplayer skill if you work with your own AI through [Connect your AI](/creator/connect-your-ai).

In Standard mode the card's own interface keeps working: everyone sees it, its input sends that player's action for the round, and presses on its buttons change the shared game for everyone. The platform shows a thin strip above the interface with who has acted, the countdown and 'AI's turn', so the card needs none of its own. To show the party inside your interface, add `<RoomParty />`: each player's role picture and role name, with a ring on whoever acted this round; outside a room it shows nothing. To draw it yourself, read `api.storyRoom`: each entry in `people` has a name, a role name and the role's picture, and `actedIds` lists who acted this round. Each role can also have a picture: click the box beside the role and pick one of the card's images; a role linked to a character uses its portrait.
