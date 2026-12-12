---
title: "Getting started on the canvas"
description: "Build your first playable card on the Yumina canvas: an opening, a character and world entry, a variable, a behavior, a playtest and a cover. Plus the top bar, working with others, and Studio on a phone."
---

# Getting Started on the Canvas

The canvas lays your whole card out on one big board. Openings, lore, variables and behaviors are all right in front of you: click something, change it. This page starts from a blank card and makes a small playable one, a little tavern run by Yumina, a talking mushroom.

The canvas is still in **Beta**. If you run into problems, tell us on Discord

## 1. Make a new card

Click **Create** on the left and choose a template or **Blank Project**. The card opens straight on the canvas.

If you'd rather fill in a one-page form, the ⋮ menu at the top right has **Simple mode**: fill it in from top to bottom and you can play. It's handy when you just want a quick character card.

Cards you already have open on the canvas too. In the top bar, after the card's name, is a small switch with two sides, **Canvas** and **List**. Click **List** to go to the full editor, and every card you open goes there until you switch back. It's the same card either way, and nothing gets lost.

![The Canvas switch in the top left](./images/canvas/canvas-switch.webp)

## 2. Take a look at the board

A freshly made card looks like this:

![A blank card](./images/canvas/w-blank.webp)

The big frame in the middle is **This card**. Right now it holds just two things: the opening (**Greeting**) and **Character and world**. The **Add** row near the bottom is where variables, behaviors, music and scene images come from. You'll use it in a minute. Skip **Context** above it and **AI** at the very bottom for now. We'll get to them later.

The strip above the frame is the **Player interface**. Once you've written an opening, it shows what the player will see. For a different look, press **Switch interface** on it: a column of interfaces opens on the right, a click puts one on here at once, **Use this** keeps it and **Undo** puts back what you had. On the right is **Cover & blurb**, the first thing players see on Discover. We'll do that last.

Drag empty space to move around, Ctrl + scroll (⌘ on a Mac) to zoom, and **Fit everything** in the bottom left if you get lost. The toolbar at the bottom middle of the board holds **Move the board** and **Select** (drag a box to pick several things), a sticky note, a picture, an area, **＋** (**Add**), **Resource market** and **Generate**.

## 3. Write the opening

The opening is the first thing a player reads when they open your card. Click the big box under the opening and start typing:

![A finished opening](./images/canvas/w-opening.webp)

