---
title: "Custom UI (rootComponent)"
description: "The rootComponent of a world file: a set of React files that run in a sandbox and draw the interface, with the api they can call and the events they receive."
---

# Custom UI (rootComponent)

The `rootComponent` is a virtual filesystem of React/TSX files that run in a sandboxed iframe. It provides the world's visual layer and has full access to game state, chat control, session management, AI completions, and audio.

## rootComponent Schema

```json
{
  "rootComponent": {
    "id": "uuid",
    "name": "My World UI",
    "entryFile": "index.tsx",
    "files": {
      "index.tsx": "export default function App() { ... }",
      "bubble.tsx": "export default function Bubble({ content, role }) { ... }"
    },
    "updatedAt": "2024-01-01T00:00:00Z"
  }
}
```

## Asset loading

`rootComponent.assetLoading` is optional: `"automatic"` (the unchanged default when omitted) lets the host scan code, entries, audio and messages for preload/prefetch hints. Use `"on-demand"` for a full custom UI that loads only the assets needed by its current stage. It disables **all generic asset hints for that world**, including greeting/message images and audio; normal asset URLs and `api.fetchAsset()` still work. The UI must own loading readiness, visible errors, retry, and cancellation or disposal when a stage/session changes. Set `"automatic"` or remove the property to restore host hints. This does not disable playback or change the default for other worlds.

## Entry Point

`index.tsx` must export a default component:

```tsx
export default function App() {
  return <Chat />;
}
```

With custom message bubbles:

```tsx
import Bubble from "./bubble";

export default function App() {
  return <Chat renderBubble={Bubble} />;
}
```

Full app mode:

```tsx
export default function App() {
  var api = useYumina();
  
  return (
    <div style={ {display: "flex", flexDirection: "column", height: "100vh"} }>
      <header>HP: {api.variables.health}</header>
      <MessageList />
      <MessageInput />
    </div>
  );
}
```

## useYumina() — Complete API Reference

### State Reads

```typescript
interface SandboxedYuminaAPI {
  // Game state
  variables: Record<string, unknown>;
  globalVariables: Record<string, unknown>;
  
  // World info
  worldName: string;
  worldId: string;
  sessionId: string;
  
  // User identity
  currentUser: { id: string; name?: string; image?: string | null } | null;
  user: { name: string; avatar: string | null };  // Persona-aware
  
  // Chat state
  messages: SandboxMessage[];
  isStreaming: boolean;
  streamingContent: string;
  streamingReasoning: string;
  pendingChoices: string[];
  error: string | null;
  readOnly: boolean;
  
  // Lorebook
  entries: ReadonlyArray<SandboxEntry>;
  getEntry(name: string): SandboxEntry | null;
  
  // Session
  checkpoints: Array<{ id: string; name: string; messageCount: number; createdAt: string }>;
  greetingContent: string | null;
  mode: "session" | "guest-preview";
  capabilities: {
    canSendMessage: boolean;
    canPersistSession: boolean;
    canUseSessionApis: boolean;
    requiresAuth: boolean;
  };
  
  // UI state
  canvasMode: "chat" | "custom" | "fullscreen";
  selectedModel: string;
  userPlan: string;
  preferredProvider: "official" | "private";
  language: string;
  firstMessageNumber: number;        // the number of messages[0] in the whole chat; 1 = the opening
  reasoningEffort: string;           // the player's thinking level
  streaming: boolean;
  storyRoom: object | null;          // the story room when friends play this chat together
  // Audio volumes are not exposed as direct properties — read them via
  //   getAudioVolume("bgm"): number
  //   getAudioVolume("sfx"): number
}
```

### Chat Actions

