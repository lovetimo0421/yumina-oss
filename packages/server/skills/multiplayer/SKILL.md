---
name: multiplayer
description: Let friends play one card together (联机). Two modes. 标准 (mode "story", 一起讲故事) - the card's AI narrates merged rounds, optional roles, no code. 自定义 (mode "rules") - the card's own code runs the game, any kind of game - a rules file the server judges for turn-based play (cards, board, bluffing, voting, dice; empty seats can be AI), and/or a live room (实时房间) for realtime play (racing, shooting, action, physics, party games) that Yumina's server runs from the card's realtime rules file, every player's screen answering their own keys at once. Use when the creator wants a card friends can play together, a party game, a board/card game table, PvP, a realtime/action game online, roles for several players, a rules file, AI seats, check_rules, or asks what multiplayer can and can't do.
---

# Skill: Multiplayer (联机)

A card is single-player until its author turns multiplayer on (the 联机 chip under the card's cover on the board, which adds a 联机 block there, or the card settings). Off, the card shows no multiplayer entry anywhere. On, the card page says 联机 · 2–6 人 in its stats line (with how many rooms are open, when any are) and has a 联机 tab: the one place to open a room or find one (开房间, friends playing, public rooms, quick join). A friend already playing also shows as a 好友在玩 · 加入 button beside Play. Inside the game there is only the room the player is in: on a 标准 card, 联机 in the game's menu opens this chat's room (or its invite sheet). A 自定义 card names its game file in the setting (`rulesFile` for turn-based, `realtimeFile` for realtime) and the platform runs the room over the card: who is in, AI seats, invite, public, the host's 开始, who won, 再来一局 (and 开房间, for a player who pressed Play without one). The card draws only the game. (A card whose code opens rooms itself, `api.room.join`, keeps a lobby of its own instead, for a lobby the platform's cannot be.) Friends join by invite (friends list, link or short code). Nobody can wander in, except into a room its host listed as public: a story room, a rules table or a live room alike.

Players see one word for all of it: **房间** (room). A story room, a rules table and a live room are each a 房间 in everything the player reads, the card's own lobby included (开房间, 房间码, 公开房间; never 桌 / table). `rules table`, `pendingTable()` and `listTables()` are names in the code only.

The creator sees two modes in the Studio (card settings, 联机):

| Studio | `mode` | What runs the game | Code |
|---|---|---|---|
| **标准** | `"story"` | the card's AI narrator; every player's action is merged into one round | none |
| **自定义** | `"rules"` | the card's own rules: a **rules file** (turn-based, judged on the server) or a **realtime rules file** (the server steps it many times a second); the platform runs the room, the card draws the game | the rules + the game screen |

The setting is `update_settings({ multiplayer: {...} })`:

```json
{ "enabled": true, "mode": "story", "minSeats": 2, "maxSeats": 6,
  "roles": [{ "name": "骑士", "entryId": "knight", "note": "守城门的人" }], "rolesRequired": false }
{ "enabled": true, "mode": "rules", "minSeats": 2, "maxSeats": 4, "rulesFile": "rules.js",
  "ai": { "names": ["老崩", "素梨"], "model": "<catalog model id>" } }
{ "enabled": true, "mode": "rules", "minSeats": 2, "maxSeats": 6, "realtimeFile": "game.ts",
  "ai": { "names": ["小红", "阿黄"] } }
```

The second is a turn-based game, the third a realtime one. A card names one game file: `rulesFile` or `realtimeFile` (pass the other as null to switch). `"rules"` is only the internal key of 自定义, for both kinds. Talking to the creator, always use the Studio names (标准 / 自定义, "Standard" / "Custom"), never "rules mode". Custom mode is refused until the file exists (and a realtime file must export `step`), so write the game first, `check_rules` it, and turn it on last. (A card whose interface opens its own rooms with `api.room.join` is also accepted without a game file.)

- Seats: 2 to 12; default 2 to 6. That range is what the card page shows. A live room itself takes up to 16 people, so a realtime card's own lobby should stop at its `maxSeats` (keep the two in step). `minSeats` is what a story room waits for, but its host can start anyway with fewer: the AI then plays the roles nobody took. Only the keys you pass change; `multiplayer: null` turns it off and keeps the rest.
- Who pays is the host's choice per room: the host treats (pays every AI call), or the room splits each story round equally among the players who acted in it (public rooms default to split). A rules table has the same choice (the host's own controls on the platform; card code cannot switch it or agree for anyone). Adult cards: every player must be 18+ with their birth year on file.
- (Story rooms) A story room lives as long as its host: the host leaving, or being gone over 2 minutes, closes it. On a published card, players can open public rooms that anyone can join from the card page's 联机 tab. These are platform features; the card does nothing for them.
- Ask the creator before turning it on; never turn it on as a side effect of other work.

## Which mode, which engine

| The card is... | Studio mode | Engine |
|---|---|---|
| A story, adventure, RP, TRPG-style scene: the AI is the narrator / GM | 标准 | story room, no code |
| A turn-based game with exact rules a computer can judge: cards, board, bluffing, voting, dice, werewolf | 自定义 | rules file (server judges, hidden info safe, AI seats) |
| A realtime game: moving, aiming, racing, shooting, physics, rhythm, anything that updates many times a second | 自定义 | live room + realtime rules file (the server runs it) |
| A turn-based game that also needs realtime bits (a reaction mini-game) | 自定义 | both: the table for the turns, a live room for the realtime part |

One question tells a turn-based game from a realtime one: do things in the game keep moving by themselves while nobody is pressing anything (a ball, a bullet, a car, a countdown you race against)? Yes: realtime. No, the game waits for someone to act: turn-based. Ask the creator in those words when it is not obvious (「游戏里的东西会不会不等人操作、自己一直在动？」).

Story mode needs no game code. A card without a character sheet works as it is; a card where the player builds a character or has their own stats needs its sheet marked per player and a few interface checks (「把单人卡改成联机」 below). Custom mode needs the game written in the card's interface. If the creator wants an AI narrator on top of a game, build the game; the rules file can ask the AI for lines everyone sees (`ai` requests, billed like the table); `api.callAi` (tsx skill) only gives the pressing player a line of their own, on their own bill.

### What the platform does, what the card does (自定义)

With `rulesFile` or `realtimeFile` set and no room code in the card (no `api.room.join`), a player who presses Play gets the platform's room over the card, the same on every such card:

- Before a room: 开房间, for a player who pressed Play without a room. Finding other rooms is the card page's 联机 tab; joining from there, an invite, 好友在玩 · 加入, a "your turn" notice or 自己测 go straight into the room.
- In the room: who is in (people and AI seats), 加一个 AI and removing one (the host), 邀请 (the invite sheet: friends, link, code), 公开房间 (the host lists it), 开始 (the host, once there are `minSeats`), 离开. A turn-based room also has the host's spending prompts and who pays.
- During the game: only a small pill in the corner (the room code, how many, invite). The card has the whole screen.
- At the end: who won (from the result's `winners` / `winner` seat ids, and `scores` keyed by seat id when there are any), 再来一局 for the host, 离开. It sits along the bottom, so the card's own end screen stays visible above it.

The card does only the game: draw it and send what the player does. It never joins, lists, invites or starts anything, and needs no lobby, menu button or end screen of its own. 联机 in the game's top menu shows the platform's room again.

A card whose code opens rooms itself (`api.room.join`) keeps doing everything itself; the platform stays out of its way. Use that only when the creator wants a lobby the platform's cannot be (teams, a map vote before the start, a Steam-style room browser): see "A lobby of the card's own" at the end of each section.

## 标准: story mode (一起讲故事)

How a round works: the host's session is shared. Every player types what they do; the actions wait in a round strip until everyone is ready, the merge window runs out (auto) or the host presses send (host mode). Then they reach the AI as ONE user turn, one line per action, oldest first:

```
[Mira · 骑士]: I hold the gate and shout for the others.
[Tao]: I slip around the back of the inn.
```

`Name · Role` when that player holds a role, `Name` when not. The first round of a room, and the first round after someone joins, leaves or changes role, also carries one roster line naming every player and the role they hold. The reply streams to everyone. Variables, behaviors and the interface run as in a single-player session, on the host's session.

A card with its own interface keeps it: every player sees it, and it runs on the host's session. The card's own input works for everyone: `api.sendMessage(text)` joins the round as that player's action. Every player's presses on the interface (`api.setVariable`, actions) change the shared game and every screen follows; a clock (`every N seconds` behaviors) runs for the host only. The platform shows the round in a thin strip above the interface, so the card needs no round UI of its own. `api.room.invite()` (no roomId, from a click) opens this chat's invite sheet.

To show the party inside a card's own interface, drop in `<RoomParty />` (see the tsx skill): it draws every player's picture and role and rings whoever acted, and renders nothing outside a room. For anything it does not cover, read `api.storyRoom` yourself; it is the room, or null outside one:
- `people[userId]` = `{ name, image, roleName }`; `image` is the role's picture (else the player's avatar, else null).
- `meId`, `isHost`; `actedIds` (acted this round, in order), `typingAt[userId]` (epoch ms of their last keystroke).
- `round.status` = `idle | counting | held | writing | failed | waiting`; `round.dueAt` (epoch ms) while counting, with `round.windowMs`.
- `talk`: the players-only lines, oldest first (the AI never sees them).

```tsx
const room = api.storyRoom;
{room && Object.entries(room.people).map(([id, p]) => (
  <div key={id} className={room.actedIds.includes(id) ? "ring-2 ring-amber-400" : ""}>
    {p.image ? <img src={p.image} /> : <span>{p.name[0]}</span>}
    <span>{p.roleName ?? p.name}</span>
  </div>
))}
```

Roles (optional): `roles` are the parts a joiner can pick. `entryId` links a character entry, so the AI knows that character is now a person. `image` (`@asset:` ref or picture URL) is the role's picture on the join page and in the party; a linked character's portrait is used when it has none. Give every role a picture when the card has art for it: players pick roles by their pictures. Passing `roles` again keeps each existing role's id and picture (matched by id, linked entry, or name) unless you pass `image` (null clears it). `rolesRequired: true` makes joiners pick a free role (a table then fills at the number of roles). Without roles, everyone plays themselves.

Writing entries for several players:
- Address the players by the names in the `[Name]` lines; never assume one {{user}}. {{user}} is the host.
- Tell the narrator (a system-presets entry) to answer every line of the round, give each player a beat, keep scenes together unless players split up, and never act or speak for a character a player holds.
- A role's character entry describes the character (look, ties, what they know), not how the AI should play them.
- Per-player state: mark the variable `perPlayer: true` (每个玩家各一份, below). Shared state (time, place, quests, NPCs) stays in ordinary variables.
- Keep replies a little longer than single-player, but cap them: several people wait on each one.

### 每个玩家各一份: per-player variables

`write_variable({ ..., perPlayer: true })` gives every player in the room their own value of that variable: a character sheet (name, class, hp, inventory, `character_created`). Playing alone it is an ordinary variable, so nothing changes for single-player.

- The host's value is the ordinary one. A friend's lives in their own seat.
- The interface reads and writes the viewer's own: `api.variables.hp` is your hp, `api.setVariable("hp", …)` changes yours. A friend can never change the host's or another friend's.
- The AI sees every player's value in the state block (`hp (per player): Mira=80 | 骑士 (Tao)=55`) and changes one with `[hp@Tao: -10]`; a plain `[hp: -10]` is the host's. The platform tells the AI this itself.
- Behaviors that read or change a per-player variable run once for each player, on that player's value: with "hp ≤ 0 → alive = false", whoever's hp hits 0 goes down. After a reply they run for the host and then every friend (a notice they raise starts with the player's name); a button press runs them only for whoever pressed it. Each player has their own cooldowns and fire counts, and a "player says …" trigger hears only that player's own lines. A shared variable they change (a death count) adds up across players. Behaviors that touch no per-player variable run once.
- `{{hp}}` in entries reads the host's value.
- Not secret: the card's code can read every seat. Hidden roles and secret hands need a custom-mode rules file.
- A formula variable cannot be per player.

What creators build with it: every player builds their own character on the card's creation screen; a party where each has their own hp, bag and gold; a multiplayer romance where the heroine's 好感度 is kept per player; split-party scenes where each player's location is their own; each player's own goal or quest step.

### 把单人卡改成联机: making a single-player card multiplayer

When the creator asks to make an existing card multiplayer, go through all of it:

1. Turn on story mode (`settings.multiplayer`: `{ enabled: true, mode: "story", minSeats: 2, maxSeats: 6 }`). Keep `minSeats` at 2 unless the story truly cannot start with fewer: a room below it waits until everyone present has acted.
2. Sort the variables: everything that describes one player goes `perPlayer: true` (their name, background, class, stats, inventory, relationships, the flag that says their character is made). The world stays shared.
3. The interface. `get_world` the files and check:
   - The input and the choice buttons stay on for a friend. `api.readOnly` is false for a friend playing in a room; never hide the input on `readOnly` plus anything room-related, and never gate it on `api.storyRoom.isHost`.
   - Character creation shows when the viewer's own sheet is empty (`!api.variables.character_created`), so every friend who joins gets the creation screen with a blank sheet. Its Begin sets their per-player variables, then `api.sendMessage(...)` a line introducing the character: that is their action for the round.
   - Things only the host can do, and that a friend's press must not need: switching the opening (`switchGreeting`), the card's own AIs (`api.callAi`), `api.sessionStorage` writes, pictures. A friend pressing them gets a short "only the host can do this" notice. Put them behind `api.storyRoom?.isHost !== false`.
   - A screen that shows "the player" (a stats panel, a portrait) shows the viewer's own values with no change. To list everyone's sheets (a party panel), the host's values are the ordinary ones and each friend's are in `api.variables.__players.seats[userId].v` (with `.name` and `.role`), keyed like `api.storyRoom.people`. Read it, never write it.
4. Lore: a system-presets entry telling the narrator several people may play, each with their own character, and to answer every line (see "Writing entries for several players").
5. Tell the creator how to test: a second account joins from the invite link. 自己测 (one account, two windows) covers custom rooms only.

## Custom mode, turn-based: the rules file (规则文件)

The game's rules live in one plain JS file among the interface files (e.g. `rules.js`). The game server (game-rt) runs it in a sandbox for every table: it is the only judge of what happened, every seat sees only its own `view`, and AI seats are played server-side by a model the host pays for.

### The rules file

```js
module.exports = {          // or: export default { ... }
  minSeats: 2, maxSeats: 4, // the file's own range; the card's setting narrows it

  setup(seats, opts, rng) { /* seats: [{ id, name, ai }] in seat order; opts from the host's start command */ return state; },
  turn(state)  { return { seats: ["<seat id>", ...], deadlineMs: 30000 }; /* or null = game over */ },
  legal(state, seat) { return ["keep", "swap"]; /* a list of moves, or any hint object */ },
  apply(state, seat, action, rng) { /* validate! */ return { state, events: [{ to: ["<seat id>"], name: "your-card", body: {...} }] }; /* or { error: "bad-move" } */ },
  timeout(state, seat, rng) { return "keep"; /* the move made for a seat whose deadline passed */ },
  view(state, seat) { /* what this seat may see; seat === null is a spectator */ return {...}; },
  result(state) { return { winners: ["<seat id>"], summary: "..." }; /* or null while playing */ },
  aiPrompt(view, seat) { return "How to play well, in a few lines"; },

  // Optional, for tables people drop in and out of:
  takeOver: true,             // a watcher may take an AI seat, or a seat whose person has been gone 2 minutes
  canTake(state, seat, who) { return true; },   // decides seat by seat instead of takeOver (who = { id, name })
  onSeat(state, change, rng) { return { state }; /* or null: nothing changes */ },
  onTimer(state, name, payload, rng) { return { state, events: [] }; },
  onAi(state, id, result, rng) { return { state }; },  // the answer to an `ai` request: { text } or { error }
};
```

Required: `setup`, `turn`, `apply`, `view`, `minSeats`, `maxSeats`. The rest is optional but expected: without `timeout()` a deadline plays a random move from `legal()`, which then has to be a list; without `result()` the end screen has no winners.

What `apply` (and `onSeat`, `onTimer`, `onAi`) may return: `{ state, events?, timers?, ai?, notify? }` or `{ error }`.
- `ai: [{ id: "night-3", prompt: "..." }]` (or `messages: [{ role, content }]`, optional `system`, `maxTokens` 16 to 8192 and at most what the model can write, default 1000) asks for a text: narration, a game master's lines, a summary. The server makes the call with the card's AI model (`multiplayer.ai.model`), billed to the host (or split, when the host picked splitting) and counted toward the table's spending limit, in line with the AI seats. The answer comes to `onAi(state, id, { text })`; when there is none it comes as `{ error }`: `spend-limit`, `no-payer` (a new host has not agreed to pay yet), `nobody-here` (everyone left), `rate-limited` (over 60 a minute per table), `too-many` (over 8 per result or 24 waiting), `prompt-too-long` (more than the model can read), `busy`, `timeout`, `no-onAi`. Always have a fallback line for an error; never let the game wait on the answer forever. Everything sent is at most 200,000 characters and must fit the model's context. These limits only stop a runaway; what a table spends is held by its spending limit. Only the rules on the server can start one: card code in the browser cannot spend the host's mushies.
- `notify: [{ seat, kind: "turn" | "mention", text }]` sends the person in that seat a notification, only if they are away (not at the table, or the tab hidden), at most once per table and kind every 10 minutes, `text` plain and cut at 140 characters. Players can turn these off ("Games" in notification settings). "Your turn" also goes out on its own: a person on turn who has been away a minute gets one, so most cards need `notify` only for mentions.
- `timers: { tick: 25000, ring: { ms: 5000, payload: { k: 1 } }, old: null }` sets (or restarts) named server timers, 200 ms to 1 h, at most 16; `null` clears one. When one is due the server calls `onTimer(state, name, payload)`. Timers keep running whatever else happens (a move, a chat line), pause while nobody is connected, and end with the game. Use them for anything on a clock that is not "this seat's move is due": a beat at a third of a discussion, a bell, a reveal.
- `turn()` may add `clock: "<string>"`: the deadline then stays the same for as long as `turn()` returns that string, however many moves (chat lines, a vote changed) seats on turn make. Without it, a seat that moves and is still on turn gets a fresh deadline. Use `clock` for a timed phase where people keep acting (talk, then vote): e.g. `clock: "talk-" + state.day`.
- `onSeat(state, change)` hears who comes and goes once the game has started: `change = { kind, seat, who, from? }`, `kind` one of `join` / `leave` (a watcher, `seat: null`), `offline` / `online` (a person's seat), `take` (a watcher took `seat`; `from` = who played it, null for an AI), `release` (gave it back to an AI), `kick`, `host` (`who` hosts now). `who` / `from` = `{ id, name }` with the person's player id. Keep names in the state up to date here (a taken AI seat is now that person).

Rules for the file:
- Pure: no timers, fetch, DOM, console or clock. State in, state out. `state` must be plain JSON (no functions, Maps, Dates, undefined in arrays), under 1 MB.
- Random only through the `rng` argument (setup, apply, timeout, onSeat, onTimer, onAi). `Math.random` is the same seeded stream, so a replay is identical.
- Each call has 250 ms and the sandbox 24 MB. A file is at most 256 KB.
- `apply` must validate everything: the seat, the phase, the move's shape. Anything a client can send will be sent. Return `{ error }` and leave the state as it was.
- `turn()` names who may move now: one seat for turn order, several for simultaneous moves (votes, sealed bids). Give `deadlineMs` whenever a person is on turn (1 s to 1 h), or a player who walks away stalls the table.
- Seat ids: a person's seat id is their player id on this card (`p` + 12 letters/digits, the same at every table of this card and in every language version, never their account id; it equals their `playerId` on the card's leaderboards), AI seats are `ai-1`, `ai-2`... A seat keeps its id when someone else takes it over. Never show ids; use the `name` from setup (and onSeat).
- Hidden information lives in `state` and only reaches a seat through `view(state, seat)`. Each seat's view holds its own secrets and the public facts, nothing else. Reveals (the showdown, the end of the game) are part of the view once they happen. `events` with `to` reach only those seats; events without `to` reach everyone, so never put secrets there.
- A person who is kicked mid-game keeps their seat as an AI seat, so every seat must be playable from `view` + `legal`.

### AI seats

For an AI seat on turn the server sends the model: the seat's `view`, `legal(state, seat)`, and `aiPrompt(view, seat)` (cut at 4000 characters). The model must reply with JSON only: `{"action": <move>}`. If `legal` returned a non-empty list, the action must be exactly one of its items. A move that fails (bad JSON, illegal, `apply` refused it, a timeout) falls back to `timeout()`, then to a random `legal()` move. An AI seat's view must stay under 24,000 characters and `legal` under 8,000.

Any number of AI seats may be on turn at once (a vote of nine bots is fine): the host's AI plays four at a time and the rest wait their turn in line, until their deadline. No need to stagger bots in the rules.

The host pays for AI seats and game-master calls, or, when the host switches the table to **split** (the platform's invite sheet), each call is shared evenly by everyone at the table: those who agreed pay their part from their own mushies, the host pays the rest (their own part, and the part of anyone who declined or could not cover it). AI seats write a short reply by default (300 tokens, a move); set `multiplayer.ai.maxTokens` (up to 8192) when the card's AI seats should also talk. Either way the table's total stays under its **spending limit**: 5,000 mushies per 24 hours by default, like a story room. At the limit AI seats stop calling the model and play `timeout()` moves when their deadline comes (at once on a turn without a deadline); the platform shows the host a one-tap "raise the limit". If the host leaves for over 2 minutes, the next person at the table hosts; AI seats again play `timeout()` moves until the new host agrees to pay. So `timeout()` should be a sensible move for an AI seat, not only for a person who walked away.

Write `aiPrompt` as the rules in a few lines, what the view's fields mean, and a sensible strategy. If `legal` is a hint object rather than a list, put the exact move shape in `aiPrompt` (e.g. `{"action":{"type":"play","cards":[0,2]}}`). AI seat names and the model come from `multiplayer.ai`.

### The card's interface (the table)

The platform has already put the player at the table. The card listens and acts:

```tsx
const api = useYumina();
const [table, setTable] = React.useState(null);
React.useEffect(() => api.room.onFrame((f) => {
  if (f.t === "snap") setTable(f.body);                 // the table as it is now (sent at once when the card subscribes)
  if (f.t === "event") onEvent(f.name, f.body);         // events from apply(): sounds, a reveal
}), []);
const v = table?.view;                                  // view(state, you); null before the start
const myTurn = !!table?.turn?.seats.includes(table.you);
<button disabled={!myTurn} onClick={() => api.room.act("keep")}>留着</button>
```

Draw the table from `view` (and `seats` for names, `turn` for whose move it is and `turn.deadlineAt` for a countdown); send moves with `api.room.act(move)`, which answers `{ ok: false, body: { reason } }` when `apply` refused it (show the reason as one short line). That is the whole interface: the platform draws the lobby, the AI seats, the start, who won and 再来一局 (the host's 再来一局 puts everyone still there back at the table and starts a new game, AI seats kept).

#### A lobby of the card's own (turn-based)

A table is a room `rules:<CODE>` on game-rt (CODE = 2 to 10 letters/digits the card makes up). The first person to join creates it and hosts; the host pays. A card that calls `api.room.join` itself does all of this:

```tsx
const api = useYumina();
const r = await api.room.join("rules:" + code);       // { ok, seatId, snap } or { ok: false, reason }
const off = api.room.onFrame((f) => {
  if (f.t === "snap") setTable(f.body);                // see below
  if (f.t === "event") onEvent(f.name, f.body);        // events from apply()
  if (f.t === "bye") leaveScreen(f.reason);            // e.g. "kicked"
  if (f.t === "status") showLink(f.state);              // a dropped connection: "reconnecting", then "open" and a fresh snap; "closed" only when it is over
});
await api.room.sendCommand("addAi", { name: "素梨" }); // host, before start
await api.room.sendCommand("removeAi", { seatId });    // host, before start
await api.room.sendCommand("start", { aiSeats: 0, opts: { target: 3 } }); // host: setup() runs
await api.room.sendCommand("again");                   // host, after the end: back to the lobby with who is still here
await api.room.act({ type: "play", cards: [0, 2] });   // same as sendCommand("act", { action })
await api.room.sendCommand("kick", { seatId });        // host (a seat, or a watcher's id)
await api.room.sendCommand("take", { seatId });        // a watcher takes a seat marked takeable
await api.room.sendCommand("release");                 // give my seat back to an AI
await api.room.sendCommand("sync");                    // ask for a fresh snapshot
api.room.invite({ roomId: "rules:" + code });          // the platform's invite sheet: friends, link, code (call it from a click)
const invited = await api.room.pendingTable();         // on load: the table code this player was invited to, read once, or null
const list = await api.room.listTables();               // { ok, tables: [{ code, hostName, hostImage, phase, seated, maxSeats, online, ai, watchers, joinable, you, live }] }
await api.room.setPublic(true);                        // host: list this table on the card page (tables start private); false takes it off
api.room.leave();
```

Every change sends each seat its own snapshot frame:

```
{ t: "snap", tick, body: { kind: "rules", phase: "lobby" | "play" | "over", you, me, host,
  seats: [{ id, name, ai, online, takeable? }], watchers: [{ id, name }],
  turn: { seats, deadlineAt } | null, view, result, aiPaused: null | "cap" | "payer",
  spend?: { spent, cap, accepted }, error? } }
```

- `you` is your seat id (null for a spectator); `me` is your player id on this card, the same whether you sit or watch. `takeable` marks, in a watcher's own snapshot, the seats they may `take`. `spend` is in the host's snapshot only. `view` is null in the lobby.
- Platform events: `{ t: "event", name: "$ai", body: { paused } }` and `{ t: "event", name: "$host", body: { host, from } }`; the rules' own event names can't start with `$`. A refused command answers `{ ok: false, reason }` (`not-your-turn`, `host-only`, `not-enough-seats`, `already-started`, or your `apply`'s `error`): show it as one short line.
- On load: `pendingTable()` returns a code (an invite, 好友在玩 · 加入, a code typed on the card page's 联机 tab) → join that table; else `pendingHost()` true → open a fresh table and show it with the invite button; else the card's menu, with a 联机 button opening the lobby (seats, add/remove AI, start, invite; public tables, open one, type a code). Draw the table from `view` and the end screen from `result`.
- Public tables start private. The host lists one from the invite sheet's switch or `api.room.setPublic(true)` (only the host, only on a published card, two listed tables per person; refusals `not-host`, `card-not-published`, `too-many-public-tables`). `listTables()` returns free seats first (`joinable`), then games in play (joining one watches it), `you` where the player sits. Call it when the lobby opens and on a refresh button; never poll or keep a table list on a leaderboard.
- Host commands for rules tables and live rooms alike: `sendCommand("friends", { open: true | false })` (好友可直接加入: the room shows under 好友在玩 for the host's friends; live rooms send `$friends` to everyone) and `sendCommand("close", {})` (ends it for everyone with `bye` reason `closed`; the code is free again). The card page's 联机 tab also lists the player's own open rooms.
- Before publishing, tables seat the creator, editors and listed testers. A code nobody uses creates an empty table with you as host: if it was a typo, leave and say there is no such table.

## Custom mode, realtime: the live room (实时房间)

Rules tables move on turns and timers (at most a few times a second). A game that moves continuously (tanks, racing, a shooter, a fighting game, a physics party game) uses a live room instead: `live:<CODE>`. The game is a **realtime rules file** of the card that Yumina's server runs 10 to 60 times a second; name it in `multiplayer.realtimeFile` and the platform runs the room around it. Every player's browser runs the same file a little ahead of the server on that player's own keys, so their own moves show at once whatever their ping, nobody's browser is the referee, and the game does not slow down when the host's tab is in the background. Nothing is deployed. The room works as soon as the code calls it (so you can build and test before turning anything on); turn on custom multiplayer when it works, so the card page says 联机. Accounts only, the same access check as the card (drafts: creator, editors, testers), 2 to 16 people per room.

### The realtime rules file

One file of the card (e.g. `game.ts`), a plain module. It may import other plain files of the card (`./map`, `./consts`), nothing from the interface. The server and every browser run it, so it must be pure: no DOM, no `api`, no timers, no `Date.now()`, nothing remembered outside `state`.

```ts
export const config = { tickRate: 60, smooth: ["x", "y"], angles: ["a"] };

export function setup({ players, options, random }) {            // once, when the host starts a game
  const p = {};
  players.forEach((pl, i) => { p[pl.id] = { x: 100 + i * 80, y: 100, a: 0, hp: 3, was: false, name: pl.name }; });
  return { p, shots: [], nextId: 1 };                              // the state: plain JSON
}

export function step(state, inputs, { dt, tick, random, players, options, emit }) {   // every step
  for (const id in state.p) {
    const me = state.p[id], inp = inputs[id];                      // what that player holds down ({} until they press)
    me.a += ((inp.right ? 1 : 0) - (inp.left ? 1 : 0)) * 3 * dt;
    if (inp.up) { me.x += Math.cos(me.a) * 200 * dt; me.y += Math.sin(me.a) * 200 * dt; }
    if (inp.fire && !me.was) state.shots.push({ id: state.nextId++, by: id, x: me.x, y: me.y, a: me.a, life: 90 });
    me.was = !!inp.fire;
  }
  for (const b of state.shots) { b.x += Math.cos(b.a) * 500 * dt; b.y += Math.sin(b.a) * 500 * dt; b.life--; }
  state.shots = state.shots.filter((b) => b.life > 0);
}

export function join(state, player) { state.p[player.id] = { x: 100, y: 100, a: 0, hp: 3, was: false, name: player.name }; }  // optional: came in mid-game
export function leave(state, player) { delete state.p[player.id]; }  // optional: left for good
export function result(state) { return null; }                       // optional: anything but null ends the game and is its result
                                                                      //   ({ winners: [ids] }, { scores: { id: n } } show on the platform's end screen)
export function bot(state, id, { tick }) {                           // optional: an AI seat's input now; without it the room has no AI seats
  const me = state.p[id];
  if (!me) return {};
  return { left: me.x > 400, right: me.x < 400, fire: tick % 30 === 0 };  // the same shape a player's rt.input sends
}
```

- `bot(state, id, ctx)` plays an AI seat (ids `"b1"`, `"b2"`…). The host's browser calls it about 20 times a second for each AI seat with the game as that browser sees it, and sends the answer as that seat's input; it only looks at `state` (a copy), never changes it. Make it play like a person with that seat's keys: aim at the nearest target, chase the ball, dodge what is close, with a little randomness from `ctx.random()` so it is not perfect. With `bot` exported the host gets 加一个 AI in the room; `check_rules` plays one AI seat with it and says when it throws or never moves.

- `state` is plain JSON and is everything the game remembers: the next id (`state.nextId++`), cooldowns, the round, the score. A variable outside it that changes (a counter, a Map, a cache of positions) makes every screen but the server's drift and jitter; `check_rules` catches it.
- `inputs[id]` is what that player's browser sent with `rt.input(...)`: what they hold down or aim at (`{ up: true, fire: true, aim: 1.2 }`), a small JSON object (1 KB at most). It is a held state, not an event: for "pressed once" compare with the step before (`inp.fire && !me.was`). A key tapped and released between two steps still counts as held for one step.
- Chance: `random()` from the context (`Math.random()` works too): the same numbers on the server and in every browser. Time: count steps (`tick`; `dt` is 1 / tickRate seconds). Players: `{ id, name, bot?, data? }`, ids `"p1"`…, AI seats `"b1"`….
- `config`: `tickRate` 10 to 60 (30 by default; 60 for action games). `smooth` names the number fields to draw smoothly between steps (positions), `angles` the same for angles in radians. Give things kept in lists a lasting `id` (shots, pickups) so each is followed from step to step.
- `emit(name, data)`: something that happens once (a hit, a pickup) for sound and effects. It reaches every browser's `rt.on("event")` once, from the server (a ping after the screen showed it). Keep lasting facts in the state.
- Limits: the state is 64 KB at most (every player is sent what changed, 30 times a second, 200 KB a second at most); a step is cut off at 60 ms, and a game that keeps using more than 250 ms of every second is stopped (`too-slow`). Every player's browser receives the whole state: a realtime game has no hidden hands (a turn-based rules file does).

### The interface

The platform opens the room, puts the player in it and starts the game; the card only plays it:

```tsx
import * as game from "./game";
const api = useYumina();
const rt = api.room.realtime("game.ts", game);          // the same handle on every render; rt.me is the player's id ("p1")

// Say what is held, draw every frame.
rt.input({ up: keys.w, left: keys.a, right: keys.d, fire: keys.space });   // on every change (or every frame)
function draw() {
  const s = rt.state();           // the game right now: the player's own moves already in it, movement smoothed
  if (s) paint(s, rt.me);
  requestAnimationFrame(draw);
}
rt.on("start", () => showGame());
rt.on("end", ({ result, reason, message }) => showResult(result));
rt.on("event", (name, data) => { if (name === "hit") sfx.hit(); });
```

- Draw from `rt.state()` (null before a game: draw an empty field, the platform's room covers it). Read the scoreboard and who is out from `rt.confirmed()`, the server's last word. Also `rt.running`, `rt.me`, `rt.players`, `rt.ping` (ms: show it), `rt.ended`.
- The card needs no lobby, start button, end screen or rematch: the platform's room does those, and its 再来一局 starts a new game with the same people and AI seats.
- Keys: listen on `window` (`keydown` / `keyup`) and send `rt.input` on every change; on phones draw touch buttons that do the same.
- Someone who enters the room mid-game gets the running game (and `join()` puts them in it). A dropped connection (a phone switching networks, the game server restarting for an update) is reconnected by the platform into the same seat and the game carries on from where it was; the card writes nothing for it. Someone who stays away 12 seconds (a minute after a server restart) is out: `leave()` runs. The host leaving does not stop the game. An empty room's game ends after 20 seconds.
- `start` fails with `only-host`, `no-such-file`, `compile-failed` (the message says where), `server-busy`. A game that ends without a result says why: `stopped`, `empty`, `too-slow`, `too-much-data`, `state-too-large`, `error` (with the message). Show the creator the message.
- Single player with the same file: call `game.setup(...)` and `game.step(...)` yourself on a fixed step (add up frame time, step every 1 / tickRate seconds), or simply open a room alone.
- `check_rules({ file: "game.ts" })` plays the file on the server's own sandbox for 20 seconds with players pressing the keys it reads (or `inputs: [{ up: true }, { left: true, fire: true }]`, `players`, `seconds`, `options`): what a step costs against the server's budget, the state's size, data per second, whether `step()` repeats exactly, numbers that became NaN, lists that grow without end. Run it after every change to the file.

### A lobby of the card's own (realtime)

A card that calls `api.room.join` itself runs its own room: the platform draws nothing over it. Then the card also starts the game (host: `rt.start({ options, bots: [{ name }] })`, which answers `{ ok: true }` or `{ ok: false, reason, message? }`, again for a rematch; `options` go to `setup()`), drives its AI seats (`rt.input(move, "b1")` from the host's browser, or export `bot` and the handle does it) and stops it (`rt.stop()`).

```tsx
const api = useYumina();
const r = await api.room.join("live:" + code);   // snap: { live: true, you, host, seats, kept, locked }
let me = r.snap.you, host = r.snap.host;           // ids like "p1"; never account ids
api.room.onFrame((f) => {
  if (f.t === "event" && f.name === "$msg") onMessage(f.body.from, f.body.data);
  if (f.t === "event" && f.name === "$host") host = f.body.host;  // the host left: maybe it's you now
  if (f.t === "presence") setSeats(f.seats);       // [{ seatId, name }] in joining order
  if (f.t === "status") showLink(f.state);         // "reconnecting" (same seat), "open", or "closed" (over for good)
});
api.room.send({ k: "in", move: 1, turn: 0 }, "host");  // to: omitted/"all" | "host" | seat id | [ids]
```

- The lobby is the card's: who is in (`presence`), the host's start button, AI players (their brains run in the host's browser). On load the same order as a table: `pendingTable()` → join `"live:" + code`; else `pendingHost()` → make a code, join, show the room; else the card's menu with its own 联机 button. `invite({ roomId: "live:" + code })` opens the invite sheet.
- Host leaving: whoever has been in longest hosts next (`$host`); a game the server runs goes on by itself. Host-only commands: `keep {data}` (32 KB, handed to later joiners and a new host as `kept`), `lock {locked}` (no new joiners; people who were in can come back), `remove {seatId}`, `host {seatId}`.
- Public live rooms start private. The host lists one from the invite sheet or `api.room.setPublic(true, "live:" + code)`; it shows in `listTables()` with `live: true` while open (not locked, fewer people than `maxSeats`). Refresh the list every few seconds while the card's online menu is open; each row joins `"live:" + t.code`. The host reports the phase with `sendCommand("phase", { phase: "play" | "lobby" })` (a server-run game says `play` by itself).
- `sendCommand("meta", { data: { name: "周五局", quick: true } })` (host, a JSON object ≤ 512 bytes) puts a title (`name`) and the card's own keys on the row as `meta`.
- `sendCommand("password", { password: "1234" })` (≤ 32 chars, `""` opens it again): the row has `password: true`; join with `api.room.join("live:" + code, { password })`. Refusals `password-required` and `wrong-password` can be retried; five wrong in a row get `password-wait` (a minute, doubling). People already in are not asked again; a player sent by an invite or 好友在玩 · 加入 is asked by the platform itself.
- Live rooms of every published language version share one list: join a row with `{ worldId: t.worldId }`.
- Quick match joins a listed waiting room (`phase: "lobby"`, `joinable`, no password) or opens one with `meta.quick`; "N people matching" sums `seated` over `meta.quick` rows in the lobby (hide it at 0). `listTables()` returns 40 rows by default, `listTables({ limit: 200 })` for a full browser that searches and filters on its side.
- Voice between the players: after joining, `api.room.voice("join", "live:" + code)` (same for a `rules:` table), then a mic button calling `api.room.voice("mic", true / false)`; events (`speaking`, `talk`, `transcript`…) arrive on `onFrame` as `{ t: "voice", kind, ... }`. Call it from a click (the browser asks for the microphone).

### Messages only: a room without a rules file

`api.room.send` and `$msg` pass JSON between the people in a room (a message is JSON, 48 KB at most; past 60 messages a second they are dropped). That carries things that are not a game stepped on a clock: a shared drawing board, a lobby chat, picking teams, a quiz buzzer. A realtime game run this way lives in the host's browser: the others' moves wait a round trip, the game slows when the host's tab is in the background, and the host's browser is the referee. Write realtime games as a realtime rules file.

## What multiplayer can't do (yet)

Know these before promising anything:
- More than 12 seats in the card's setting, or more than 16 people in one live room.
- Hidden information in a realtime game: every player's browser receives the whole state, so a hand or a fog of war can be read by someone who looks. Hidden information needs a rules file (turn-based).
- A game that keeps running with nobody in it, or a persistent shared world everyone drops into at any time (rooms end when everyone leaves; save progress with the card's own storage or leaderboards, tsx-social skill).
- Matchmaking strangers into a realtime game automatically.
- Server-side code other than a rules file or a realtime rules file: a card cannot deploy its own server, call the network from the server, or keep a game running after everyone left.
- Trying a 标准 (story) room alone: 自己测 is for 自定义 cards, on a computer. A story room needs a friend or a second account.

When the creator wants one of these, say so plainly, offer the closest thing that works (e.g. invite links instead of public listing, a rules table instead of a ranked live game), and if it is still not what they want, tell them they can ask the Yumina team for it on the community's 反馈建议 board (https://yumina.io/app/community/feedback). Only after you have checked: never send them there for something the card can already do.

## Workflow

1. 标准 (story): write or adjust the entries for several players, then `update_settings({ multiplayer: { enabled: true, mode: "story", ... } })`.
2. 自定义 with a rules file (turn-based):
   1. Write the rules file with `write_custom_ui` (path e.g. `rules.js`).
   2. `check_rules` (free): plays 200 random games in the server's sandbox and reports games finished, the longest game, errors with their phase, junk moves rejected, the rules' own moves `apply` refused, possible leaks (one seat's view showing another seat's hidden data) and the largest view / aiPrompt sizes. Fix every error and leak and run it again until it is clean.
   3. Build the table in the interface: `onFrame` + `act` (the section above). No lobby, no room code.
   4. `update_settings({ multiplayer: { enabled: true, mode: "rules", rulesFile: "rules.js", minSeats, maxSeats } })`. It is refused until the file exists.
3. Realtime game:
   1. Write the game as a realtime rules file with `write_custom_ui` (path e.g. `game.ts`: `config`, `setup`, `step`, `result`, and `bot` so the host can add AI players).
   2. `check_rules({ file: "game.ts" })` (free): fix every error and warning and run it again until it is clean.
   3. Build the game screen: `api.room.realtime("game.ts", game)`, `rt.input` on every key change, draw `rt.state()` every frame. No lobby, no room code.
   4. `update_settings({ multiplayer: { enabled: true, mode: "rules", realtimeFile: "game.ts", minSeats, maxSeats } })`.
4. Tell the creator to try a 自定义 game with 自己测 ("Test it yourself") in the 联机 block on the board, under the card's cover (on a phone the two windows are tabs, 1 号 / 2 号): the card opens twice side by side, window 2 joins the room window 1 opened as the creator's own second seat, so one person can play both sides (no second account). Then with a friend, and with AI seats. A 标准 room is tried with a friend or a second account. Until a 自定义 card has its game file, its 开房间 and 自己测 stay greyed out and the block offers the two kinds of game (回合制 / 实时), each with 让助手写 (a request to you) and 自己写 (a small working starter game the creator edits by hand: 抢 21 in `rules.js`, or 抢星星 in `game.ts`, plus its `index.tsx`; an existing `index.tsx` is kept as `index-old.tsx`). A creator who writes code by hand has 检查 in the code editor (the same check_rules) and the docs page /creator/advanced/card-code. The assistant's `playtest` plays the story alone; it cannot sit at a multiplayer table.

`check_rules` cannot judge whether the game is fun, whether the AI seats play well, or what a person may legitimately learn (a peek power, a partner's role): read each reported leak's key and view before changing the rules.