The AI follows the length and style of your opening, so end it with a little hook that tells the player what to say next. For tips on writing a better one, see [Openings and lore](/creator/entries#openings).

## 4. Write the character and world

This part is for the AI: who it plays, what the world looks like, what the rules are. Click the row under **Character and world** and it opens up. Fill in a name and the content:

![A finished character entry](./images/canvas/w-setting.webp)

One entry per character, one per place. Kept separate, they're harder for the AI to mix up. To add another, click the **＋** in the top right of this block.

Lore can also do things like "only go to the AI when a certain word comes up". When your card gets bigger, read [Openings and lore](/creator/entries#lore).

## 5. A few ways to change things

**Click once** selects a row, **click again** opens it in place, and **double-click** opens the full-page editor, which is nicer for long text. **Ctrl + click** selects several rows at once.

One trick worth knowing: drag a row out onto empty canvas and it is "taken out". It fades, gets a **Not in play** tag, and is not sent to the AI until you drag it back. Use it to switch something off for a while without deleting it.

## 6. Add a variable

Variables are things the story needs to remember, like affection or coins. In the **Add** row near the bottom of the card, click **＋ Variable**:

![The Add row](./images/canvas/w-tray.webp)

A **Variables** block appears in the card, holding a **New variable** with its settings already open:

![The new variable](./images/canvas/w-var-new.webp)

Give it a name, say where it starts and its lowest and highest values, then use **Behavior Rules** to say in a sentence or two when it goes up and when it goes down:

![Affection, filled in](./images/canvas/w-var-done.webp)

Use the variable’s **Show on the player screen** switch to add its display. Switch it off to remove the display; the variable and its value stay in the card. Canvas previews keep setup changes temporary. If a custom setup needs AI, it can use its own fallback in the preview; use Playtest for real AI responses.

No need to write formats like `[Affection: +5]`. The engine teaches the AI that by itself. For how to write Behavior Rules and what Precise tracking is, see [Variables](/creator/variables).

## 7. Add a behavior

A behavior is "If this, then that." The engine runs it by itself, so it's reliable. Back in the **Add** row, click **＋ Behavior**:

![The new behavior](./images/canvas/w-beh-new.webp)

Every behavior has three parts: **When it fires**, **ONLY IF** (optional) and **Effects**. Let's make one: when affection rises above 80, show the player a note.

Switch **When it fires** to **Variable crosses threshold**, then pick Affection, Rises above, 80. Next click **Add an effect**. Effects come in a few groups. Pick **Show notification**:

![Picking an effect](./images/canvas/w-effect-menu.webp)

Type in your message and you're done. The dashed line that appeared between Affection and this behavior means the behavior is watching that variable.

![The finished behavior](./images/canvas/w-beh-done.webp)

Behaviors can also change values, open lore, play music, hand the player a picture card, and be called from buttons. All of that is in [Behaviors](/creator/automation).

## 8. Give it a try

At this point your card is playable. Click **Play** on the right of the top bar:

![Playtest](./images/canvas/w-playtest.webp)

A playtest really starts a game with the model you picked, so it **uses up credits**. **This turn** on the right shows what happened behind every turn: what the AI got, why a number changed, why a behavior didn't run. How to read it is in [Playtest](/creator/playtest).

When you've played enough, click **Stop** to go back to the canvas and keep editing.

## 9. Name it and add a cover

Click **Add a cover** in **Cover & blurb** on the right:

![No cover yet](./images/canvas/w-cover-before.webp)

**Card settings** opens on the right. At the top is **Card title**, and below it **Cover Image**:

![Card settings](./images/canvas/w-card-settings.webp)

Upload portrait artwork for 2:3 cards and wide artwork for gallery views, or reuse the portrait. In Gallery display, adjust Desktop banner (21:9) and Mobile and gallery cards (16:9) separately. Save crop keeps both selections. If text on your wide cover gets cut on narrow screens, add a **Phone image** in the Mobile and gallery cards view: phones then show that picture in the wide spots instead of a crop of the desktop one. It's optional.

![Adjusting the cover crop](./images/canvas/w-crop.webp)

![Now it has a cover](./images/canvas/w-cover-after.webp)

Card settings also has the blurb, language, gallery, and card-wide switches like Smart tracking and Sound. Come back to those when you need them.

## 10. The top bar

![The top bar](./images/canvas/topbar.webp)

On the left are the back arrow, the card's name, whether it's saved, undo and redo, the **Canvas** / **List** switch and the language menu, where you make [language versions](/creator/publishing#language-versions).

The three buttons in the middle are three ways of looking at your card. **Story** is this canvas. **Player interface** is the screen the player sees, covered in [Player interface](/creator/player-view). **Atelier** makes pictures, video, music and voices, covered in [Visuals & audio](/creator/visuals-audio#ai-image-generation).

On the right, the AI logos open **Connect your AI**, which lets your own Claude, ChatGPT or Cursor edit the card. **Collaborate** invites people to work on it with you (see [Working with others](#working-with-others)). Then come your mushie balance, **Play**, and **Not live**, which is where you publish. The speech bubble opens and closes the **Creation assistant**.

The ⋮ menu holds **Version History**, **Full-page lists**, **Guide**, the **Creator Guide**, bundle import and export, **Import File** and **Simple mode**. **Full-page lists** shows your openings, lore, variables, behaviors, scenarios, interface bindings, audio or scene images as one whole page. Much faster when you have lots to change. Every other page opens from its own block on the board: click **Cover & blurb** for Card settings and assets, and the **Player interface** block for its code.

**＋** (**Add**) in the toolbar at the bottom of the board holds four things that belong to no block: a **Scenario**, an **AI call**, a **Sticky note**, and **Generate**, which makes a scene image, a chat background, music, ambience or a sound effect straight onto the card. The generator opens with a prompt written from your card and shows the price before it runs. Everything else is added where it lives, with the ＋ on its own block.

The **Creation assistant** is the built-in AI. New conversations start in Plan: tell it what you want, settle the scope, then choose **Start building**. See [The Creation assistant and your own AI](/creator/studio-ai). **Guide** in the ⋮ menu is Yumina, the little mushroom, walking you through it lesson by lesson on your own card.

## 11. When your card gets bigger

**Sticky notes.** Right-click any row and pick **Sticky note**, or use **Add → Sticky note**, to leave yourself a reminder like "Make the price change with the time of day?". Select several things first and the note sticks to all of them. Notes are never sent to the AI that runs the game, but the Creation assistant reads them and knows where each one is stuck, so you can jot every idea down as a note and then say "go through the sticky notes and make the changes".

![A sticky note on a behavior](./images/canvas/sticky-note.webp)

**Relationship lines.** The lines show what is connected to what: which variable a behavior watches, which lore waits for a variable. Hover a row and its lines light up. Some you can drag out yourself. Drag a variable onto a piece of lore and you get "only send this lore when the variable meets a condition", then click the line to change the condition. With several rows selected, a floating bar offers **Make a resource pack**, **Move to…** (a scenario, or back onto the card so every scenario shares it), **Duplicate** and **Delete**.

## 12. Save and publish

Your changes save as a draft automatically, about once a minute. To save right away, click **Save** (Ctrl+S). Saving doesn't make your card public. Nobody else can see it yet.

When you're ready to go live, click **Not live** in the top right. It runs through a short checklist: a name, a cover, an opening, and at least one playtest. Once everything is ticked, you can click **Publish**:

![The publish menu](./images/canvas/publish-menu.webp)

Publishing goes through review. Once it passes, players can find your card on Discover. For content ratings, tags and updating after you publish, see [Publishing](/creator/publishing).

## All done

If you followed along, your card looks something like this:

![The finished small card](./images/canvas/w-done.webp)

Later on you can add scenarios, a few more AIs and a player interface, and a card might grow into something like this:

![A card after it's grown](./images/canvas/overview.webp)

## Working with others

Click **Collaborate** in the top bar to invite people to work on the card with you. Search by name or @username, or pick from your friends, and give each person a role:

- **Can edit**: changes the card, uses the assistant, playtests and restores versions
- **Can edit & publish**: the same, and can also submit updates for review
- **Can view**: opens the card in Studio and reads everything, but changes nothing

They get a notification and accept it under **Shared with me** in their library. You can also turn on an **Invite link** that lets anyone signed in who opens it join as an editor or a viewer; **Reset link** makes a new one and the old one stops working. A card can have up to 10 collaborators. Access covers the card's language versions too.

While others are in the card, their faces show in the top bar. Hover one to see what they're editing, and click it to follow them or jump to where they are. If two of you change the same thing, the last save wins. Whoever uses the assistant, makes pictures or playtests pays with their own mushies. Some things stay with you as the card's creator: deleting or unpublishing it, visibility and permissions, adding language versions, earnings, and who is on the card.

## On a phone

A phone screen can't fit the whole canvas, so phones get their own Studio. Drag empty space to pan, pinch to zoom, tap a block to open it, then go back to the board.

The top bar reads back, the card's name, **Play** and ⋯. The bar along the bottom is the Creation assistant's input box, because on a phone, typing "add some coins for me" to the assistant is often quicker than tapping around yourself. The **＋** at its right adds a sticky note, a picture, an area, a **Scenario**, an **AI call** or **Ideas**, opens the **Resource market**, and has **Generate** for a picture, music, a sound, a scene image, a chat background or ambience. Everything else is behind ⋯: the **Canvas** / **List** switch, publishing, undo, search, **View**, **Language versions**, **Collaborate**, **Versions**, **Panels** (the full-page lists), the guides, import and export, and **Simple mode**.

You can edit openings, lore, variables and behaviors on a phone, add scenarios and AI calls, and playtest too. To see the computer's canvas on a phone, open ⋯ → **View** → **Canvas · Beta**.