```typescript
type ChatImageInput = { type: "image"; mimeType: string; name: string; data: string };
pickChatImage(): Promise<ChatImageInput | null>;
sendMessage(text: string, attachments?: ChatImageInput[]): void;
editMessage(messageId: string, content: string, options?: {
  swipeIndex?: number; playerNote?: string | null; regenerate?: boolean;
}): Promise<boolean>;
searchMessages(query: string, options?: { before?: number }): Promise<{ hits: Array<{
  id: string; role: string; createdAt: string; position: number; snippet: string;
  clippedStart: boolean; clippedEnd: boolean }>; hasMore: boolean }>;
getReasoning(messageId: string, swipeIndex?: number): Promise<string | null>;
setGenerationPref(prefs: { reasoningEffort?: string; streaming?: boolean }): void;
deleteMessage(messageId: string): Promise<boolean>;
regenerateMessage(messageId: string): void;
continueLastMessage(): void;
stopGeneration(): void;
restartChat(): void;
swipeMessage(messageId: string, direction: "left" | "right"): Promise<Record<string, unknown>>;
setComposerDraft(text: string): void;
clearPendingChoices(): void;
```

`pickChatImage()` opens the player's personal Assets picker, with folder browsing, search and uploads into the current folder. It returns one selected image as validated base64 input for `sendMessage`, or `null` when dismissed or unavailable (including guest previews and read-only sessions). Selection does not send a message. For example: `const image = await api.pickChatImage(); if (image) api.sendMessage("Describe this", [image]);`. The normal attachment limits and model checks still apply; sent images are copied into chat storage so later Assets changes do not alter saved history.

### Session Management

```typescript
revertToMessage(messageId: string): Promise<void>;
branchFromMessage(messageId: string, options?: { name?: string }): Promise<string | null>;
getBranchContext(): Promise<BranchContext>;
createSession(worldId: string): Promise<string>;
deleteSession(sessionId: string): Promise<void>;
listSessions(worldId: string): Promise<Array<Record<string, unknown>>>;
renameSession(sessionId: string, name: string): Promise<boolean>;
navigate(path: string): void;
```

### Checkpoints

```typescript
saveCheckpoint(options?: { name?: string }): Promise<{ id: string; name: string; messageCount: number; createdAt: string } | null>;
loadCheckpoints(): Promise<void>;
restoreCheckpoint(checkpointId: string): Promise<void>; // persist: "player" variables keep their current values
renameCheckpoint(checkpointId: string, name: string): Promise<boolean>;
deleteCheckpoint(checkpointId: string): Promise<void>;
```

### A second AI: `callAi`

An NPC, a judge, a shopkeeper or any other AI that is part of the game is declared on the card and called by name. The card holds its job, its model, what it sees, its answer fields and its fallback lines, so the creator can read and change them on the canvas. The code holds no prompt.

```typescript
callAi(
  ai: string,                                  // the AI's name or id
  input?: string | Record<string, unknown>,    // what the game hands it
): Promise<{
  text: string;                     // its words
  fields: Record<string, unknown>;  // its answer fields, already checked
  fallback: boolean;                // true when every try failed and a fallback line stood in
} | null>;                          // null: not in play, cooling down or busy, or the player has not said yes yet
```

A card's AIs ask once before they spend the player's mushies. Until the player says yes, `callAi` resolves `null` without running and Yumina shows them the question; after they answer yes, call again.

Declare the AI as a scenario with `host` and `station: { kind: "worker", trigger: { on: "ui" }, task, sees, output, onError }` (fields in [schema.md](./schema.md)). Numbers come back inside their `min` and `max`, and a choice is one of its `options`.

```tsx
const res = await api.callAi("Shopkeeper", { item: "lantern", offer: 40 });
if (res && res.fields.deal === "accept") api.setVariable("gold", api.variables.gold - res.fields.price);
```

### AI Completions

`ai.complete` is the raw call: the code writes the prompt and reads the answer itself. Use it only for what `callAi` does not do: text streamed into your own UI (`onDelta`), an image handed to the model, or a message list the code builds itself.


