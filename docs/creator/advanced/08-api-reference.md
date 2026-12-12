---
title: "API reference"
description: "The complete reference for a card's interface code API: every api.* call on useYumina() (rooms, works, voice, camera and more), the components, and the events your code can listen for."
---
# API Reference

> Everything a card's interface code can use: sandbox globals, components, every field and method on `useYumina()`, type definitions, and the replacements for blocked browser APIs.

Interface code lives in **Panels → Interface code**. For an introduction, read the [Custom UI Guide](./custom-ui-deep.md) first; this page is for looking up signatures.

---

## Sandbox globals

These names are **available everywhere in your interface code with no import statement**:

| Name | Kind | What it is |
|------|------|------------|
| `React` | module | Full React (`useState`, `useEffect`, `useRef`, `useMemo`, `useCallback`, `useLayoutEffect`, `Fragment`, ...) |
| `useYumina` | hook | Platform SDK — see [`useYumina()` SDK](#useyumina-sdk) |
| `useAssetFont` | hook | Load a custom font from the asset library — see [`useAssetFont()`](#useassetfont) |
| `Icons` | object | Every Lucide icon as a component: `<Icons.Heart />`, `<Icons.Sword />`. Full catalog: <https://lucide.dev/icons> |
| `Chat` | component | Full chat building block — see [`<Chat>`](#chat) |
| `MessageList` | component | Messages without input — see [`<MessageList>`](#messagelist) |
| `MessageInput` | component | Input bar only — see [`<MessageInput>`](#messageinput) |
| `ChatCanvas` | component | Older alias for `<Chat />` — see [`<ChatCanvas>`](#chatcanvas) |
| `ModelTrigger`, `ModelPickerModal` | component | The chat's model button and model picker — see [Model picker components](#model-picker-components) |
| `SessionMemoryModal` | component | The chat's session memory dialog — see [Model picker components](#model-picker-components) |
| `LoreSlot`, `LoreButton`, `LorePanel`, `LoreGroup`, `LoreSwitch` | component | Controls that send a lore entry to the AI only while they're on — see [Lore controls](#lore-controls) |
| `RigCharacter` | component | A live character made from one picture: it breathes, blinks, talks and reacts to touch. See [`<RigCharacter>`](#rigcharacter) |
| `RoomParty` | component | The people in a story room, one portrait each. See [`<RoomParty>`](#roomparty) |
| `loadThree` | function | `loadThree()` resolves `{ THREE, OrbitControls, PointerLockControls, GLTFLoader, parseGLB }` (three.js r180). Downloads the first time a card calls it. See [3D, panoramas and binary assets](./3d-and-assets.md#three-js-is-built-in) |
| `loadWorld` | function | `loadWorld(el, options)` draws a walkable, lit 3D place into `el` and resolves the world to build in (rooms, things, lamps, a sun, the view outside). Without `el` it resolves `{ THREE, createWorld }`. See [A world to walk into](./3d-and-assets.md#a-world-to-walk-into-loadworld) |
| `exports`, `module` | object | CJS-style export fallback; you typically ignore these |

**Do NOT import React or any of the names above** — they are injected by the sandbox. Import statements are stripped at compile time, so `import { useState } from "react"` leaves `useState` undefined. Use `React.useState`.

**Your own files CAN be imported** — multi-file interface code uses ES module syntax: `import StatBar from "./stat-bar"`. Extensions `.tsx`, `.ts`, `.jsx`, `.js` can be omitted.

---

## `useYumina()` SDK

Call it inside your component function:

```tsx
function MyWorld() {
  const api = useYumina()
  // api.variables, api.sendMessage(...), ...
}
```

Code outside a React component (a plain `<script>`, a class, a timer) can use `window.yumina`: the same API as a global object, plus `window.yumina.onChange(cb)` (called on every state update, returns an unsubscribe function) and `window.yumina.offChange(cb)`.

Full surface, grouped by purpose:

### State reads (synchronous)

Read the latest game state. The component re-renders whenever any of these change.

| Field | Type | Meaning |
|-------|------|---------|
| `variables` | `Record<string, unknown>` | Session-scope game variables, keyed by the variable's **ID**. Its **display name** also works as a read key (`api.variables.hunger` finds the variable named `hunger` even when its ID is a UUID). Example: `{ health: 80, gold: 150 }`. See [ID vs display name](#id-vs-display-name). In a multiplayer story, a variable marked **Each player has their own** holds the viewer's own value, and `setVariable` changes theirs ([Multiplayer](/creator/multiplayer)) |
| `globalVariables` | `Record<string, unknown>` | In play this holds the same values as `variables`. Same ID-or-name lookup |
| `worldName` | `string` | Name of the current card |
| `worldCover` | `string \| null` | The card's cover image as an absolute URL, `null` when unset. Tracks cover edits automatically — use it for character avatars / headers / splash art instead of re-uploading the cover as an asset |
| `background` | `{ id, url, blur, dim, opacity, position } \| null` | The picture the host paints behind the default chat, already resolved (`url` is final, `blur` in px, `dim` and `opacity` 0–1, `position` `"center" \| "top" \| "bottom"`). `null` when the card has none. A full-screen interface can paint the same backdrop or ignore it |
| `worldId` | `string` | UUID of the current card |
| `sessionId` | `string` | UUID of the current play session |
| `currentUser` | `{ id, name?, image? } \| null` | Raw account: id, display name, account avatar. `null` when logged out. Use for **account-level** UI like "view profile". For **role-play** rendering inside the world, use `user` instead |
| `user` | `{ name: string; avatar: string \| null }` | The role-played player — same persona-vs-account branching as the `{{user}}` macro. When the player has a persona active, `user.name` is the persona name and `user.avatar` is the persona avatar; otherwise it falls back to the account. Use this for in-world chat bubbles, character cards and profile panels |
| `mode` | `"session" \| "guest-preview"` | `"session"` is a real play session. `"guest-preview"` is a logged-out hub preview — actions that mutate state are no-ops and surface a sign-in prompt to the parent |
| `capabilities` | `{ canSendMessage, canPersistSession, canUseSessionApis, requiresAuth }` | What the current `mode` allows. Read these to disable buttons that would no-op (e.g. the Send button in guest preview), or to render an inline "Sign in to continue" CTA |
| `language` | `string` | Active i18n language code from the host (`"en"`, `"zh"`, ...). Use this to pick translations inside the card without depending on the host's i18next instance |
| `messages` | `Array<Record<string, unknown>>` | Message history (the loaded window; see `hasEarlierMessages`) — see [`SandboxMessage`](#sandboxmessage) |
| `hasEarlierMessages` | `boolean` | Older messages exist on the server but aren't loaded yet. Call `loadEarlierMessages()` to fetch them |
| `isLoadingEarlier` | `boolean` | `true` while an older page is being fetched |
| `isStreaming` | `boolean` | `true` while the AI is generating a reply |
| `streamingContent` | `string` | Live streaming text from the AI (updates frequently) |
| `streamingReasoning` | `string` | Live "thinking" / reasoning text from the AI (only for reasoning models) |
| `pendingChoices` | `string[]` | Choice button labels emitted by rules |
| `error` | `string \| null` | Current error message (API failure, generation error) or `null` |
| `errorCode` | `string \| null` | Machine code for `error` (e.g. `"CONTENT_FILTER"`); `null` when unknown |
| `sendFailureNonce` | `number` | Goes up by one every time a send fails for good, including failures that only show a toast and never set `error`. Watch it to put the player's text back into your own input box |
| `composerSendKey` | `"enter" \| "mod-enter"` | The player's "Press Enter to send" setting. `"enter"`: Enter sends, Shift+Enter is a new line. `"mod-enter"`: Ctrl/⌘+Enter sends, Enter is a new line. A hand-built input box should follow it |
| `readOnly` | `boolean` | `true` when viewing someone else's session (`<Chat />` then hides the input). A friend playing in a multiplayer room is a player, not a viewer: `false` for them, so keep your input on and let `api.sendMessage` send their action. Starts `true` until the host sends the first state |
| `checkpoints` | `Array<Checkpoint>` | Saved checkpoints — see [`Checkpoint`](#checkpoint) |
| `greetingContent` | `string \| null` | Opening text computed from the card's entries (used by `<Chat />` as empty-state content) |
| `canvasMode` | `"chat" \| "custom" \| "fullscreen"` | Current canvas mode |
| `speakerBubbles` | `boolean \| undefined` | The card has **A bubble per speaker** turned on in [Reply processing](/creator/reply-rules) |
| `selectedModel` | `string` | Currently selected AI model ID |
| `userPlan` | `string` | User's subscription plan (`"free"`, `"go"`, `"plus"`, `"pro"`, `"ultra"`, `"internal"`) |
| `preferredProvider` | `"official" \| "private"` | Official API vs. user's own key |
| `balance` | `number \| null` | The player's mushie balance, `null` when unknown |
| `entries` | `ReadonlyArray<SandboxEntry>` | The card's lore entries — enabled only, sorted by `position`. See [Lorebook lookups](#lorebook-lookups) and [`SandboxEntry`](#sandboxentry) |
| `worldbooks` | `ReadonlyArray<Worldbook>` | The card's scenarios (`id`, `name`, `description?`, `enabled?`, `activation`, ...). `SandboxEntry.worldbookId` points at these IDs |
| `loreUiBindings` | `ReadonlyArray<LoreUiBinding>` | Which lore entry each `<LoreSlot>` id sends. See [Lore controls](#lore-controls) |
| `firstMessageNumber` | `number` | Where `messages[0]` sits in the whole chat (1 = the opening). The number of `messages[i]` is `firstMessageNumber + i` |
| `reasoningEffort` | `string` | The player's thinking level: `"none"` (off), `"minimal"`, `"low"`, `"medium"` or `"high"`. Change it with `setGenerationPref` |
| `streaming` | `boolean` | Whether the player's replies stream in. Change it with `setGenerationPref` |
| `replyRules` | `ReadonlyArray<ReplyRule>` | The card's [Reply processing](/creator/reply-rules) rules |
| `playerRegexRules` | `ReadonlyArray<RegexRule>` | The player's own rules that change what a reply shows. The built-in chat applies them; a card that draws messages itself may too |
| `storyRoom` | `object \| null` | The story room on this chat when friends play it together, else `null`: `people` (by user id: `name`, `image`, `roleName`), `actedIds` (who acted this round), `isHost`, `meId`, `waiting`, `round` and more. See [Multiplayer](/creator/multiplayer#for-your-card-s-interface) |
| `storyRoomOffer` | `boolean` | This player can open a story room on this chat |
| `composeAssistAllowed` | `boolean` | `false` when the card turned **Write for me** off |

### ID vs display name

Every variable has two labels:

- **ID** — the key the game state is actually stored under. New variables get a
  random UUID like `a8c5a685-1317-40b2-8f11-baccd39f9042` until you change it.
  Use the card's actual ID; imported or older cards may retain mixed-case IDs.
- **Display name** — what you call it (`hunger`, `Love meter`, `zombieKills`).

`api.variables` is keyed by ID, and also resolves a display name:

```jsx
api.variables.hunger        // works whether "hunger" is the ID or the display name
api.variables["Love meter"] // display names with spaces work too
api.setVariable("hunger", 50)  // writes to that variable's ID
```

The ID wins when both exist. If one variable's ID is `hp` and another's display
name is also `hp`, `api.variables.hp` reads the one whose **ID** is `hp`.
If multiple variables share a display name, the last definition wins, matching
the engine's name lookup. Prefer unique names to avoid ambiguity.

`Object.keys(api.variables)` still returns the stored keys, without extra display-name
aliases. Enumerating the bag does not add duplicate rows for the aliases.

### Game actions

| Method | What it does |
|--------|--------------|
| `sendMessage(text, attachments?, { note }?)` | Send a message as the player, triggering an AI reply. `attachments` is an optional array of images from `pickChatImage()`. `note` is a Note to the AI: a direction for this reply only, not story text, never in the recap, kept when the reply is regenerated. Fire-and-forget |
| `composeAssist({ text?, model?, onDelta? })` | Write for me: the AI writes the player's next message. With `text` it expands that draft; without, it writes a fitting next move. Only the player's own character. Resolves with the text and **never sends it**; `onDelta(textSoFar)` streams it. Billed on the player's model (`composeModel`, or the `model` you pass). Rejects when the card turned it off (`composeAssistAllowed` is false) |
| `composeModel` / `openComposeModelPicker()` | The model Write for me runs on (the player's pick, else their story model), and a way to let them change it |
| `pickChatImage()` | Open the host's image picker for a chat attachment. Resolves `{ type: "image", mimeType, name, data }` (`data` is base64) or `null` when cancelled or unavailable. Pass the result to `sendMessage(text, [image])` |
| `setVariable(id, value, options?)` | Set a variable. `id` is the variable's ID, or its display name. Fire-and-forget: the value shows in `api.variables` right away and is saved in the background. `options` (`{ scope?, targetUserId? }`) is accepted for older cards; the host ignores it |
| `patchVariables(values)` | Save several variables in one write: `values` is `{ variableId: value, ... }`, keyed by **ID** (display names aren't looked up here). Returns `Promise<void>` that resolves once the server has confirmed the write and rejects on failure (read-only views, a changed session, a server error). Use it when the next step depends on the value having been saved |
| `executeAction(actionId)` | Set off the behaviors whose trigger is **The player presses a button** with this **Button** name (e.g. `"attack"`). Fire-and-forget, and it can't pass values; use `executeActionAndWait` for that |
| `await executeActionAndWait(actionId, params?)` | Same, but waits for the result and can pass values in. `params` is a plain object such as `{ price: 5, item: "Mushroom ale" }`; the behavior reads them as `{param.price}` in a condition value, an effect value or a notice ([Behaviors · Passing a value from a button](/creator/automation#passing-a-value-from-a-button)). Values must be text, numbers or true/false; up to 30 of them, names up to 60 characters, text up to 500 characters. Resolves `{ applied: true, variables, firedIds }` after host state, runtime records, notifications and audio effects are applied. Rejects failures, timeout, unavailable views (guest preview, read-only, replays), empty/non-string IDs and stale sessions. `variables` is the confirmed server snapshot; newer optimistic writes remain in `api.variables` |
| `callAi(ai, input?)` | Run one of the card's [AIs](/creator/ais) by name or ID — usually a **UI-based** AI with an **Answer format**. `input` is anything you want to hand it (a string or a small object). Resolves `{ text, fields, fallback }`: `text` is its words, `fields` the values it filled in, `fallback` is `true` when it failed and a backup line was used. Resolves `null` when it couldn't run (not in play here, cooling down, busy, this view can't call AIs, or the player hasn't yet allowed the card's AIs to spend mushies: Yumina asks them, and the next call runs). Where its words and fields go is set in its **Answer format**; with **Into the story** its line is also added to the chat |
| `onAiOutput(channel?, cb)` | Listen for words sent to an **interface channel**: from an AI whose **Where its words go** is **An interface channel**, or from a [Reply processing](/creator/reply-rules) rule set to **An interface channel**. `cb({ channel, id, name, text, fields })`. Pass a channel name to hear only that channel, or just `cb` to hear all of them. For a Reply processing rule, `id` is `"reply"`, `name` is the rule and `fields` is `{}`. Returns an unsubscribe function |
| `setScene(scene, options?)` | Tell the AIs what the screen shows right now. `scene` is a short text or a small object (`{ room: "kitchen", onCamera: false }`); `null` clears it. Every AI call after this (replies, regenerations, behind-the-scenes AIs) gets it as its own block; it isn't saved. `options.events` is `[{ name, when? }]`: events the AI is allowed to set off by writing `[event: name]` |
| `onStoryEvent(cb)` | Listen for story events: an AI writing `[event: name]`, or a [Reply processing](/creator/reply-rules) rule set to **A story event**. `cb({ id, name })`. Only fires in a live session. Returns an unsubscribe function |
| `switchGreeting(index)` | Switch the first message to opening number `index` (0 = the first opening). Returns `Promise<void>` that resolves once the switch has been applied. The switch resets variables to that opening's starting values, so set your own variables **after** awaiting it |
| `clearPendingChoices()` | Dismiss pending choice buttons without picking one |
| `setComposerDraft(text)` | Drop `text` into the chat composer and focus it. **Does not send.** Use when you want the player to review or edit the message before hitting Send (e.g. an NPC interaction button that primes a conversation starter). Sandbox-local — no parent round-trip — so it only works alongside the bundled `<MessageInput>` / `<Chat>` components |

```tsx
// A shop button that runs the "buy" behavior with this item's price
async function buy() {
  try {
    await api.executeActionAndWait("buy", { item: "Mushroom ale", price: 5 })
  } catch (e) {
    api.showToast("Couldn't buy that right now", "error")
  }
}

// A fortune-teller button that calls a UI-based AI
async function askFortune() {
  const answer = await api.callAi("Fortune Mushroom", { question: "Will I find the key?" })
  if (answer) setFortune(answer.fields.Fortune)
}
```

### Chat control

Everything the default chat bar can do, exposed so your custom UI can do it too.

| Method | What it does |
|--------|--------------|
| `editMessage(messageId, content, options?)` | Edit an existing message. Returns `Promise<boolean>`; `true` on success. `options.swipeIndex` names the swipe the edit was opened on; the save is refused (`false`) if a different swipe is active by then. Rewriting the player's last line regenerates the reply after it; `options.regenerate: false` saves the text and keeps the reply. `options.playerNote` saves a Note to the AI on that line (`null` clears it) |
| `deleteMessage(messageId)` | Delete a message. Returns `Promise<boolean>` |
| `regenerateMessage(messageId)` | Ask the AI to regenerate the given reply (fire-and-forget) |
| `continueLastMessage({ note }?)` | Continue generating from the last AI message (fire-and-forget). With `note`, it is a turn that carries only a Note to the AI |
| `stopGeneration()` | Interrupt the current stream (fire-and-forget) |
| `restartChat()` | Clear all messages, reset state, start fresh |
| `swipeMessage(messageId, "left" \| "right")` | Switch between AI alternatives (swipes) for a message. Returns `Promise<Record<string, unknown>>` |
| `loadEarlierMessages()` | Fetch the previous page of history; the rows are added to the front of `messages`. Returns `Promise<boolean>` |
| `searchMessages(query, { before }?)` | Search the whole chat by keyword, loaded or not, newest first. Resolves `{ hits, hasMore }`; each hit has `id`, `role`, `createdAt`, `position` (its number in the chat), `snippet`, `clippedStart` and `clippedEnd`. For the next page pass `before`: the last hit's `position` |
| `getReasoning(messageId, swipeIndex?)` | The model's saved thinking for a reply, or `null` when none was kept. A swipe with `thought: true` has some |
| `setGenerationPref({ reasoningEffort?, streaming? })` | Change the player's thinking level or streaming. Saved to their AI settings; the new values come back in `reasoningEffort` and `streaming` |

### Sessions & branching

| Method | What it does |
|--------|--------------|
| `revertToMessage(messageId)` | Rewind the conversation to just before `messageId`. Returns `Promise<void>` |
| `branchFromMessage(messageId, { name }?)` | Fork a new session at the given message (clones messages up to and including it plus the state snapshot). `name` names the new chat; without it the chat is called `<chat name> · 分支 N`. Variables marked `persist: "player"` keep the player's current values in the new chat. Returns `Promise<string \| null>` — new session ID, or `null` on failure (while streaming, multiplayer rooms, missing messages all fail) |
| `getBranchContext()` | Fetch the current branch slice (self, parent, siblings, children). Returns `Promise<BranchContext>`. Re-fetched every call; no client cache. See [`BranchContext`](#branchcontext) |
| `createSession(worldId)` | Start a new session for a world. Returns `Promise<string>` with the new session ID |
| `deleteSession(sessionId)` | Delete a session. Returns `Promise<void>` |
| `listSessions(worldId)` | List all sessions for a world. Returns `Promise<Array<Record<string, unknown>>>` |
| `renameSession(sessionId, name)` | Rename one of this card's chats (for example one your Save screen made with `branchFromMessage`). Returns `Promise<boolean>`: `true` once renamed, `false` for a blank name or a chat that isn't this card's |

### Checkpoints

A checkpoint is a named snapshot inside the current session you can rewind to.

| Method | What it does |
|--------|--------------|
| `saveCheckpoint({ name }?)` | Save the current session state as a new checkpoint. `name` is what the save is called (up to 100 characters); without it it is "Checkpoint #N". Returns `Promise<{ id, name, messageCount, createdAt } \| null>`: the new checkpoint, or `null` if it couldn't be saved (the `checkpoints` field is pushed back afterwards too) |
| `loadCheckpoints()` | Ask the parent to refresh the `checkpoints` array. Returns `Promise<void>` |
| `restoreCheckpoint(checkpointId)` | Load a saved checkpoint into this chat. The chat's messages are **replaced** by the ones saved in the checkpoint (anything said after it is gone from this chat) and variables go back to their saved values, except variables marked `persist: "player"`, which keep the player's current values. Returns `Promise<void>` |
| `renameCheckpoint(checkpointId, name)` | Rename a checkpoint. Returns `Promise<boolean>`: `true` once renamed |
| `deleteCheckpoint(checkpointId)` | Delete a checkpoint. Returns `Promise<void>` |

**A Save/Load screen.** Use checkpoints when loading should rewind *this* chat; use `branchFromMessage` when every save should stay playable as its own chat. Either way, give the save a name the player will recognise:

```tsx
const slot = await api.saveCheckpoint({ name: `Slot 1 · ${api.variables.chapterTitle}` });
if (slot) await api.renameCheckpoint(slot.id, "Before the duel");
const chatId = await api.branchFromMessage(lastMessageId, { name: "Slot 2 · Chapter 3" });
if (chatId) await api.renameSession(chatId, "Slot 2 · after the duel");
```

Things the player keeps across every playthrough (cleared endings, unlocked CGs) belong in variables marked `persist: "player"`: loading an older save does not take them away, and neither do undo, swipes, regenerating or restarting.

### Audio

`trackId` is the track's **Track ID**: click the track in **Panels → Audio** and use **Copy ID**. Renaming a track doesn't change it.

| Method | What it does |
|--------|--------------|
| `playAudio(trackId, opts?)` | Play one of the card's audio tracks. `opts`: `{ volume?, fadeDuration?, chainTo?, maxDuration?, duckBgm?, loop? }` — durations are in **seconds**; `chainTo` picks the next trackId to play; `duckBgm` lowers BGM during playback; `loop` overrides the track's loop setting for this playback |
| `stopAudio(trackId?, fadeDuration?)` | Stop a track (omit `trackId` to stop everything). `fadeDuration` in seconds. **Destroys** the element — use `pauseAudio` if you want to resume from the same position |
| `pauseAudio(trackId)` | Pause a track in place, keeping its playback position |
| `resumeAudio(trackId)` | Resume a track paused with `pauseAudio` |
| `onAudioEnded(cb)` | Subscribe to "a non-looping track finished playing" — `cb(trackId)`. Returns an unsubscribe function. Use it to auto-advance a custom playlist |
| `setAudioVolume(type, volume)` | `type` is `"bgm"` or `"sfx"`, `volume` is 0–1 |
| `getAudioVolume(type)` | Synchronously returns the current volume (0–1) |

### Voice readout (TTS)

Speak text aloud through the platform voice pipeline (Fish Audio via OpenRouter). Billed per character to the player; replaying the same text+voice is a free cache hit. One voice plays at a time. Inline `[whisper]` / `[excited]`-style tags in the text control the delivery.

Voice readout is **opt-in**: players turn it on in Settings › Display / Language, or say yes when your card asks (below). Until they do, `ttsState.enabled` is `false`, `tts.speak` / `tts.preview` resolve `{ ok: false, reason: "disabled" }` without synthesizing or charging, and `tts.setPrefs` changes nothing. Hide your voice UI while `enabled` is false.

| Method / field | What it does |
|--------|--------------|
| `tts.speak(opts)` | `opts`: `{ messageId?, text?, key?, voice?, waitForEnd? }`. Pass `messageId` to read a chat message (honors the player's reading-mode setting), or `text` for arbitrary card lines (`key` gives it a stable playback identity). `voice` optionally overrides the player's voice with a fish.audio marketplace id (32-hex) so cards can voice their own characters. With `waitForEnd: true`, success means all audio clips actually ended; cancellation, blocked playback, media error and timeout return `ok: false`. Without it, success means playback was queued. Returns `Promise<{ok, reason?}>` — `reason` is `"disabled"` (the player hasn't turned readout on), `"unavailable"` (preview/replay), `"insufficient"` (not enough mushies), `"rate-limited"`, `"empty"`, `"timeout"`, or an error |
| `tts.prefetch({ text, voice? })` | Make a line's audio now without playing it. A later `speak` with the same text and voice starts at once and costs nothing more: call it for the next sentence while the current one plays. Billed once, like `speak`. Returns `Promise<{ok, reason?}>` |
| `tts.stop()` | Stop the current readout (also cancels a pending synthesis and the auto read-along queue) |
| `tts.lipSync(on)` | Ask for readouts to be measured for lip sync: each playback frame then carries the voice's level and its vowel (`vowel`: 0 a, 1 i, 2 o, -1 between words), 25 times a second. `<RigCharacter voice>` does this for you |
| `tts.setSpeakerVoice(speaker, voice)` | Read one speaker (`"narrator"` for narration) in the voice `voice`, in this chat only. `null` gives the speaker back to the card's choice |
| `tts.onPlaybackFrame(cb)` | Subscribe to measured output frames (about 15 per second) while a line plays. Match the frame's key to the line you started. Returns an unsubscribe function; unsubscribe on unmount |
| `tts.setPrefs(prefs)` | Update the player's readout preferences: `{ enabled?, autoPlay?, mode?, voice?, voicePool?, volume? }` (`mode` is `"full"` or `"dialogue"`; `volume` 0–100; `voicePool` is the list of voice ids AI casting may give characters, `[]` = all; `voice` sets a pool of one, "" = all). Persists to the account; new values flow back via `ttsState`. While readout is off, `enabled: true` sent from the player's click opens Yumina's own dialog asking them (readout costs mushies); only their yes turns it on, and `ttsState.enabled` then becomes true. A no isn't asked again for a minute, and without a click nothing happens. The other fields only work once readout is on. `enabled: false` switches it off |
| `tts.preview(voice)` | Play a short sample of a voice (`""` = the auto voice). Billed like any synth on first listen, cached for everyone after. Returns `Promise<{ok, reason?}>` |
| `ttsState` | Read-only: `{ available, enabled, voice, voicePool, mode, autoPlay, volume, playback }`. `available` is false outside real sessions (guest preview, replay) — hide ALL voice UI then; `enabled` is the player's opt-in (false until they turn readout on in Settings). `playback` is `{ key, status: "loading" \| "playing" \| "blocked", progress?, level? }` or `null` (`progress` 0–1 at ~2Hz), `playing` follows actual playback. `waitForEnd` conversations may include a real output `level` (0–1, about 15Hz); it is absent when unsupported. A custom UI can render per-line speaker states and progress rings. `customVoices` (`[{ id, label }]`) are the player's own voices (designed, cloned or saved from the voice gallery). `speakers` (`[{ name, voice, source }]`) lists who speaks in this chat and in whose voice, `"narrator"` first; `source` is `"player"`, `"card"` or `"auto"`. Both can be missing on older hosts |

### Voice input (hold-to-talk)

Let the player speak instead of type. The platform records (the card never touches the microphone) and hands back the words. Free to the player. The default chat composer already has a mic; use these to build your own talk button, e.g. a werewolf speaking podium.

| Method / field | What it does |
|--------|--------------|
| `voice.prepare(opts?)` | Checks browser microphone permission, then releases the microphone without recording or transcription. Set `{ requireLevels: true }` for automatic silence detection; returns `{ ok: false, reason: "levels-unavailable" }` if the analyser cannot run. Call before paid speech so a blocked microphone does not strand the conversation. Cancel with `voice.cancel()`. |
| `voice.record(opts?)` | Start recording — call it when your talk button goes down. Automatic silence detection should also set `opts.requireLevels: true`; ordinary hold-to-talk can omit it. `opts.onLevel(level)` gets the live input loudness (0–1, ~15×/s) for a waveform. `opts.hint` lists the names and made-up words players will say, comma separated (`"牧濑红莉栖, 冈部伦太郎, Amadeus"`), so the transcript spells them right. Resolves after `voice.stop()` with `{ ok: true, text }`, or `{ ok: false, reason }` — `reason` is `"cancelled"`, `"too-short"` (a tap, not a hold), `"denied"` (microphone blocked), `"empty"`, `"rate-limited"`, `"unavailable"` (preview/replay), `"timeout"` or `"error"`. Pauses any voice readout so the AI isn't recorded |
| `voice.stop()` | Finish the clip and transcribe it (talk button released) |
| `voice.cancel()` | Throw the clip away |
| `voice.listen(opts)` | Open mic: the player just talks, no button. `opts.onEvent(e)` gets `ready`, `level` (`e.v` 0–1), `speech`, `pause`, `partial` (`e.id`, `e.text` = the words so far, updating while they speak) and `final` (`e.id`, `e.text`). With `variant: "live"` the words stream while the player talks and there is no `final`: send `e.text` once it stops changing for about half a second. The default variant sends `final` ~0.4 s after the player stops. `opts.lang` (e.g. `"zh"`), `opts.hint` (names to spell right). `opts.silenceMs`: how long a silence ends a sentence, 200 to 1200 ms (default 450). `opts.variant`: `"mini"` (default), `"4o"` (a larger model, same timing) or `"live"`; `live` ignores `hint` and `silenceMs`. A session lasts up to 15 minutes. Resolves `{ ok, reason? }` when listening ends; on `ok: false` (`unavailable` on an older host, `denied`, `rate-limited`) fall back to `voice.record()`. Free to the player. |
| `voice.listenPause(paused)` | Mute the open mic while your own characters talk, so their voices aren't transcribed |
| `voice.listenStop()` | Close the open mic (leaving the chat closes it too) |
| `voice.setPrefs(prefs)` | Update the player's voice-input preferences: `{ enabled?, mode?, key? }`. `mode` is `""` (follow the card), `"confirm"` or `"auto"`; `key` is the `KeyboardEvent.code` to hold |
| `voiceInputState` | Read-only: `{ available, enabled, mode, cardMode, playerMode, key }`. `mode` is what the player wants on release — `"auto"` (send it as spoken) or `"confirm"` (let them review it). It is your card's `settings.voiceInputMode` unless the player overrode it. `key` is the `KeyboardEvent.code` they hold to talk |

Set the default for your card in **Card settings → Sound → Player voice input**: **Review first** is `"confirm"`, **Send right away** is `"auto"`. In the world JSON it's `settings.voiceInputMode: "auto" | "confirm"`.

### Recipe: a voice companion card

What a card that talks to the player needs (the Amadeus card is built this way):

1. **Sound check before the call.** If `ttsState.available && !ttsState.enabled`, show a "Turn on her voice" button that calls `api.tts.setPrefs({ enabled: true })` in its click handler. Yumina asks the player; when they say yes, `ttsState.enabled` turns true and the button can go. If it stays off, say where the switch is: Settings › Display / Language › Voice readout.
2. **Test buttons.** "Hear her": `tts.speak({ text, voice, key, waitForEnd: true })` and show the result. "Test the mic": `voice.record({ requireLevels: true, onLevel })` for a few seconds with a level bar, then `voice.cancel()`; nothing is transcribed or billed.
3. **Follow the mic switch.** Offer the mic only when `voiceInputState.available && voiceInputState.enabled`; `voice.setPrefs({ enabled })` turns it on or off.
4. **Model choice.** A button that calls `api.openModelPicker()` lets players pick a faster model; `api.selectedModel` says which one they use.
5. **A small window.** On desktop Chrome and Edge (`hostWindowState.canFloat`), `api.hostWindow.float({ width, height })` from a click moves the card into a small window above every app; the card loads again there with `hostWindowState.floating` true, and `api.hostWindow.dock()` brings it back. Elsewhere (phones, Safari), paint your character into a canvas, put `canvas.captureStream()` into a muted `<video playsinline>`, and call `video.requestPictureInPicture()` in the click. Set the video up before the click: a video that hasn't shown a frame yet is refused. iPhones and iPads (every browser there is Safari underneath) won't put a canvas stream into picture-in-picture: give them a recorded video file instead (an idle loop, plus a talking part you seek to while the character speaks) and switch it on with `video.webkitSetPresentationMode("picture-in-picture")` in the click. Once the phone puts the page to sleep, only the file keeps playing.
6. **Say which browsers work** (in the card and its description). Voice and mic: Chrome, Edge, Safari and Firefox on computers and phones; pages opened inside chat or social apps often get no microphone. Floating window: desktop Chrome or Edge. Picture-in-picture: Chrome on Android, Safari on iPhone.

### Floating window

A companion card can keep the player company after they leave the tab, in a small window above every other app.

| Method / field | What it does |
|--------|--------------|
| `hostWindow.float({ width?, height? }?)` | Move the card into a floating window. Call it from a click: the browser opens it only in answer to the player. Returns `Promise<{ ok, reason? }>`. The card loads again in the new window (and again when it comes back), so keep what must survive in storage or variables |
| `hostWindow.dock()` | Close the floating window; the card returns to the page |
| `hostWindowState` | Read-only: `{ canFloat, floating }`. `canFloat` is true where the browser can do it (desktop Chrome and Edge). `floating` is true while the card is drawn in the floating window: read it on mount to pick the layout |

### Camera

`api.camera` lets the player's face drive a live character, VTuber style. Yumina opens the camera and reads the face in its own page after asking the player in its own dialog. The card never gets a picture, only numbers.

| Method | What it does |
|--------|--------------|
| `camera.start()` | Call it from the player's click (a "use my camera" button). Returns `Promise<{ ok, reason? }>`; `reason` is `"unavailable"` (also on older hosts), `"no-click"`, `"declined"`, `"denied"`, `"nocamera"`, `"unsupported"` or `"load"`. The player can stop the camera from Yumina at any time |
| `camera.stop()` | Stop the camera |
| `camera.onFrame(cb)` | `cb(frame, state)` about 30 times a second. `frame` holds the face as numbers (head angles, each eye, the gaze, the brows, the smile, the mouth), or `null` when the face is lost or the camera stops. `state` is `"tracking"`, `"lost"` or `"off"`. Returns an unsubscribe function |

`<RigCharacter camera />` reads these frames for you.

### Continuous live voice (OpenAI Realtime)

`api.realtimeVoice` provides a continuous microphone conversation in an editable saved session. Call `getConfig()` to learn actual availability and funding; object existence does not prove access. The host asks for affirmative microphone consent before capture. Funding may be a saved OpenAI key, enabled testing sponsorship or an explicitly enabled ordinary Yumina balance policy. Balance consent identifies the server's temporary reservation and measured usage charge. Microphone audio and world context go to OpenAI; transcripts may be saved in the story. No webcam is requested.

| Method | Contract |
|--------|----------|
| `realtimeVoice.getConfig()` | Zero arguments, no spend/capture. Balance reports `transport: "server-ws-v1"`, `funding: "balance"`, server `reservationCredits`, and `finishAcknowledged: true`; legacy reports false. Disabled views return unavailable. |
| `realtimeVoice.finish()` | Zero arguments. Balance silences locally and drains exact-attempt durable finals before `finished`; pending, incomplete, unavailable and atomic not-started remain distinct. Pending has no terminal cursor. Legacy returns unsupported without changing stop behavior. |
| `realtimeVoice.prepare({ avatar? }?)` | Call it from the player's click, before any slow work (building context, saving). Resolves `{ intent }`; pass that `intent` to `start`. Rejects when voice is unavailable in this view |
| `realtimeVoice.start({ instructions, intent?, context?, voice?, avatar?, tools?, interruptionMode? })` | Resolves `{ status: "connected" }`; instructions contain 1–12,000 characters. `context` takes the same shapes as `updateContext`. `voice` is `"marin"` (default) or `"cedar"`. Uses `gpt-realtime-2.1`, medium semantic VAD and host-managed responses. `interruptionMode` is `"automatic"` (default) or `"manual"`; invalid modes reject before capture. `tools` is `[]` (no inspection tool) or `["request_inspection_focus"]`; omitted keeps the default. Optional `avatar: true` requires the host's configured testing LiveAvatar service and waits for its media connection; it rejects visibly when unavailable. Surface rejected promises to the player. |
| `realtimeVoice.interrupt()` | Balance immediately flushes current output and sends the actual rendered offset while continuous capture continues. Legacy retains its input-clear/turn-taking behavior. Keeps the call connected. |
| `realtimeVoice.stop()` | Immediately closes host capture/playback and requests server hangup for funded calls. Local silence is distinct from acknowledged finish. |
| `realtimeVoice.setMuted({ input, output })` | Independently mutes capture and playback. Assistant speech does not mute the microphone. |
| `realtimeVoice.updateContext(context)` | Updates witnessed scene context: a string or `{ state: Record<string, string>, events: Array<{ id: string, text: string }> }`. Flattened text must fit 4,000 characters. |
| `realtimeVoice.updateInstructions(text)` | Legacy replaces initial direction (1–12,000 characters) at a quiet boundary. Balance instructions are fixed; this operation emits a nonfatal unsupported hint. Balance `updateContext` coalesces witnessed updates and emits revision-correlated pending/configuring/applied acknowledgments. |
| `realtimeVoice.reactToScene(notice)` | Sends an already committed public scene event as observation, without executing its action. See bounded notices below. Never include private notebook/page text. |
| `realtimeVoice.cancelSceneReaction(id?)` | Removes a queued or playing notice by ID. Omit the ID to cancel outstanding follow-ups only, preserving physical event announcements. Does not stop the call or clear microphone input. |
| `realtimeVoice.resolveTool(callId, { accepted, focus?, reason? })` | World validates the bounded inspection request before accepting it; the provider does not execute code or apply state effects. |
| `realtimeVoice.setSpatial({ x, z, yaw, sourceX, sourceZ })` | Updates spatial playback pose. |
| `realtimeVoice.onEvent(callback)` | Subscribe; returns an unsubscribe function. |

Avatar mode routes the AI's audio through the server-selected LiveAvatar and plays only the synchronized returned audio. It does not request a webcam or send microphone audio directly to LiveAvatar. The host adds `video-status` events (`connecting`, `live`, `stopped`) and `video-frame` events containing an `ImageBitmap`. Copy each bitmap **synchronously** into your own canvas inside the event listener; the sandbox closes it immediately afterward and acknowledges delivery. Do not retain the bitmap, put frames in React state, or persist them. Restore a still image on `video-status: stopped`. The host owns session tokens, interruption, spatial playback, frame backpressure and cleanup; cards cannot choose arbitrary avatar credentials or endpoints. Avatar playback activity follows the returned stream, so a finished AI generation does not prematurely end an on-screen spoken turn.

Use manual interruption when a character should finish each line unless the player presses an explicit control:

```tsx
// In the click handler that starts the call:
const { intent } = await api.realtimeVoice.prepare();
await api.realtimeVoice.start({ intent, instructions: "Your character direction.", interruptionMode: "manual" });
// In the player's Interrupt button/key handler:
api.realtimeVoice.interrupt();
```

Manual mode keeps the microphone open between lines. Input beginning or continuing through pending generation, pending avatar audio, audible output or its echo tail is excluded from user transcript events and native conversation history, even if its final ASR arrives later or differs from the character's words. Expected protected input does not emit the overlapping-words hint. Native deletion acknowledgements still fence subsequent replies. An explicit interrupt admits a fresh capture only after the input-buffer clear acknowledgement; speak again after that boundary. Input that finished before a new output turn retains its existing settlement behavior. Mute, pause and disconnect keep their normal authority over capture/playback. This option changes admission policy, not microphone hardware, VAD, voice or the acoustic model.

Events include `status` (`connecting`, `connected`, `stopped`, `error`), `transcript` (`role`, stable `id`, cumulative `text`, `final`), and bounded inspection `tool` requests. `input` uses transcript IDs with `speaking`, `transcribing`, or `discarded`; clear pending statement state on `discarded` so failed transcription cannot leave a submission waiting forever. `activity` is `listening`, `thinking`, or `speaking`; speaking follows actual output buffer playback, not generation completion. `input-level` is measured microphone loudness (0–1), while `level` is measured output loudness (0–1). Use the appropriate meter for each participant. `input-hint` carries a short message for the player, and `capture-settings` reports which echo cancellation the browser applied.

Calls stop when the player leaves, hides the tab, loses permission, stops explicitly, or reaches five minutes. Sponsored testing additionally enforces server hangup, one concurrent call per account, and rolling 24-hour start budgets of 12 per player and 60 globally. This API remains separate from `api.voice` hold-to-talk and `api.tts` readout.

Audio output is unlocked in the consent click and checked before microphone capture. Resume failure, continued suspension or a two-second unlock timeout rejects start and closes resources. This confirms browser output readiness; hardware volume remains controlled by the player.

Scene notices have `id` (1–160 letters, digits, underscores, colons or hyphens) and `kind`, with exactly these additional fields:

| Kind | Additional fields |
|------|-------------------|
| `return`, `seen`, `overdue`, `writing`, `caught`, `knock`, `power-restored`, `clearance` | None |
| `bulletin` | `text`: nonempty broadcast text, at most 600 characters |
| `power-cut` | `seconds`: finite number from 3 through 12; observer temporarily cannot see |
| `begin-inspection` | `focus`: `desk`, `door` or `bed`; `line`: nonempty public announcement, at most 240 characters |
| `search` | `focus`: `desk`, `door` or `bed` |
| `follow-up` | `evidenceId`: a prior public resident statement ID; `line`: one nonempty question, at most 240 characters |

Extra fields are rejected. Notices are deduplicated per connection and bounded to eight accepted events per ten seconds and 128 IDs. Output mute suppresses new notices; active speech and pending responses retain their normal ordering. Broadcast text is performed as a public bulletin; other events receive a brief acknowledgement of that specific committed event. Native `start` still allows at most 12,000 instruction characters and `updateContext` at most 4,000 characters.

`start({ instructions, context })` accepts the same context shape. Use a structured snapshot for a changing physical scene: stable `state` keys describe current public facts; immutable event IDs identify recorded observations. A changed fact supersedes its old value. Omitting an event means it was left out of the history budget, not that it never happened. Do not reuse an ID for corrected or new testimony. Include only information this actor is allowed to know; this API does not filter private pages or unseen actions for you.

The host sends the full snapshot at connection/reconnection. On the host-enabled GPT-Live path, subsequent snapshots send only changed facts and previously undelivered event IDs at a quiet playback boundary. Pending events survive state coalescing, and changing an excerpt does not replay an old event. Legacy strings and the Realtime path retain full context replacement. Bounds: 16 state fields, 64 events per snapshot, 4,000 flattened characters, and 12,000 characters for combined startup instructions plus the context separator and text. Keys and IDs are transport metadata, not spoken content. A producer exceeding the pending-event or connection-history capacity ends the call visibly rather than silently losing events.

The SDK forwards only the notice ID and kind. Existing cards without an `unperson-room` variable may continue sending the fixed, text-free `return`, `seen`, `overdue`, `writing`, and `caught` notices. These are card-reported observations; the host does not establish their fictional truth. For the Unperson room schema, the host hydrates every supported event from confirmed saved state; supplying text to the SDK is not permission to invent evidence. A follow-up must cite earlier received resident speech in the same attempt. It expires after 45 seconds of room time, a phase/attempt change, or newer received speech. New microphone speech also invalidates outstanding follow-ups immediately. Other room schemas need a host adapter for rich notice references such as bulletins, inspections and evidence-linked follow-ups.

### Scene video (`api.realtimeVideo`)

Scene video films the story as it is played: the opening scene by scene, then each finished reply as the next shot. Yumina plays the video over a rectangle your interface reserves. It is an experimental feature billed to the player in mushies; Yumina asks the player before the first use.

| Method | What it does |
|--------|--------------|
| `realtimeVideo.setSlot(rect)` | Where Yumina draws the video: `{ x, y, width, height, radius? }` in your page's CSS pixels (for example from `getBoundingClientRect()`). `null` hides it. Send it again when the layout changes |
| `realtimeVideo.start(options?)` | Start filming. `engine`: `"fal"` (a live stream that follows the story) or `"shorts"` (a short film for each reply, ready a few minutes after it is written). `style`: `"source"` (the card's own look), `"live"`, `"anime"` or `"painted"`. Also `limitSeconds`, `idleSeconds`, `openingBeats`, `hold` (get the opening ready, then wait for `release()`), `resume`, `playerChoice`. Resolves `{ ok: true }` or `{ error }` |
| `realtimeVideo.release()` | Play the rest of an opening started with `hold` |
| `realtimeVideo.skip()` / `rewind()` / `retake()` | Send the next shot now / film the previous shot again / shoot the latest shot again |
| `realtimeVideo.setStyle(style)` | Change the look for the next shots |
| `realtimeVideo.direct(prompt)` | Send a camera direction now, in English |
| `realtimeVideo.setMuted(muted)` | Sound on or off |
| `realtimeVideo.openWindow()` | Open Yumina's own film window, for a card without a stage of its own |
| `realtimeVideo.stop()` | Stop filming |
| `realtimeVideo.onEvent(cb)` | `cb({ type: "state", state })` whenever the film changes. `state.status` is `"idle"`, `"starting"`, `"live"`, `"ended"` or `"error"`; it also carries `offered`, `optedIn`, `engines` (the engines this player may use), `credits` (mushies spent so far), `muted`, `short` (the newest reply's film while it is made) and `error`. Returns an unsubscribe function |

### UI / navigation

| Method | What it does |
|--------|--------------|
| `toggleImmersive()` | Toggle immersive (full-screen) mode |
| `exitFullscreen()` | Leave fullscreen; never enters it. The **Exit full screen** item of your game menu |
| `isFullscreen()` | `Promise<boolean>`: whether the play page is in fullscreen now. Ask when your menu opens, to label its fullscreen item (**Exit full screen** or **Full screen**) |
| `backToYumina()` | Leave the card for Yumina, as the play page's back button does (fullscreen ends first). The **Back to Yumina** item of your game menu. Does nothing in the editor preview |
| `openPersonaManager()` | Open the player's persona manager — switch / create / edit personas without leaving the world (the same panel the composer "+" menu opens). In play, a switch changes this session's saved persona and takes effect on the next message |
| `getPersonaProfile()` | Read the session's selected persona when the player chooses to import it. Returns `Promise<{ name, appearance, personality, backstory, entries? } \| null>` (`entries` is `[{ title, content }]`); `null` when no persona is selected; failures reject. Private notes are never included. Save a copy in your own data if the identity must stay fixed for the run |
| `pickPersonaProfile()` | Open a picker so the player can copy any of their saved personas into this world. Returns the same role-play fields as `getPersonaProfile()`, or `null` on cancel. The player keeps their current active identity. Save the returned copy in the run if later turns need it. |
| `await confirmPersonaImport()` | Call when the player accepts an imported character. This turns off automatic persona inclusion in this session’s AI replies and waits for the server to confirm. Then apply the copied character. If saving fails, keep the draft and let the player retry. Picking a preview or canceling leaves the setting alone. |
| `openModelPicker(options?)` | Open the chat's model picker. Pass `{ purpose: "side-completion" }` when the choice is for your own `ai.complete` calls; chat-only trial models are left out then |
| `playSettings` | The settings this chat offers, as `[{ id, label }]` in the player's language. Filled in by the built-in chat; a card that draws its own screen gets an empty list |
| `openPlaySettings()` | Open Yumina's play settings above the card |
| `openPlaySetting(id)` | Open one of those settings by its `id` |
| `openCardSettings()` | Open this card's own settings |
| `openSessionManager()` | Open the session / branch manager (switch, rename, delete branches) |
| `sharePlaythrough()` | Open the share dialog to publish this session as a shared playthrough |
| `openSupport()` | Open the "support the creator" dialog (tip in dollars or gift mushies), attributed to the world being played. For fullscreen custom-UI cards, whose own canvas covers the play header's heart button. Returns `Promise<{opened, reason}>` — `reason` is `"self"` (you are the creator), `"signed-out"`, or `"unavailable"` (editor preview). Await it and show the reason: the creator testing their own card is the first person to press this button, and a silent no-op looks broken |
| `openCreditTopUp()` | Open the mushie top-up popup |
| `fetchAsset(ref)` | Read one of your assets as raw bytes. Takes an asset id (`"@asset:<uuid>"` or the bare uuid), **never a URL**. Returns `Promise<{ok, bytes?, contentType?, error?}>`; `error` is `"bad-ref"`, `"http-404"`, `"too-large"` (32MB cap), `"unavailable"`, or a network message. The sandbox cannot fetch anything itself, and the browser only gives images and media a privileged loading path — there is no `<model>` tag — so this is the only way a `.glb`, a large JSON table or a sprite atlas gets in. Check `ok` before touching `bytes`. Works in the editor preview too |
| `copyToClipboard(text)` | Copy to clipboard (replaces `navigator.clipboard.writeText`) |
| `navigate(path)` | Ask the parent to route to a path like `"/app/hub"` (replaces `window.location = ...`) |
| `showToast(message, type?)` | Show a toast in the parent UI. `type`: `"success"`, `"error"`, `"info"` (default) |

**Fullscreen navigation.** Place Settings on the gameplay screen and open the shared panel in one press. It includes fullscreen and creator support. A card with a requested pause menu can handle Escape while that menu is active. Otherwise leave Escape to the platform.

For a world that uses the imported character sheet as its own source of story context, define a boolean variable with the ID `yuminaPersonaPromptEnabled`. Set it to `false` to skip the automatic persona system message on send, regenerate, and continue in this session. The default is `true` when the variable is absent. Turning it back on resumes automatic inclusion for the currently selected persona. Any persona details the world includes through its own lore entries or chat history can still reach the AI.

### Saving a file to the player's device (`api.saveFile`)

A card can't download files itself (its frame has no `allow-downloads`). `api.saveFile(name, data)` asks Yumina to save one.

- `data` is a `Blob`, a string of text, or a `data:` / `blob:` URL your card made, such as `canvas.toDataURL("image/png")`.
- Call it from the player's tap, in a button's `onClick`. One file per tap; a second file from the same tap is refused. If the browser doesn't pass the tap through to Yumina (or there was none), the player confirms the save once in Yumina's own dialog.
- Allowed: PNG, JPEG, WebP, GIF, JSON and plain text, up to 32MB. Yumina sets the extension from the content (a PNG named `world.html` is saved as `world.png`) and checks images by their bytes. HTML, SVG, scripts and programs are refused.
- On a phone the share sheet opens. On iPhone, pick **Save to Files** to keep a PNG exactly as your card made it. **Save Image** puts it in Photos, which re-encodes it and drops any data embedded in the file. On a computer the file downloads.
- Returns `Promise<{ saved }>`: `{ saved: true }`, or `{ saved: false }` when the player closes the share sheet or that dialog. It rejects with `"needs a tap"` (a second file from one tap), `"already asking the player"`, `"file type not allowed"`, `"too large"` or `"not available here"` (read-only views, and previews of cards you can't edit).

```tsx
<button onClick={async () => {
  const png = canvasRef.current.toDataURL("image/png");
  try {
    const { saved } = await api.saveFile("my-world.png", png);
    if (saved) api.showToast("Saved", "success");
  } catch (e) {
    api.showToast(e.message, "error");
  }
}}>Save as PNG</button>
```

### Browser-local storage (per-world)

Replacement for localStorage. Scoped by `worldId`; worlds cannot read each other's keys. This is device-local preference/cache storage: it does not sync across devices or enter checkpoints, branches, or shared snapshots. The browser's `sessionStorage` alias also uses this local API; it is distinct from `api.sessionStorage` below.

| Method | What it does |
|--------|--------------|
| `storage.get(key)` | Read. Returns `Promise<string \| null>` |
| `storage.set(key, value)` | Write (strings only). Returns `Promise<void>` |
| `storage.remove(key)` | Delete. Returns `Promise<void>` |

Need complex data? `JSON.stringify` / `JSON.parse` on the way in/out.

### Cloud JSON storage (per-session)

Use `api.sessionStorage` for small JSON records that belong to a play session and should follow it across devices. Values remain separate from AI game variables. All methods return a promise containing `{ value, version, exists }`. A never-written key returns `{ value: null, version: 0, exists: false }`; a removed key retains a version, so check `exists` rather than assuming `null` means absent.

| Method | What it does |
|--------|--------------|
| `sessionStorage.get(key)` | Read the current record, or the frozen record in a shared replay |
| `sessionStorage.set(key, value, { expectedVersion })` | Save a JSON value only if its current version matches; options are required |
| `sessionStorage.remove(key, { expectedVersion })` | Remove the value, retaining a versioned tombstone; options are required |

```tsx
const previous = await api.sessionStorage.get("journal");
const saved = await api.sessionStorage.set(
  "journal", { notes: ["Reached the village"] },
  { expectedVersion: previous.version }
);
// Keep saved.version for the next change, including remove().
```

On `SESSION_STORAGE_CONFLICT`, retain the player's draft, reload the record, and reconcile the changes before submitting again. Do not blindly retry stale values. Await a successful response before showing a saved state. Respect `api.readOnly`; shared replays cannot write. Reads and writes require a real session or an authorized shared replay, not editor or guest preview.

Keys use 1–128 ASCII letters, digits, `_`, `.`, `:`, or `-`, starting with a letter or digit. Limits: 32 KiB of serialized UTF-8 JSON per value, 256 KiB of current values per session, 128 keys including tombstones, and 1,000 mutations per hour across the owner's sessions. Keep records bounded; this is not a file store.

Yumina keeps old values only so that a branch from an earlier message starts with the card's data as it was at that message. You never manage this history. Each session keeps up to 16 MiB of it. When that fills, Yumina first clears old values that no message or checkpoint can lead back to, then the oldest ones. A long game never stops saving because of its history. A branch from a very old message can start without some keys, so check `exists` and fall back to defaults.

Checkpoint restores that change JSON share these capacity and rate limits. Going over the current-value or key limit returns HTTP 413; exceeding the hourly mutation limit returns 429. The whole restore rolls back, including media and story state, without a partial restore. When values are unchanged, restore does not add history and can proceed even at these JSON limits.

JSON and media references are captured together in checkpoints, same-account branches, and shared snapshots. Restoring a checkpoint restores both. Private live-session data is accessible only to its owner; being the world's creator does not grant access to it. A shared snapshot follows the existing visibility, world publication status, hidden/moderation status, and content-level rules. Under those rules, the sharer and the card's creator are privileged readers of the snapshot, including hidden, unpublished, or sensitive snapshots. Other viewers must pass the applicable checks; unlisted shares are accessible by link. Do not store secrets in records included in a share. There is no automatic migration of arbitrary browser-storage keys.

### Leaderboards (`api.leaderboard`)

The card's own high-score boards, the way Steam games do leaderboards: the card names a board and submits scores, the platform keeps each player's best and ranks them, and the card draws the board itself. Every language version of the card shares the same boards. Signed-in players only; otherwise you get `{ ok: false, reason: "sign-in" }`.

| Method | What it does |
|--------|--------------|
| `leaderboard.submit(board, score, { details?, order? })` | Submits a score, keeps only the player's best, and returns their best and rank. `order: "asc"` means lower is better (a time, say); the board's first score sets it for good. `details` is up to 500 characters of JSON shown with that score |
| `leaderboard.get(board, { range?, limit? })` | Reads the board. `range` is `"top"` (default), `"around"` (the places around you) or `"friends"` (you and your friends); `limit` is at most 50. Each row has a `playerId`, the player's stable id on this card (never their account); `canModerate` is true for the card's creator and editors |
| `leaderboard.remove(board, playerId)` | Creator and editors: deletes one row |
| `leaderboard.reset(board)` | Creator and editors: empties the board |

```tsx
const r = await api.leaderboard.submit("最高分", 1280, { details: { ball: "steel" } });
// r = { ok: true, best: 1280, rank: 3, total: 41, improved: true, order: "desc" }
const board = await api.leaderboard.get("最高分", { range: "top", limit: 10 });
// board.entries = [{ rank, name, image, score, details, me }], board.me = { rank, score } | null
await api.leaderboard.submit("通关用时", 92.4, { order: "asc" }); // lower is better
```

Limits: board names are 1–40 characters, a card has at most 20 boards, and a player can submit 30 times a minute. Scores come from the card itself, so don't hand out rewards by rank. For designing the board, see the [Leaderboards recipe](./recipes/leaderboard.md).

### Player-made works (`api.works`)

The card's own gallery: what players make inside the card (a tank, a level, a build) and share there for others to use and like. The card names a `kind` (1 to 40 characters), decides what a work is, and draws the gallery itself. Every language version of the card shares the gallery; a card that isn't published yet keeps a separate test gallery. Signed-in players only; otherwise you get `{ ok: false, reason: "sign-in" }`.

| Method | What it does |
|--------|--------------|
| `works.list(kind, { sort?, mine?, limit?, offset? }?)` | Works without their data, newest (`sort: "new"`) or most liked (`"top"`) first; `mine: true` lists only the player's own. `limit` is at most 50. Resolves `{ ok: true, works, more, canModerate }` |
| `works.get(kind, id)` | One work with its `data` |
| `works.save(kind, { name, data, meta? }, id?)` | Without `id`, a new work; with `id`, an update to one of the player's own. `name` is up to 60 characters, `data` is any JSON up to 64 KB, `meta` up to 1 KB of JSON that lists show without loading `data` |
| `works.remove(kind, id)` | Delete a work: its maker, or the card's creator and editors (`canModerate`) |
| `works.like(kind, id, liked)` | Like or unlike. Resolves `{ ok: true, liked, likes }` |
| `works.report(kind, id, reason?)` | Report a work. Reports from 3 people hide it until the card's team removes or keeps it |

Each work in a list has `id`, `name`, `meta`, `author` (`{ name, image }`), `likes`, `liked`, `mine`, `createdAt` and `updatedAt`. A player keeps at most 30 works per card and kind, and can save 10 times a minute.

A work made by someone else is their content. If it holds code (a tank's brain, say), never run it on your page, where it could act as the player: run it in a [Worker built from a Blob](#browser-apis-that-are-available), which has no page, no network and no `api`.

### Multiplayer rooms (`api.room`)

The calls behind a multiplayer card. How to build each kind of game, with a working starter, is in [Writing card code by hand](/creator/advanced/card-code); what the platform does for you (rooms, AI seats, invites, public rooms) is in [Multiplayer](/creator/multiplayer).

Room ids carry their kind: `rules:CODE` is a turn-based table run by the card's rules file, `live:CODE` is a live room for realtime games. Player and seat ids are per card, never account ids.

| Method | What it does |
|--------|--------------|
| `room.join(roomId, { password?, worldId? }?)` | Connect and take a seat. Resolves `{ ok, seatId?, roomId?, snap?, reason? }`. `password`: for a live room whose host set one (`reason` is `"password-required"` or `"wrong-password"` otherwise; after five wrong tries in a row the player waits, `"password-wait"`). `worldId`: for a room from `listTables()` opened in another language version of the card |
| `room.leave()` | Leave the room |
| `room.onFrame(cb)` | Every frame from the room: `snap`, `delta`, `event`, `presence`, `status`. Returns an unsubscribe function. A rules table's snapshot is `{ t: "snap", body: { phase, you, me, host, seats, watchers, turn, view, result, ... } }` |
| `room.act(move)` | A rules table: play a move. Resolves `{ ok, body? }`; when the rules refused it, `{ ok: false, body: { reason } }` |
| `room.sendCommand(name, body?)` | A named command. Resolves `{ ok, body? }`. Rules tables: `"take"` `{ seatId }` (a watcher takes a seat the rules allow) and `"release"`. Host commands are below |
| `room.send(data, to?)` | A live room: JSON (up to 48 KB) to everyone else (default, or `"all"`), `"host"`, one seat id or a list of them. Past 60 a second it is dropped, so send state 10 to 30 times a second, not every frame |
| `room.sendInput(body)` | Continuous input (movement, aim). Sent at most 10 times a second |
| `room.realtime(file, game)` | A realtime game run on Yumina's server: returns the handle (`rt.input`, `rt.state()`, `rt.start()`, ...). The same file and module return the same handle. See [the realtime rules file](/creator/advanced/card-code#realtime-the-realtime-rules-file) |
| `room.voice(action, value?)` | Voice between the people in the room: `"join"` (value: the room id, after `join`), `"leave"`, `"mic"` (true/false), `"listen"` (true/false), `"hint"` (names to spell right in transcripts). Events arrive on `onFrame` as `{ t: "voice", kind }` |
| `room.invite({ roomId? }?)` | Open Yumina's invite sheet (link, short code, friends). With `roomId`, that table or live room; the link opens the card's page and the friend finds the code in `pendingTable()`. Without it, this chat's story room, on a card set to story multiplayer (`reason: "multiplayer-off"` otherwise). Call it from a click |
| `room.pendingTable()` | The room code this player was invited to, read once, or `null`. On load: `const code = await api.room.pendingTable(); if (code) await api.room.join("rules:" + code)` (or `"live:" + code`) |
| `room.pendingHost()` | `true`, read once, when a room was asked for from outside the card's code (**Open a room** in Studio or on Yumina's room panel). Check `pendingTable()` first, then this, and open a new room |
| `room.listTables({ limit? }?)` | This card's public tables and live rooms, free seats first. `limit` defaults to 40, at most 200. Resolves `{ ok: true, tables }`; each has `code`, `live`, `worldId`, `hostName`, `hostImage`, `phase`, `seated`, `minSeats`, `maxSeats`, `online`, `ai`, `watchers`, `takeable`, `joinable`, `you`, `password`, `meta`, `friend` and `createdAt`. Only a published card has public rooms |
| `room.setPublic(listed, roomId?)` | The host lists the room on the card's page (and in `listTables`) or takes it off. Rooms start private; at most two listed rooms per person. `reason`: `"not-host"`, `"card-not-published"`, `"too-many-public-tables"`, `"no-table"` |

**Live room frames.** `join("live:" + code)` resolves with `snap: { live: true, you, host, seats, kept, locked }`. The first person in hosts; when the host leaves, whoever has been in longest takes over. On `onFrame` you get `{ t: "presence", seats }` and events:

| Event | Body | When |
|-------|------|------|
| `$msg` | `{ from, data }` | Someone `send`s to you |
| `$host` | `{ host, from }` | The host changed |
| `$kept` | `{ data }` | The host kept new data for later joiners |
| `$locked` | `{ locked }` | The host locked or unlocked the room |
| `$removed` | `{}` | The host removed you |

**Host commands** (through `sendCommand`; anyone else gets `ok: false`):

| Command | Body | What it does |
|---------|------|--------------|
| `friends` | `{ open }` | Let the host's friends see the room on the card's page and walk in (rules tables and live rooms) |
| `close` | `{}` | End the room for everyone (rules tables and live rooms) |
| `keep` | `{ data }` | Live rooms: keep up to 32 KB of JSON, handed to later joiners and a new host in `kept` |
| `lock` | `{ locked }` | Live rooms: let nobody else in |
| `remove` | `{ seatId }` | Live rooms: send one person out |
| `host` | `{ seatId }` | Live rooms: hand hosting to someone else |
| `phase` | `{ phase: "lobby" \| "play" }` | Live rooms: what a public listing shows, waiting for people or playing |
| `password` | `{ password }` | Live rooms: up to 32 characters; `""` opens the room again. Newcomers must pass it to `join`; people already in aren't asked |
| `meta` | `{ data }` | Live rooms: a JSON object up to 512 bytes that `listTables()` shows as `meta`; `name` is the room's title, also shown on the card's page. `null` clears it |

To show who is in a story room, use [`<RoomParty>`](#roomparty) or read `api.storyRoom`.

### Player images (per-session)

Use `api.media` for private player images. Creator assets still use `@asset:`. With server S3 storage configured, uploads are enabled for all worlds unless the operator pauses new uploads.

| Method | What it does |
|--------|--------------|
| `media.list(offset?)` | Returns `{ items, hasMore, uploadsEnabled }`; load further pages when `hasMore` is true |
| `media.pick({ entryId?, metadata? }?)` | Opens the picker and uploads; resolves to `{ mediaId, entryId }`, or `null` if canceled |
| `media.upload(file, { entryId?, filename?, metadata?, uploadId? }?)` | Uploads a `Blob`/`File`; returns `{ mediaId, entryId }`. Reuse `uploadId` for a retry of the same request |
| `media.remove(entryId, version)` | Removes the current session association using the item's version; returns `{ removed }` |

Listed items include `{ id, entryId, filename, metadata, version, sizeBytes, url, thumbnailUrl, deleted }`; `id` is the media ID. Persist `entryId`/`mediaId` in JSON, never signed display URLs or base64 bytes. Refresh URLs with `list()` when reopening and before their five-minute expiry. Deleted items can have null URLs. Removing a session association does not permanently delete the file or release capacity while other references remain.

Static JPEG/PNG/WebP input is limited to 16 MiB and 40 million decoded pixels. The server produces WebP display images up to 2048 pixels plus thumbnails; this is not an original-file backup. Images use the account's shared asset capacity. See the [player image recipe](./recipes/player-images.md) for persistence and migration guidance.

### Pictures the card draws (`api.images`)

Ask Yumina to draw a picture for your interface: an NPC's portrait for a gallery, a scene for your own panel. It is drawn the same way as a reply's picture (the card's characters and looks, original-work characters by name) and billed to the player the same way: 12 mushies a picture after the player's free ones.

| Method | What it does |
|--------|--------------|
| `images.generate({ subject?, look?, scene?, drawId?, style?, shot?, background?, reference? })` | `subject`: a character's name (their look comes from your card). `look`: describe them yourself (an NPC your card never wrote). `scene`: what is happening. `style`, `shot`, `background`, `reference`: see [Options for one picture](#options-for-one-picture). Resolves `{ ok: true, url, charged, freeLeft }` or `{ ok: false, reason }`. `charged` is the mushies this picture cost, `freeLeft` how many free pictures the player has left; a `consent` answer carries `price` |
| `images.cancel(drawId)` | Stops a picture still drawing (pass your own UUID as `drawId` to generate); the mushies come back |
| `illustrateMessage(messageId, { note?, fine?, focus?, prompt? })` | Draws (or redraws) a reply's own picture. `focus`: a passage of that reply's text (up to 1200 characters) to draw instead of its end. `prompt`: the player's own description of the picture (up to 1000 characters). Same price as any reply picture; resolves `true` when it landed |

A card's first picture asks the player in Yumina's own dialog (even while their pictures are free), and only a click in your card can open it: call `generate` from a button's `onClick`. Called on its own, the answer is `reason: "consent"`; show a "Draw" button then. If the player also leaves "Don't ask again" checked, your card draws without asking from then on; otherwise the next picture asks again, so keep every `generate` call in a click handler. After 40 pictures in one save in a day, a call from a click asks the player **Keep drawing?** in Yumina's dialog: yes draws on, no answers `declined`. A call that is not from a click gets `limit` instead. Other reasons: `declined`, `credits` (the top-up opens), `busy`, `nothing`, `cancelled`, `off` (the player turned pictures off), `unavailable`, `invalid`.

The `url` lasts; keep it in `api.sessionStorage` (not in a variable the AI reads) to show the picture again.

It also works in the Studio preview, for the card's creator and its editors, so you can try it without starting a chat. The person previewing pays, at the same price and with the same ask, and gets 40 preview pictures per card a day.

```tsx
const [portrait, setPortrait] = useState<string | null>(null);
<button onClick={async () => {
  const r = await api.images.generate({ subject: "Mira", scene: "standing at the tavern door, smiling" });
  if (r.ok && r.url) setPortrait(r.url);
}}>Draw Mira</button>
```

#### Options for one picture

`generate` takes four more fields, all optional. They change this picture only. A value it doesn't take comes back as `reason: "invalid"` with an `error` that lists what is allowed, before the player is asked or charged anything.

| Field | What it does |
|-------|--------------|
| `style` | The base model it is drawn on, one of those in the player's picture settings. On yumina.io: `"turbo"` (Fast), `"detailed"` (Detailed), `"vivid"` (Vivid; a picture of several people falls back to another one), `"plat:anime-new"` (Seasonal anime), `"plat:semireal"` (2.5D), `"plat:guofeng"` (Ink Wash), `"plat:western"` (Western), `"plat:realistic-xl"` (Realistic portrait). With a `reference` the picture mostly takes the reference's style. The player's saved style is not changed, and their own art-style LoRA is left out of this picture. Base models creators trained (`model:…`) can't be picked here |
| `shot` | The framing, instead of the one the AI picks each time: `"close-up"`, `"upper body"`, `"cowboy shot"` (thighs up), `"full body"`, `"from above"`, `"from side"`, `"from below"`, `"from behind"` |
| `background` | A plain background, such as `"green"` or `"white"`: up to 40 letters, digits, spaces or hyphens. Nothing else is drawn behind the people |
| `reference` | A picture the subject is drawn from, so their face stays the same from one picture to the next: the `url` an earlier `generate` returned to this player, or one of your card's own `@asset:` pictures. Links to other sites are refused |

The price stays 12 mushies a picture whatever you pick. If the player has turned pictures off, the answer is still `off`.

A `reference` works like a character entry's portrait: the picture is drawn from it directly. Explicit scenes are drawn by a model that can't take a picture; those use the hair, eyes and clothes read off the reference instead, so they match less closely. A picture drawn from a reference also takes its art style from it; `style` counts only where the reference can't be used.

Keep the face of a character the player made up: draw them once, then pass that picture to every later one.

```tsx
async function drawMood(mood: string) {
  const saved = await api.sessionStorage.get("heroPortrait");
  const r = await api.images.generate({
    subject: heroName, look: heroLook, scene: mood,
    shot: "upper body", background: "green",
    ...(saved.exists ? { reference: saved.value as string } : {}),
  });
  if (r.ok && r.url && !saved.exists) {
    await api.sessionStorage.set("heroPortrait", r.url, { expectedVersion: saved.version });
  }
  return r;
}
```

### Lorebook lookups

Read-only access to the card's lore entries and scenarios from inside your interface. Useful for inspecting or hand-picking entries when assembling a side LLM prompt, building an in-game journal viewer, or wiring a debug panel.

| Field / method | What it does |
|----------------|--------------|
| `entries` | `ReadonlyArray<SandboxEntry>` — every enabled entry, already sorted by `position`. See [`SandboxEntry`](#sandboxentry) |
| `getEntry(name)` | Find one entry by **exact name** (case-sensitive). Returns `SandboxEntry \| null`. On `localhost`, a missing lookup logs a one-time warning with the available names — handy when you rename an entry and forget to update the card |
| `worldbooks` | The card's scenarios. Match `entry.worldbookId` against `worldbook.id` to group entries by scenario |

For most cases you don't need to touch these directly: pass `includeLorebook: "matched"` to `ai.complete()` and the server assembles the lore for you (see below). Reach for `entries` / `getEntry` when you need exact control — e.g. *"this NPC only knows entries tagged `tavern`"*.

### Calling the card's AIs vs. raw completions

There are two ways to get words out of a model from your interface:

- **`api.callAi(name, input)`** runs one of the card's [AIs](/creator/ais), set up on the canvas: its model, what it sees, its **Answer format** fields, retries, cooldown and backup lines are all in its settings, and the answer is checked before you get it. Prefer this when the call is part of the game (a fortune teller, a shopkeeper's haggling, an NPC who answers a button). See [Game actions](#game-actions).
- **`api.ai.complete(...)`** below is a raw model call: you write the whole prompt in code, and nothing is checked for you.

### Raw AI completions

Call the LLM **outside** the main chat pipeline. Use for "NPC inner monologue in a side panel", "AI-generated item descriptions", "in-card phone chats", and so on. **Does not** write to message history, does not trigger state updates, does not consume greetings.

```tsx
const api = useYumina()
const text = await api.ai.complete({
  messages: [
    { role: "system", content: "You are a surly merchant." },
    { role: "user", content: "Price me an iron sword." },
  ],
  onDelta: (chunk) => setStreaming((s) => s + chunk),  // optional, per-token
  model: "anthropic/claude-sonnet-4.6",                 // optional; see "Default model" below
  maxTokens: 500,                                       // optional, default 2048, max 32768
  temperature: 0.7,                                     // optional, 0 to 1.5
  includeLorebook: "matched",                           // optional — see below
  reasoningEffort: "medium",                            // optional: none | minimal | low | medium | high
})
```

Returns `Promise<string>` with the full response. When the call fails (rate limit, invalid request, provider error, no session), the promise still **resolves**, with a string of the form `"[Error: <message>]"`; check for that prefix before using the text. It rejects only when the call goes silent: no text for 120 seconds. A long reply that keeps streaming is never cut off. In guest preview it resolves `""`.

A message's `content` can also be an array of `{ type: "text", text }` and `{ type: "image_url", image_url: { url } }` parts, or the message can carry `attachments` (images from `pickChatImage()`), for models that read images.

For machine-readable responses, pass `responseFormat: { type: "json_object" }`
and explicitly request JSON in your messages. The SDK forwards this option to
the provider. Support depends on the chosen provider/model; this does not enforce
your game schema. Parse the result and validate every action before applying it.
Omitting the option preserves ordinary text completion. Other format shapes are
rejected with HTTP 400 before inference.

#### `context: "session"`: shared narrative context {#context-session--shared-narrative-context}

Opt in to the authenticated session's current persona, enabled narrative prompts,
and the player's current generation settings:

```tsx
const result = await api.ai.complete({
  context: "session",
  includeLorebook: "matched",
  responseFormat: { type: "json_object" },
  messages: [
    { role: "system", content: 'Return JSON with only {"actions":[],"line":""}.' },
    { role: "user", content: sceneObservation },
  ],
})
```

Persona selection follows the account unless the session is locked, including an
explicit no-persona lock. Public persona description fields are resolved on the
server; private persona notes are never included. Narrative prompts use the same
enabled-folder, selected-model and account-eligibility rules as ordinary chat.

In session context, omitted `includeLorebook` means `"matched"`; `false` excludes
world entries while retaining persona and user prompts. `true`/`"all"` bypasses
keyword selection but still respects state conditions, active scenarios and UI
lore bindings. Matching uses **all supplied user messages**, so a final repair
instruction does not erase the original scene. Native macros use saved session
state and the current persona; last-message macros refer to the supplied history.
System sections, dialogue examples, depth entries and post-history roles retain
their native placement around that history. Caller system messages follow those
narrative sections, and JSON mode adds a final instruction protecting the requested
object protocol. Continue validating the returned schema in your card.

`worldbookIds` (session context only) limits native lore to the listed scenarios
plus entries that aren't in any scenario. Omitted keeps the normal selection; `[]`
means only the entries outside scenarios. The IDs must exist; enabled, activation
and entry conditions still apply. Passing `worldbookIds` without `context: "session"`
returns HTTP 400.

The parent app supplies current player settings; cards cannot supply an arbitrary
preferences object. Explicit call `maxTokens`/`temperature` win, followed by player
settings, world settings, then the raw defaults below. In session context the reply
is capped at 8192 tokens, and `temperature` is clamped to 0 to 1.5. Supported sampling, reasoning and streaming
preferences follow ordinary chat forwarding (including model-specific repetition
penalty). Invalid session settings return HTTP 400.

Only the supplied side-call history is used: saved chat, summaries and pending
chat effects are not imported. `maxContext` and world lore budgets limit optional
matched entries; they do not truncate required lore, presets or the caller's
protocol, or guarantee that the complete prompt fits every provider's window.
Returned text does not automatically apply effects or persist messages. Leaving
`context` omitted preserves the existing raw behavior described below.

#### Optional structured output

Pass `responseFormat` to request JSON output. Omit it for the existing text behavior, or use `{ type: "json_object" }` for the existing provider-specific JSON mode. Strict schema output currently requires an OpenRouter connection (official or BYOK):

```tsx
const text = await api.ai.complete({
  messages: [{ role: "user", content: "Choose an action: wait." }],
  responseFormat: {
    type: "json_schema",
    json_schema: {
      name: "decision_v1",
      strict: true,
      schema: {
        type: "object",
        properties: { action: { type: "string", enum: ["wait"] } },
        required: ["action"],
        additionalProperties: false,
      },
    },
  },
})
```

The wrapper accepts exactly the fields shown. Schema names must match `/^[A-Za-z0-9_-]{1,64}$/`, `strict` must be `true`, and the schema root must be an object with `type: "object"`. The full serialized format is limited to 16,384 UTF-8 bytes, traversal depth 16 (format root at depth zero), and 2,048 visited values. Use plain JSON values; cycles, accessors and serialization hooks are rejected. Schema characters count toward the existing 50,000-character content limit and prompt affordability estimate.

Other provider adapters reject `json_schema` with HTTP 400 and code `UNSUPPORTED_RESPONSE_FORMAT`: “This provider does not support JSON Schema side completions.” OpenRouter sends the entire schema and requires an endpoint that supports the requested parameters, preserving official routing preferences and BYOK account routing. Endpoint-specific schema errors come back as an `"[Error: …]"` result, never as an empty success or a weaker format. Check for it and provide an appropriate fallback.

A schema constrains response structure, not permission to act. Parse and validate returned content, current state, allowed actions and evidence before applying any state change. Provider-specific schema keywords are checked upstream.

#### Limits and costs

| Limit | Value | Source |
|-------|-------|--------|
| Max messages per call | 50 | Server rejects with HTTP 400 |
| Max total content | 50,000 characters across all messages | Server rejects with HTTP 400 |
| `maxTokens` default | 2048 | Raw default; session context inherits settings first |
| `maxTokens` ceiling | 32768 (8192 with `context: "session"`) | Larger values are clamped silently. Above 8192, the reply is also limited to what the player's balance can pay for |
| `temperature` range | 0 to 1.5, default 1.0 | Out-of-range values are clamped |
| Default model | Without `model`, the call runs on the player's chosen model (`selectedModel`). When none reaches the server, it runs on the player's story model, else the platform's default background model. A `model` your code names that the player's plan can't use falls back to the player's chat model | |
| Rate limit | **Dedicated side-call pool**: 100 side calls per minute, independent of the main chat's per-minute budget | Returns HTTP 429 + `RATE_LIMITED` code and a `Retry-After` header on overflow |
| Calls in flight | At most 10 side calls streaming at once per player | Returns HTTP 429 + `CONCURRENT_LIMIT` and `Retry-After: 5` |
| `ai.decide` | 20 calls per minute per player | Rejects on overflow |
| Credits | Same per-token billing as the main chat. **BYOK users skip server credit deduction** but still pay their own provider | Logged with endpoint `"side-completion"` |
| Auth | The session must belong to the current player; otherwise the call fails with HTTP 404 | |

#### `ai.decide` — choice questions

`await api.ai.decide({ state, questions })` asks a model to pick one option per question and returns probabilities instead of prose. `state` is a small JSON object describing the situation. `questions` maps a question name to `{ type: "choice", instructions, criteria }`, where `criteria` maps each option label to a description of when it applies:

```tsx
const { answers } = await api.ai.decide({
  state: { suspect: "Vex", lastLine: playerText },
  questions: {
    lying: {
      type: "choice",
      instructions: "Is the player lying to the guard?",
      criteria: { yes: "The statement contradicts what they did", no: "The statement fits what they did" },
    },
  },
})
// answers.lying → { choice: "yes", probabilities: { yes: 0.8, no: 0.2 }, confidence: 0.8 }
```

Up to 8 questions per call, up to 64 options per question, option labels up to 128 characters, about 32,000 characters in total. It uses the server's decision model; official use is paid by the platform, and an OpenRouter BYOK key may bill the player's provider. It changes nothing in the story or the state. A failure rejects (there's a 15-second limit); don't fill in a missing answer yourself. Needs a real session.

#### `ai.context` — assemble side-actor direction

`await api.ai.context({ actor: "voice" | "director", model?, recentMessages? })` returns `{ instructions, receipt }` for the current editable saved session. It assembles active world direction and applicable user presets without generating text, billing a model call, or changing state. Pass the actual target model explicitly: a realtime voice model and a text model can match different entry conditions. The SDK does not substitute the selected chat model for this method.

`recentMessages` contains only public actor-witnessed `{ role: "user" | "assistant", content }` records: at most 24 messages, 4,000 characters each and 12,000 total. No ordinary chat history or account persona profile is imported. `{{user}}` uses the card's fictional player name; private variables cannot expand into instructions. Actor tags scope entries; shared active style/system presets apply to both actors. Normal entry activation, lore matching and macros still apply. Ordinary `ai.complete` defaults are unchanged.

The receipt identifies included and omitted entry IDs, omission reasons and applicable user prompt IDs, plus model, persona/history policy and instruction character counts. It contains no entry contents. Instructions are capped at 9,000 characters; excess direction rejects instead of silently truncating. Catch failures and keep the prior confirmed direction visible as stale until a successful refresh. For a legacy live call, pass a successful replacement to `realtimeVoice.updateInstructions`; balance calls keep initial instructions fixed. `updateContext` alone does not replace initial direction.

#### `includeLorebook` — auto-inject world lore

Without `context: "session"`, side calls bypass the main chat's prompt assembly. Pass `includeLorebook` and the server prepends a system message built from the world's entries:

| Value | Behavior |
|-------|----------|
| omitted / `false` | No injection (default). Use for translations, summaries, classification — anything that doesn't need world context |
| `true` / `"all"` | Inject every enabled non-greeting entry, sorted by `position`. Predictable, larger token cost |
| `"matched"` | Run the same keyword matcher the main chat uses against the **last user message** in `messages`. `alwaysSend` entries are always included; keyword-triggered entries are added only when relevant. **Recommended for in-character side calls** |

Without it, an in-character side call only knows what your messages tell it, so a character's voice drifts away from the main chat. With `"matched"`, a phone chat with an NPC sees the same world lore + character profile the main chat sees.

```tsx
// A phone chat that stays in canon
api.ai.complete({
  messages: [
    { role: "system", content: "Stay strictly in character as Balder. Reply in one or two short lines." },
    ...history,
    { role: "user", content: userText },
  ],
  includeLorebook: "matched",  // server pulls Balder's profile + relevant world lore
})
```

If you need finer control — inject a specific entry by name, or only entries with a specific tag — iterate `api.entries` and assemble the system message yourself instead of using `includeLorebook`:

```tsx
const tavernLore = api.entries
  .filter((e) => e.tags?.includes("tavern"))
  .map((e) => `【${e.name}】\n${e.content}`)
  .join("\n\n")

api.ai.complete({
  messages: [
    { role: "system", content: `You are the tavern keeper.\n\n${tavernLore}` },
    { role: "user", content: userText },
  ],
})
```

**`"matched"` mode caveats**: it only scans the last user message for keywords (not full history), and condition-gated entries that depend on game variables don't fire on side calls (the matcher sees an empty state stub). Use `true` to force-include everything if precision matters more than tokens.

### Context injection

Inject a **one-shot** context message into the **next** main-chat AI turn. Consumed after one use; **no** visible chat message is created. Use it for things the main AI should know about but the player shouldn't see as a chat bubble: a phone message, offstage NPC dialogue, a change in the surroundings.

```tsx
api.injectContext("You just received a cryptic text: 'Tonight, 9pm, usual place.'", { role: "system" })
// On the player's next message, the main AI will see this as a system message.
```

`options`: `{ role?: "system" \| "user" }` (defaults to `"system"`).

For something the AI should see on **every** call while it stays true (which room the player is in, what's on screen), use `setScene` instead.

### Model picker

| Field / method | What it does |
|----------------|--------------|
| `selectedModel` | Current model ID |
| `userPlan` | User's plan tier |
| `preferredProvider` | `"official"` or `"private"` |
| `setPreferredProvider(provider)` | Switch between `"official"` and `"private"`. Returns `Promise<{ ok, provider?, error? }>` |
| `setModel(modelId)` | Switch models (fire-and-forget) |
| `getModels(provider?)` | Returns `Promise<{ models, pinnedModels, recentlyUsed }>` where `models` is `Array<{ id, name, provider, contextLength, supportsImages? }>`. Pass `"private"` for the models on the player's own key |
| `pinModel(modelId)` / `unpinModel(modelId)` | Pin / unpin a model. Returns `Promise<{ pinnedModels, accepted }>`; `accepted` is `false` when the pin was refused because the list is full |
| `modelFallback` | When the chosen model can't be used and the host is offering a replacement: the notice to show, otherwise `null`. `<Chat>` and `<MessageInput>` already handle it |

The API also carries the fields and methods the built-in chat uses for its own panels: model mixing (`mixMode`, `modelPool`, `setMixMode`, `addToPool`, `removeFromPool`, `setPoolWeight`, `togglePoolLock`), a local model on the player's machine (`localBridge`, `reconnectLocalBridge`, `resolveModelFallback`, `cancelModelFallback`), the player's prompts (`playerPrompts`, `togglePlayerPrompt`), session memory and summaries (`memorySummaryEnabled`, `getSessionMemory`, `getSessionSummary` and the related setters), Lore Shift (`getLiveCanon` and related) and the state guard (`getStateGuardSettings`, `setStateGuardSettings`). Their shapes follow the built-in UI and aren't covered here.

### Assets

| Method | What it does |
|--------|--------------|
| `resolveAssetUrl(ref)` | Turn an `@asset:<id>` reference into its `/cdn/<id>` URL. Pure string transform, no network. HTTP/HTTPS URLs pass through unchanged. `<img src="@asset:…">` and `@asset:` inside inline styles and `<style>` tags are resolved for you; call this when you need the URL as a string |

### Markdown

| Method | What it does |
|--------|--------------|
| `renderMarkdown(text)` | Turn markdown into **safe HTML** (HTML entities escaped, dangerous tags stripped, formatting preserved). Feed the result to `dangerouslySetInnerHTML` inside a custom bubble — see example below |

```tsx
<div dangerouslySetInnerHTML={{ __html: api.renderMarkdown(msg.rawContent) }} />
```

---

## Components

### `<Chat>`

The platform's full chat experience. With no props, it's the default chat.

Includes: message list, auto-scroll, streaming cursor, swipe controls, message actions (edit/delete/regenerate), input bar, choice buttons, model picker, read-only mode, greeting placeholder.

```tsx
<Chat renderBubble={(msg) => <MyBubble {...msg} />} />
```

#### Props

| Prop | Type | Description |
|------|------|-------------|
| `renderBubble?` | `(props: BubbleProps) => ReactNode` | Customize how each message bubble looks. Falls back to default markdown rendering if omitted |
| `className?` | `string` | Extra CSS class on the outer container |
| `children?` | `ReactNode` | Content rendered **above** the message list (e.g. a fixed HUD header) |
| `aboveInput?` | `ReactNode` | Content between the message list and the input box: a status bar, quick buttons. Placed after `<Chat />` instead, it would land below the input, off screen |
| `appearance?` | `"reader" \| "creator"` | `"reader"` uses the player's reading colours; `"creator"` keeps your own. Without it, a bare `<Chat />` uses the reader's and a customized one keeps yours |
| `design?`, `fontMap?` | object | The message look from the [Player interface](/creator/player-view) editor (**Message look** and its fine-tuning). Used only when there's no `renderBubble`. The visual editor fills these in; you normally don't |

#### BubbleProps

The `msg` object your `renderBubble` callback receives:

| Field | Type | Meaning |
|-------|------|---------|
| `contentHtml` | `string` | **Pre-rendered safe HTML** (markdown already converted). Usually piped to `dangerouslySetInnerHTML` |
| `content` | `string` | The markdown text with `[var: op value]` directives removed. Use it for your own regex matches, or pass a slice of it to `renderMarkdown` |
| `rawContent` | `string` | Raw markdown text before rendering (directive text included) |
| `role` | `"user" \| "assistant" \| "system"` | Message origin |
| `messageIndex` | `number` | Position in the list (0 = first, usually the greeting) |
| `isStreaming` | `boolean` | `true` while this message is being streamed |
| `stateSnapshot` | `Record<string, unknown> \| null` | Game state at the moment this message was generated (useful for "what were HP/location back then") |
| `variables` | `Record<string, unknown>` | Current (latest) game variables |
| `renderMarkdown` | `(text) => string` | Helper: turn any markdown text into safe HTML |

### `<MessageList>`

Just the message stream (with scroll, streaming cursor, swipe controls). **No** input bar.

```tsx
<MessageList />
```

Does not take `renderBubble` — to customize bubbles use `<Chat renderBubble={...} />`, or skip `<MessageList>` entirely and read `api.messages` directly (the visual-novel pattern). It takes `design` and `fontMap`, like `<Chat>`.

### `<MessageInput>`

Just the input bar (with model picker, choice buttons, continue/restart menu, streaming state).

```tsx
<MessageInput />
```

Auto-hides when `api.readOnly` is `true`.

### `<ChatCanvas>`

An alias for `<Chat />`, kept so older cards keep working. Use `<Chat />` in new code.

### Model picker components

| Component | What it does |
|-----------|--------------|
| `<ModelTrigger onClick={...} />` | The model button from the chat composer: current model name and the player's balance. Props: `onClick` (required), `model?`, `provider?`, `showBalance?` (default `true`), `compactBalance?`, `className?` |
| `<ModelPickerModal open={...} onClose={...} />` | The model picker. With only `open` and `onClose` in a live session it opens the same picker as the chat (you can also call `api.openModelPicker()`). Pass `onSelectModel(modelId)`, `title` or `subtitle` to use it for a choice of your own instead of the chat model |
| `<SessionMemoryModal open={...} onClose={...} />` | The chat's session memory dialog. Needs the session memory extension; check `api.memorySummaryEnabled` before showing a button for it |

A full-screen interface without `<MessageInput>` has no model button unless you add one:

```tsx
var [pickerOpen, setPickerOpen] = React.useState(false)
// ...
<ModelTrigger onClick={function () { setPickerOpen(true) }} />
<ModelPickerModal open={pickerOpen} onClose={function () { setPickerOpen(false) }} />
```

### `<RigCharacter>`

A live character made from one picture: it breathes, blinks, follows the pointer, talks, shows expressions and reacts to touch. You make the character in Yumina (see [Live characters](/creator/visuals-audio#live-characters)); this places it in your interface.

```tsx
var ref = React.useRef(null)
// ...
<RigCharacter pack="@rig:abc123" mood="calm" voice speaker="Mia" ctl={ref}
  onTouch={function (part, soft) { if (part === "head") ref.current.cue("shy") }} />
```

| Prop | Type | Description |
|------|------|-------------|
| `pack` | `string` | `"@rig:<id>"` is the character as its creator keeps it (later edits show up). `"@asset:<id>"` is one fixed pack |
| `mood?` | `"happy" \| "calm" \| "annoyed" \| "low" \| "sleepy"` | The resting mood |
| `ctl?` | ref | Filled with the controls below once it is drawn |
| `onTouch?` | `(part, soft) => void` | The player touched it: `part` is the part's name (`"head"`, `"body"`, ...), `soft` is true on a soft region |
| `voice?` | `boolean` | Move the mouth while Yumina reads a reply aloud |
| `speaker?` | `string` | With `voice`: the name it answers to. The mouth moves only for that speaker's lines |
| `camera?` | `boolean` | Follow the player's face while their camera is on (see [Camera](#camera)) |
| `paused?` | `boolean` | Stop drawing while hidden; showing it again is instant |
| `performance?` | `boolean` | Idle, talk and moods with motion taken from real people (default `true`); `false` keeps a simple sway |
| `onReady?` | `() => void` | Called once it is drawn and `ctl` answers |
| `className?`, `style?` | | For the outer element |

Controls on `ctl.current`:

| Method | What it does |
|--------|--------------|
| `cue(name, { seconds?, strength? }?)` | Play a move. Built in: `nod`, `tilt`, `shake`, `shy`, `happy`, `laugh`, `surprised`, `angry`, `sad`, `sigh`, `lookdown`, `sleepy`, `heart`, `wink`, `doubt`; with arms (characters made with them) `wave`, `clasp`, `chest`, `welcome`, `shrug`; and the creator's own expressions by the name they gave them. `strength` is 0 to 1.5 (default 1). A move the creator switched off plays a gentler one |
| `talk(seconds?)` / `stopTalking()` | Move the mouth without a readout |
| `setMood(mood)` | Change the resting mood |
| `hold(name, level)` | Hold a face (any cue or own expression) or a level (`"heart"`, `"blush"`, `"eyes"`, `"mouth"`) at 0 to 1 until you pass `null` |
| `blink(on)` | Turn the automatic blinks off or back on |
| `activity(what)` | What it does between lines: `"listen"`, `"think"` or `null` |

### `<RoomParty>`

The people in a story room, for a card that draws its own screen: one picture each (the role's art, else their avatar, else their initial), their role or name under it, a gold ring on whoever has acted this round and dots on whoever is writing. Outside a story room it renders nothing, so you can always include it.

```tsx
<RoomParty />                              // a row of portraits with names
<RoomParty layout="column" size={56} />    // a column down the side
<RoomParty showNames={false} />            // portraits only
```

Props: `layout?` (`"row"` or `"column"`, default `"row"`), `size?` (portrait size in px, default 44), `showNames?` (default `true`), `accent?` (ring colour), `className?`, `style?`.

### Lore controls

These send a lore entry to the AI only while a control in your interface is on. The player never sees the entry's text.

| Component | What it does |
|-----------|--------------|
| `<LoreSlot id="slot-id" />` | Renders nothing. While it's mounted, the entry bound to `slot-id` goes to the AI; unmount it and the entry stops. Mount it conditionally (`{open && <LoreSlot id="x" />}`) |
| `<LoreButton slotId label icon? description? variant? className? />` | One button that switches a slot on and off. `variant`: `"chip"` (small pill, default) or `"card"` (full-width row with a toggle and `description`) |
| `<LoreSwitch slotId onLabel? offLabel? onIcon? offIcon? className? />` | Two buttons for one slot: one turns it on, the other off. The labels default to Chinese (开启 / 关闭), so pass your own |
| `<LoreGroup slots={[{ id, label, icon?, description? }]} variant? className? />` | A row of options where at most one slot is on at a time. Picking the active one again turns it off |
| `<LorePanel title? slots? defaultOpen? className?>…</LorePanel>` | A collapsible panel to hold lore buttons. `slots` lists the slot ids to count in its "how many are on" badge. `title` defaults to Chinese (知识库), so pass your own |

`LoreButton`, `LoreSwitch` and `LoreGroup` remember their state in a variable named `__lore_<slotId>`, so the choice survives reloads, checkpoints and branches.

Put a control in your code and a matching entry is created for its slot id; it's listed under **Frontend lore** in the Lorebook (**Panels → Lorebook**). Write what the AI should read there. You can stack variable conditions on the binding too: then the control has to be on **and** the conditions have to hold. `api.loreUiBindings` lists the bindings.

---

## Behavior code (`ctx`)

A [behavior](/creator/automation#code-behaviors) can include a piece of **Code** among its effects. It runs inside the card's sandbox, against the live API, when the behavior fires, and only while the player has the game open. The code body is an async function, so `await` works. It gets one object, `ctx`:

| Field / method | What it does |
|----------------|--------------|
| `ctx.vars` | A copy of the current values, keyed by variable ID |
| `ctx.get(name)` | One value, by display name or ID |
| `ctx.set(name, value)` | Write a value |
| `ctx.add(name, n)` | Add `n` to a number |
| `ctx.push(name, item)` | Add an item to a list |
| `ctx.toast(text)` | Show the player a notice |
| `ctx.say(text)` | Send a line as the player |
| `ctx.callAi(ai, input?)` | Call one of the card's AIs; resolves like `api.callAi` |
| `ctx.random(a, b)` | A whole number from `a` to `b`, inclusive |
| `ctx.event` | `{ reactionId }`: the behavior that fired |

Writes collect while the code runs and are saved together when it finishes (through `patchVariables`). If the code throws, the error is logged to the browser console and the values it wrote before the error are still saved.

```js
// Draw two cards from the deck
const deck = [...(ctx.get("deck") || [])]
const hand = []
for (let i = 0; i < 2 && deck.length; i++) {
  hand.push(deck.splice(ctx.random(0, deck.length - 1), 1)[0])
}
ctx.set("deck", deck)
ctx.set("hand", hand)
ctx.toast("You drew " + hand.join(" and "))
```

---

## `useAssetFont()`

Load an uploaded font asset as an `@font-face` and get back a string ready to drop into a CSS `font-family` value.

```tsx
const fontFamily = useAssetFont("@asset:my-font-id", {
  family: "Cinzel",
  fallback: "serif",
})
return <div style={{ fontFamily }}>Ancient runes</div>
```

### Signature

```ts
useAssetFont(
  assetRef: string | null | undefined,
  options?: AssetFontOptions
): string
```

The font loads asynchronously. While loading, the hook returns `options.fallback` (defaulting to `"serif"`); when ready, a re-render fires with the full family string (scoped with a suffix to avoid name clashes).

### `AssetFontOptions`

| Field | Type | Description |
|-------|------|-------------|
| `family?` | `string` | Font family name. Inferred from filename or `assetRef` if omitted |
| `fallback?` | `string` | Fallback font shown during load. Default `"serif"` |
| `filename?` | `string \| null` | Original filename, used to guess format |
| `mimeType?` | `string \| null` | MIME type, used to guess format |
| `format?` | `"opentype" \| "truetype" \| "woff" \| "woff2" \| null` | Explicit format override |
| `weight?` | `string \| number` | `font-weight` |
| `style?` | `string` | `font-style` (e.g. `"italic"`) |
| `stretch?` | `string` | `font-stretch` |
| `display?` | `FontDisplay` | `font-display` (default `"swap"`) |

---

## Types

### `SandboxMessage`

Shape of each entry in `api.messages`:

```ts
interface SandboxMessage {
  id: string
  sessionId: string
  role: "user" | "assistant" | "system"
  content: string
  status?: "complete" | "streaming" | "failed"
  errorMessage?: string | null
  stateChanges?: Record<string, unknown> | null   // diff of variable updates from this message
  stateSnapshot?: Record<string, unknown> | null  // full state at message generation
  swipes?: Array<{ content?, rawContent?, createdAt, model?, tokenCount?, creditCost?, creditBalanceAfter?,
                   refusal?, cut?, thought?, modelFallback? }>
                                                  // alternative AI replies; only the active one keeps its text
                                                  // cut: "length" | "filter" when the reply was cut short
                                                  // thought: true when getReasoning() has its thinking
  activeSwipeIndex?: number
  model?: string | null
  tokenCount?: number | null
  generationTimeMs?: number | null
  creditCost?: number | null
  creditBalanceAfter?: number | null    // the player's balance right after this reply
  modelFallback?: { requestedModel, reason, automatic } | null
                                        // set when the reply ran on another model than the one asked for
  playerNote?: string | null            // the Note to the AI sent with this player line
  contributions?: Array<{ userId, name, text, roleId?, roleName? }> | null
                                        // a story room round: what each player wrote
  turnImage?: { status: "drawing" } | { status: "cancelled" }
            | { status: "failed", reason: "busy" | "timeout" | "unavailable" | "credits" } | null
                                        // the picture being drawn for this reply
  compacted?: boolean                   // hidden in the "older messages" section
  attachments?: Array<{ type, mimeType, name, url }> | null
  createdAt: string                     // ISO-8601
}
```

Swipes don't carry their own `stateSnapshot` in the sandbox, and swipes other than the active one have no `content` or `rawContent`.

### `Checkpoint`

```ts
interface Checkpoint {
  id: string
  name: string
  messageCount: number
  createdAt: string   // ISO-8601
}
```

### `SandboxEntry`

A single read-only lore entry, exposed via `api.entries` and `api.getEntry()`:

```ts
interface SandboxEntry {
  id: string
  name: string
  content: string
  keywords: string[]
  position: number
  section: "system-presets" | "examples" | "chat-history" | "post-history"
  enabled: boolean
  role: string                            // "system" | "character" | "lore" | etc.
  tags?: string[]
  worldbookId?: string                    // the scenario it belongs to; matches api.worldbooks IDs
  folderId?: string                       // the folder you filed it in, if any
  audience?: "ai" | "player" | "both"
  conditions?: Condition[]                // variable conditions, if it's conditional lore
  conditionLogic?: "all" | "any"
  portrait?: string | null                // character portrait as an absolute URL
  portraitVideo?: { idle: string | null; speaking: string | null } | null
  portraitLive?: string | null            // the character's live character, as written ("@rig:..." or "@asset:...")
}
```

This is a slim view of the engine's internal `WorldEntry` — only the fields a card needs for prompt assembly and display. The runtime pre-filters disabled entries and pre-sorts by `position`, so cards never need to do either themselves.

### `BranchContext`

```ts
interface BranchNode {
  id: string
  name: string | null
  parentSessionId: string | null
  branchedFromMessageId: string | null
  messageCount: number
  updatedAt: string   // ISO-8601
  createdAt: string   // ISO-8601
}

interface BranchContext {
  current: BranchNode          // the session you're in
  parent: BranchNode | null    // the branch you forked from, or null at the root
  siblings: BranchNode[]       // other branches forked from the same parent, oldest first
  children: BranchNode[]       // branches forked off `current`, oldest first
}
```

---

## Blocked browser APIs

Your code runs inside a cross-origin iframe with `sandbox="allow-scripts allow-forms allow-pointer-lock"` and **no** `allow-same-origin`, and its content security policy has `connect-src 'none'` and `form-action 'none'`. That means:

- No access to parent-app cookies / localStorage
- No network requests of your own (`fetch`, `XMLHttpRequest`, WebSocket)
- No direct `window.parent` manipulation

Some browser APIs are replaced by the sandbox so older code doesn't crash:

### Replacements

| What you wrote | What actually happens |
|----------------|----------------------|
| `fetch('/api/...')` | The host doesn't serve it: the promise resolves with an empty response that carries no data. Use the SDK methods below |
| `fetch('/cdn/...')` | Passed to the browser, which blocks it (`connect-src 'none'`). Use `api.fetchAsset()` to read an asset's bytes |
| `fetch('any other URL')` | **Rejected** (throws) |
| `localStorage.getItem/setItem/removeItem/clear` | Writes are saved per world through the host, but `getItem` only sees values written since the page loaded. Use `api.storage` to read saved values |
| `sessionStorage.*` | Same |
| `navigator.clipboard.writeText()` | Equivalent to `api.copyToClipboard()` |
| `navigator.clipboard.readText() / read() / write()` | **Rejected** (throws) |
| `window.location.pathname / href / assign / replace` | Synthetic object; `pathname` is always `/app/chat/{sessionId}`; assigning / calling `assign` / `replace` triggers navigation |
| `window.location.reload()` | Bridged to reload the session |
| `window.__yuminaToggleImmersive()` | Equivalent to `api.toggleImmersive()` |

### Use the SDK instead

| Don't write | Write |
|------------|-------|
| `fetch('/api/sessions', { method: 'POST' })` | `api.createSession(worldId)` |
| `fetch('/api/sessions/' + sid, { method: 'DELETE' })` | `api.deleteSession(sid)` |
| `localStorage.getItem("k")` | `await api.storage.get("k")` |
| `window.location = "/app/hub"` | `api.navigate("/app/hub")` |
| `navigator.clipboard.writeText(t)` | `api.copyToClipboard(t)` |

### Browser APIs that ARE available

Anything that doesn't reach the network or the parent's origin works as in any browser, with no SDK wrapper needed:

| API | Typical use in cards |
|-----|----------------------|
| `<input type="file">` + `FileReader` | Read a file the player picks. To keep a player's image, upload it with `api.media` — see [Recipe: Player-Uploaded Images](./recipes/player-images.md) |
| `URL.createObjectURL` / `revokeObjectURL` | Generate a temporary in-memory URL for a `Blob` (e.g. preview before save) |
| `<canvas>` + `getContext("2d")` + `toDataURL` / `toBlob` | Resize, crop, or composite images before uploading |
| `<img>`, `<audio>`, `<video>` | Render `https:` URLs, `@asset:...` references, `data:`/`blob:` URLs |
| `<iframe>` | Embed pages hosted on `*.pages.dev`, `*.vercel.app`, `*.netlify.app` or `*.github.io` |
| `IntersectionObserver`, `ResizeObserver`, `matchMedia`, `requestAnimationFrame` | Standard layout / animation primitives |
| `crypto.randomUUID`, `crypto.subtle` | Hashing and ID generation for client-side state |
| `WebAudio` (`AudioContext`) | Lightweight audio synthesis or analysis |
| Pointer lock | First-person controls (`requestPointerLock`) |
| `new Worker(URL.createObjectURL(blob))` | Run heavy or untrusted code off the page. A Worker made from a Blob gets no network either |
| `eval`, `new Function` | Allowed |

---

## At-a-glance: the whole API

One table, scan once.

```
useYumina()
├── State reads
│   ├── variables, globalVariables
│   ├── worldName, worldId, worldCover, background, sessionId
│   ├── currentUser (account), user (persona-aware)
│   ├── mode, capabilities, language
│   ├── messages, hasEarlierMessages, isLoadingEarlier
│   ├── isStreaming, streamingContent, streamingReasoning
│   ├── pendingChoices, error, errorCode, sendFailureNonce, composerSendKey
│   ├── readOnly, greetingContent, canvasMode, speakerBubbles
│   ├── checkpoints
│   ├── entries, worldbooks, loreUiBindings
│   ├── firstMessageNumber, reasoningEffort, streaming
│   ├── replyRules, playerRegexRules, storyRoom, storyRoomOffer
│   └── selectedModel, userPlan, preferredProvider, balance
├── Game actions
│   ├── sendMessage(text, attachments?, { note }?)
│   ├── composeAssist({ text?, model?, onDelta? }) → Promise<string>
│   ├── pickChatImage() → Promise<image | null>
│   ├── setVariable(id, value)
│   ├── patchVariables(values) → Promise<void>
│   ├── executeAction(actionId)
│   ├── executeActionAndWait(actionId, params?) → Promise<{applied, variables, firedIds}>
│   ├── callAi(ai, input?) → Promise<{text, fields, fallback} | null>
│   ├── onAiOutput(channel?, cb) → unsubscribe
│   ├── setScene(scene, { events? })
│   ├── onStoryEvent(cb) → unsubscribe
│   ├── switchGreeting(index) → Promise<void>
│   ├── clearPendingChoices()
│   └── setComposerDraft(text)              // prefill, no send
├── Chat control
│   ├── editMessage(id, content, options?) → Promise<boolean>
│   ├── deleteMessage(id) → Promise<boolean>
│   ├── regenerateMessage(id)
│   ├── continueLastMessage({ note }?)
│   ├── stopGeneration()
│   ├── restartChat()
│   ├── swipeMessage(id, direction) → Promise
│   ├── loadEarlierMessages() → Promise<boolean>
│   ├── searchMessages(query, { before }?) → Promise<{hits, hasMore}>
│   ├── getReasoning(messageId, swipeIndex?) → Promise<string | null>
│   └── setGenerationPref({ reasoningEffort?, streaming? })
├── Sessions / branching
│   ├── revertToMessage(id) → Promise<void>
│   ├── branchFromMessage(id, { name }?) → Promise<string | null>
│   ├── getBranchContext() → Promise<BranchContext>
│   ├── createSession(worldId) → Promise<string>
│   ├── deleteSession(id) → Promise<void>
│   ├── listSessions(worldId) → Promise<Array>
│   └── renameSession(id, name) → Promise<boolean>
├── Checkpoints
│   ├── saveCheckpoint({ name }?) → Promise<Checkpoint | null>
│   ├── loadCheckpoints() → Promise<void>
│   ├── restoreCheckpoint(id) → Promise<void>
│   ├── renameCheckpoint(id, name) → Promise<boolean>
│   └── deleteCheckpoint(id) → Promise<void>
├── Audio
│   ├── playAudio(trackId, opts?)
│   ├── stopAudio(trackId?, fadeDuration?)
│   ├── pauseAudio(trackId)
│   ├── resumeAudio(trackId)
│   ├── onAudioEnded(cb) → unsubscribe
│   ├── setAudioVolume(type, volume)
│   └── getAudioVolume(type) → number
├── Voice
│   ├── tts.speak / prefetch / stop / onPlaybackFrame / lipSync / setSpeakerVoice / setPrefs / preview, ttsState
│   ├── voice.prepare / record / listen / stop / cancel / setPrefs, voiceInputState
│   └── realtimeVoice.getConfig / finish / prepare / start / interrupt / stop / setMuted / updateContext /
│       updateInstructions / reactToScene / cancelSceneReaction / resolveTool /
│       setSpatial / onEvent
├── Floating window, camera, scene video
│   ├── hostWindow.float / dock, hostWindowState
│   ├── camera.start / stop / onFrame
│   └── realtimeVideo.setSlot / start / release / skip / rewind / retake / setStyle / direct / setMuted /
│       openWindow / stop / onEvent
├── UI / navigation
│   ├── toggleImmersive(), exitFullscreen(), isFullscreen(), backToYumina()
│   ├── playSettings, openPlaySettings(), openPlaySetting(id), openCardSettings()
│   ├── openPersonaManager(), getPersonaProfile(), pickPersonaProfile() → Promise
│   ├── openModelPicker(options?), openSessionManager(), sharePlaythrough()
│   ├── openSupport() → Promise<{opened, reason}>, openCreditTopUp()
│   ├── fetchAsset(ref) → Promise<{ok, bytes?, contentType?, error?}>
│   ├── copyToClipboard(text)
│   ├── saveFile(name, data) → Promise<{saved}>
│   ├── navigate(path)
│   └── showToast(message, type?)
├── Storage
│   ├── storage.get(key) → Promise<string | null>
│   ├── storage.set(key, value) → Promise<void>
│   └── storage.remove(key) → Promise<void>
├── Cloud session JSON
│   ├── sessionStorage.get(key) → Promise<{value, version, exists}>
│   ├── sessionStorage.set(key, value, {expectedVersion}) → Promise<{value, version, exists}>
│   └── sessionStorage.remove(key, {expectedVersion}) → Promise<{value, version, exists}>
├── Leaderboards
│   ├── leaderboard.submit(board, score, {details?, order?}) → Promise<{ok, best, rank, total, improved, order} | {ok: false, reason}>
│   ├── leaderboard.get(board, {range?, limit?}) → Promise<{ok, order, total, entries, me, canModerate} | {ok: false, reason}>
│   ├── leaderboard.remove(board, playerId) → Promise<{ok, removed} | {ok: false, reason}>
│   └── leaderboard.reset(board) → Promise<{ok, removed} | {ok: false, reason}>
├── Player-made works
│   └── works.list / get / save / remove / like / report
├── Multiplayer rooms
│   ├── room.join / leave / onFrame / act / sendCommand / send / sendInput
│   ├── room.realtime(file, game), room.voice(action, value?)
│   └── room.invite / pendingTable / pendingHost / listTables / setPublic
├── Session images
│   ├── media.list(offset?) → Promise<{items, hasMore, uploadsEnabled}>
│   ├── media.pick(options?) → Promise<{mediaId, entryId} | null>
│   ├── media.upload(file, options?) → Promise<{mediaId, entryId}>
│   └── media.remove(entryId, version) → Promise<{removed}>
├── Card pictures
│   ├── images.generate({subject?, look?, scene?, drawId?, style?, shot?, background?, reference?}) → Promise<{ok, url?, reason?, error?, charged?, freeLeft?, price?}>
│   ├── images.cancel(drawId) → Promise<boolean>
│   └── illustrateMessage(messageId, {note?, fine?, focus?, prompt?}) → Promise<boolean>
├── Lorebook
│   ├── entries (ReadonlyArray<SandboxEntry>)  // sorted by position, enabled only
│   ├── worldbooks
│   └── getEntry(name) → SandboxEntry | null
├── AI
│   ├── ai.complete({ messages, onDelta?, model?, maxTokens?, temperature?, context?, worldbookIds?, includeLorebook?, responseFormat? }) → Promise<string>
│   │    // includeLorebook: true | "all" | "matched" — auto-inject world lore
│   ├── ai.decide({ state, questions }) → Promise<{ answers }>
│   └── ai.context({ actor, model?, recentMessages? }) → Promise<{ instructions, receipt }>
├── Context injection
│   └── injectContext(message, { role? })
├── Model picker
│   ├── setModel(modelId), setPreferredProvider(provider) → Promise
│   ├── getModels(provider?) → Promise<{ models, pinnedModels, recentlyUsed }>
│   ├── pinModel(id), unpinModel(id) → Promise<{ pinnedModels, accepted }>
│   └── modelFallback
├── Assets
│   └── resolveAssetUrl(ref) → string
└── Markdown
    └── renderMarkdown(text) → string   // safe HTML

Sandbox globals (no import)
├── React
├── useYumina, useAssetFont
├── Icons  (every Lucide icon)
├── Chat, MessageList, MessageInput, ChatCanvas (alias of Chat)
├── ModelTrigger, ModelPickerModal, SessionMemoryModal
├── LoreSlot, LoreButton, LoreSwitch, LoreGroup, LorePanel
├── RigCharacter, RoomParty
├── loadThree(), loadWorld(el, options)
└── Tailwind utility classes (CSS-level)

Behavior code (ctx)
└── vars, get, set, add, push, toast, say, callAi, random, event

Blocked / replaced
├── fetch(...) → blocked; use SDK methods / fetchAsset
├── localStorage / sessionStorage → write-through only; read with api.storage
├── window.location → synthetic + navigate
└── navigator.clipboard → copyToClipboard

Browser APIs that work as-is
├── <input type="file"> + FileReader      // then api.media.upload
├── <canvas>, URL.createObjectURL          // image processing
├── IntersectionObserver, ResizeObserver, matchMedia, rAF
├── crypto.randomUUID, crypto.subtle
└── WebAudio (AudioContext)
```

---

**Next**: the [Custom UI Guide](./custom-ui-deep.md) has worked examples, and the [Recipes](./recipes/scene-jumping.md) have complete builds to start from.