```typescript
ai.context(params: {
  actor: "voice" | "director";
  model?: string;
  recentMessages?: Array<{ role: "user" | "assistant"; content: string }>;
}): Promise<{ instructions: string; receipt: ActorContextReceipt }>;

ai.complete(params: {
  messages: Array<{
    role: string;
    content: string | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }>;
    attachments?: ChatImageInput[];
  }>;
  onDelta?: (text: string) => void;
  model?: string;
  maxTokens?: number;
  temperature?: number;
  context?: "session";
  responseFormat?:
    | { type: "json_object" }
    | { type: "json_schema"; json_schema: {
        name: string; strict: true; schema: Record<string, unknown>;
      } };
  includeLorebook?: boolean | "all" | "matched";
}): Promise<string>;
```

Make raw LLM calls with optional streaming and lorebook injection. Use for NPC generators, dynamic descriptions, hint systems, or any AI logic outside the main chat flow. Without `model` the call runs on the player's chosen model. `maxTokens` defaults to 2048 (at most 32768), `temperature` is 0 to 1.5. A player can have 100 side calls a minute and 10 streaming at once; the call rejects only when no text has arrived for 120 seconds.

`context: "session"` opts into the session's current/locked persona (excluding private notes), applicable enabled player prompts, player generation preferences and state-aware native lore assembly. Explicit `maxTokens`/`temperature` override player settings, then world settings, with an 8192-token output ceiling. In this mode, omitted lore selection means `"matched"`, scanning all supplied user messages; `false` excludes world lore and `"all"` bypasses keywords while retaining activation/condition gates. Macros and native prompt sections use saved state and the caller's history. Caller system instructions and the JSON protocol follow narrative preferences. Saved chat/summaries are not loaded, and responses do not apply effects or persist messages. Omitting `context` preserves raw behavior. See the [full completion contract](../creator/advanced/08-api-reference.md#context-session--shared-narrative-context) for limits.

`responseFormat` is optional; omitted calls and `json_object` retain their existing behavior. Strict `json_schema` currently works only through OpenRouter, including official and BYOK connections. Other adapters return HTTP 400 with `UNSUPPORTED_RESPONSE_FORMAT` before generation. The wrapper forbids extra fields, requires `strict: true`, a name matching `/^[A-Za-z0-9_-]{1,64}$/`, and a schema root with `type: "object"`. Use plain JSON; the full serialized format is bounded to 16,384 UTF-8 bytes, depth 16 (format root at zero), and 2,048 visited values. Its characters count toward prompt-size and affordability estimates. OpenRouter endpoint errors reject the call without silently stripping the schema. Validate returned data and the current legal state before applying state changes. See the [structured-output example](../creator/advanced/08-api-reference.md#optional-structured-output).

`ai.context` assembles current side-actor direction without generating a response. It requires an editable saved session and returns active actor/shared entries plus applicable user presets and an ID-only selection receipt. Supply only public witnessed messages (24 maximum, 4,000 characters each, 12,000 total) and the actual target model; the SDK does not choose a default model. Account persona and private variables are excluded. Instructions over 9,000 characters reject instead of truncating. Legacy `realtimeVoice.updateInstructions` replaces direction at a quiet boundary; balance calls keep initial instructions fixed and update witnessed context through `updateContext`. Call `getConfig()` to learn availability/funding; only `finishAcknowledged: true` offers durable `finish()` receipts. See the [API reference](../creator/advanced/08-api-reference.md).

User messages can include images through `attachments` in either API. Pass bare base64 in `data` (remove the `data:...;base64,` prefix); `sendMessage("", attachments)` sends images without text. A request accepts up to four PNG/JPEG/WebP/GIF images, 8 MB each and 16 MB total. For `ai.complete`, ordered `text`/`image_url` parts also work; image URLs must be data URLs or Yumina's public `/cdn/key/` URLs. Rendering an `<img>` or placing its URL in plain text does not send the image to the model. Use an image-capable model, handle failures and retain the draft. `supportsImages` is present only when capability is known; an omitted value does not establish support.

### Game Actions

```typescript
setVariable(id: string, value: unknown, options?: {
  scope?: string;
  targetUserId?: string;
}): void;
executeAction(actionId: string): void;
injectContext(message: string, options?: { role?: "system" | "user" }): void;
patchVariables(values: Record<string, unknown>): Promise<void>;
```

`patchVariables` saves a partial map of variable IDs in one session-state request and resolves after the server confirms the saved state. It shares the queue used by ordinary variable writes and rejects on save failure, timeout, a changed session, or a read-only/guest view. It has no scope or target-player options. Await it before starting an action that depends on the saved values, for example `await api.patchVariables({ "player-setup": setup }); api.sendMessage("Begin");`. Catch failures and preserve the form so the player can retry; a timeout does not prove the server discarded the write.

If newer state arrives while the request is pending, the host reconciles independent requested variables only when safe. It withholds stale confirmations after rewinds, restarts, or other replaced history; a server acknowledgment does not guarantee that its full snapshot replaces the current local state.

### Audio

```typescript
playAudio(trackId: string, opts?: {
  volume?: number;
  fadeDuration?: number;   // seconds
  chainTo?: string;
  maxDuration?: number;    // seconds
  duckBgm?: boolean;
  loop?: boolean;          // override the track's loop for this playback
}): void;
stopAudio(trackId?: string, fadeDuration?: number): void;  // fade in seconds; destroys the element
pauseAudio(trackId: string): void;   // pause in place, keep position
resumeAudio(trackId: string): void;  // resume a track paused with pauseAudio
onAudioEnded(cb: (trackId: string) => void): () => void;  // fires when a non-looping track ends; returns unsubscribe
setAudioVolume(type: "bgm" | "sfx", volume: number): void;
getAudioVolume(type: "bgm" | "sfx"): number;
```

### Storage (World-Scoped, Persistent)

```typescript
storage.get(key: string): Promise<string | null>;
storage.set(key: string, value: string): Promise<void>;
storage.remove(key: string): Promise<void>;
```

### Leaderboards (Card-Scoped, Shared)

```typescript
leaderboard.submit(board: string, score: number, opts?: { details?: unknown; order?: "desc" | "asc" }):
  Promise<{ ok: true; best: number; rank: number; total: number; improved: boolean; order: "desc" | "asc" } | { ok: false; reason: string }>;
leaderboard.get(board: string, opts?: { range?: "top" | "around" | "friends"; limit?: number }):
  Promise<{ ok: true; order: "desc" | "asc"; total: number;
            entries: { rank: number; name: string; image: string | null; score: number; details: unknown; me: boolean }[];
            me: { rank: number; score: number } | null } | { ok: false; reason: string }>;
```

The platform keeps each signed-in player's best score per board and ranks it; the card draws the board in its own style. All language versions of a card share boards. `order` is fixed by a board's first score. Guests get `reason: "sign-in"`. Limits: board name 1–40 chars, 20 boards per card, 30 submits/min per player, `details` ≤ 500 chars of JSON, `limit` ≤ 50.

### UI Controls

```typescript
toggleImmersive(): void;
openPersonaManager(): void;
getPersonaProfile(): Promise<{ name: string; appearance: string; personality: string; backstory: string; entries?: Array<{ title: string; content: string }> } | null>;
openSupport(): Promise<{ opened: boolean; reason?: "self" | "signed-out" | "unavailable" }>;
fetchAsset(ref: string): Promise<{ ok: boolean; bytes?: ArrayBuffer; contentType?: string; error?: string }>;
switchGreeting(index: number): void;
copyToClipboard(text: string): void;
showToast(message: string, type?: "success" | "error" | "info"): void;
resolveAssetUrl(ref: string): string;
renderMarkdown(text: string): string;
```

`getPersonaProfile()` explicitly imports a copy of the current session's selected persona, including custom entries and excluding private notes. It returns `null` for No persona and rejects on failure. Call it when the player chooses to import, let them review the result and save their copy per run. An already imported copy changes only when the card imports again; older hosts may omit `entries` or the method itself. These persona entries are separate from the world's lorebook `api.entries`.

### More of the API

These are covered in full in the [API reference](../creator/advanced/08-api-reference.md):

| Namespace | What it is for |
|-----------|----------------|
| `room` | Multiplayer: rules tables and live rooms, invites, public rooms, voice between players |
| `works` | The card's own gallery of things players make and share |
| `images` | Pictures the card asks Yumina to draw |
| `tts`, `voice`, `realtimeVoice` | Reading replies aloud, voice input, live voice |
| `camera` | The player's face as numbers, to drive a live character |
| `hostWindow` | Move the card into a floating window |
| `realtimeVideo` | Scene video over a part of the interface |
| `media`, `sessionStorage` | Player images and cloud JSON for one session |
| `playSettings`, `openPlaySettings()`, `openCardSettings()` | Open Yumina's settings from the card |

### Model Selection

```typescript
setModel(modelId: string): void;
getModels(): Promise<{
  models: Array<{ id: string; name: string; provider: string; contextLength: number; supportsImages?: boolean }>;
  pinnedModels: string[];
  recentlyUsed: string[];
}>;
pinModel(modelId: string): void;
unpinModel(modelId: string): void;
setPreferredProvider(provider: "official" | "private"): Promise<{
  ok: boolean;
  provider?: string;
  error?: string;
}>;
```

## Built-In Components

Available as globals — no imports needed. Import statements are silently stripped at compile time, so both styles work, but the components are injected into scope automatically:

```tsx
// These are already in scope — just use them directly:
// Chat, MessageList, MessageInput, ChatCanvas,
// ModelPickerModal, ModelTrigger, SessionMemoryModal, useAssetFont, Icons,
// LoreSlot, LoreButton, LorePanel, LoreGroup, LoreSwitch,
// RigCharacter, RoomParty, loadThree, loadWorld

// Import statements are harmless (stripped at compile time) but unnecessary:
// import { Chat } from "yumina/Chat";  ← works but not needed
```

### Chat Props

```typescript
interface ChatProps {
  renderBubble?: (props: BubbleProps) => React.ReactNode;
  className?: string;
  children?: React.ReactNode;         // above the message list
  aboveInput?: React.ReactNode;       // between the message list and the input box
  appearance?: "reader" | "creator";  // the player's reading colours, or your own
  design?: object;                    // the message look from the visual editor
  fontMap?: Record<string, string>;
}
```

`<MessageList>` also takes `design` and `fontMap`.

`design` is `{ messageStyle?, rules? }`, the message layer a chat part has in the visual editor. Its 特殊写法 rules work in code too. For example, options as buttons under each reply, left out when the reply is copied:

```tsx
<Chat
  appearance="reader"
  design={{ rules: [{ id: "choices", name: "选项块（标题|行动）", match: { kind: "wrap", open: "<choices>", close: "</choices>" }, show: "choices", options: { block: true } }] }}
/>
```

The AI ends its reply with a `<choices>` block, one `title|text` per line; the button shows the title and sends the text. A rule in code does not teach the AI the format the way the visual editor does, so say it in an always-sent entry.

### BubbleProps

```typescript
interface BubbleProps {
  contentHtml: string;
  content: string;
  rawContent: string;
  role: "user" | "assistant" | "system";
  messageIndex: number;
  isStreaming: boolean;
  stateSnapshot: Record<string, unknown> | null;
  variables: Record<string, unknown>;
  renderMarkdown: (text: string) => string;
}
```

### SandboxMessage

```typescript
interface SandboxMessage {
  id: string;
  sessionId: string;
  role: "user" | "assistant" | "system";
  content: string;
  status?: "complete" | "streaming" | "failed";
  errorMessage?: string | null;
  stateChanges?: Record<string, unknown> | null;
  stateSnapshot?: Record<string, unknown> | null;
  swipes?: Array<{ content?: string; rawContent?: string; createdAt: string; model?: string;
    tokenCount?: number; creditCost?: number; creditBalanceAfter?: number;
    refusal?: boolean; cut?: "length" | "filter"; thought?: boolean }>;
  activeSwipeIndex?: number;
  model?: string | null;
  tokenCount?: number | null;
  generationTimeMs?: number | null;
  creditCost?: number | null;
  creditBalanceAfter?: number | null;
  modelFallback?: { requestedModel: string; reason: string; automatic: boolean } | null;
  playerNote?: string | null;
  contributions?: Array<{ userId: string; name: string; text: string; roleId?: string; roleName?: string }> | null;
  turnImage?: { status: "drawing" | "cancelled" | "failed"; reason?: string } | null;
  compacted?: boolean;
  attachments?: Array<{ type: string; mimeType: string; name: string; url: string }> | null;
  createdAt: string;
}
```

### SandboxEntry

```typescript
interface SandboxEntry {
  id: string;
  name: string;
  content: string;
  keywords: string[];
  position: number;
  section: "system-presets" | "examples" | "chat-history" | "post-history";
  enabled: boolean;
  role: string;
  tags?: string[];
  worldbookId?: string;
  folderId?: string;
  audience?: "ai" | "player" | "both";
  conditions?: Condition[];
  conditionLogic?: "all" | "any";
  portrait?: string | null;
  portraitVideo?: { idle: string | null; speaking: string | null } | null;
  portraitLive?: string | null;
}
```

## Global API (Non-React)

```js
window.yumina              // Same API as useYumina()
window.yumina.onChange(cb)  // Subscribe to state changes, returns unsubscribe fn
window.yumina.offChange(cb) // Unsubscribe
// Also dispatches "yumina:statechange" event on window
```

## Sandbox Environment

React is available globally (no import needed). Use `React.useState`, `React.useEffect`, etc.

### Restrictions

The card runs in a cross-origin iframe with `sandbox="allow-scripts allow-forms allow-pointer-lock"` and no `allow-same-origin`. Its content security policy has `connect-src 'none'`, `form-action 'none'` and `worker-src blob:`.

- No `fetch` / `XMLHttpRequest` / WebSocket of its own
- No direct `localStorage` / `sessionStorage` (use `storage.*` API instead)
- No `window.location` manipulation (use `navigate()`)
- No `window.parent` access
- No cookie access
- `eval` and `new Function` are allowed
- A Worker made from a Blob (`new Worker(URL.createObjectURL(blob))`) is allowed; it has no network either

### Compatibility Shims

Old world code without the SDK can still use:

- `fetch('/api/*')` → resolves with an empty response that carries no data (use the SDK methods)
- `localStorage` / `sessionStorage` → writes are saved per world through the parent; `getItem` sees only values written since the page loaded (read saved values with `storage.get`)
- `navigator.clipboard.writeText()` → proxied
- `window.location` → synthetic object

### Styling

Tailwind CSS is fully available in the sandbox — use any utility classes (`flex`, `gap-4`, `text-white`, `bg-[#1a1a2e]`, etc.). Inline styles also work:

```tsx
// Tailwind classes (preferred)
<div className="flex flex-col gap-4 p-4 bg-[#1a1a2e] text-[#e0e0e0] font-serif">

// Inline styles (also fine)
var style = {
  background: "#1a1a2e",
  color: "#e0e0e0",
  fontFamily: '"Noto Serif SC", serif',
  padding: "16px",
};
```

### Multi-File Structure

```tsx
// index.tsx
import StatusPanel from "./status-panel";
import MapView from "./map-view";

export default function App() {
  return (
    <>
      <StatusPanel />
      <Chat />
      <MapView />
    </>
  );
}
```
