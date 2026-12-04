---
name: multiplayer
description: Let friends play one card together (联机). Two modes. 标准 (mode "story", 一起讲故事) - the card's AI narrates merged rounds, optional roles, no code. 自定义 (mode "rules") - the card's own code runs the game, any kind of game - a rules file the server judges for turn-based play (cards, board, bluffing, voting, dice; empty seats can be AI), and/or a live room (实时房间) for realtime play (racing, shooting, action, physics, party games) run in the host's browser. Use when the creator wants a card friends can play together, a party game, a board/card game table, PvP, a realtime/action game online, roles for several players, a rules file, AI seats, check_rules, or asks what multiplayer can and can't do.
---

# Skill: Multiplayer (联机)

A card is single-player until its author turns multiplayer on (the 联机 chip under the card's cover on the board, which adds a 联机 block there, or the card settings). Off, the card shows no multiplayer entry anywhere. On, the card page shows a 联机 badge, a Multiplayer tab and a 和好友一起玩 button (开一个房间 / 开一桌 on the tab), and friends join by invite (friends list, link or short code). Nobody can wander in, except into a room its host listed as public: a story room, a rules table or a live room alike.

The creator sees two modes in the Studio (card settings, 联机):

| Studio | `mode` | What runs the game | Code |
|---|---|---|---|
| **标准** | `"story"` | the card's AI narrator; every player's action is merged into one round | none |
| **自定义** | `"rules"` | the card's own code: a **rules file** (turn-based, judged on the server) and/or a **live room** (realtime, run in the host's browser) | yours |

The setting is `update_settings({ multiplayer: {...} })`:

```json
{ "enabled": true, "mode": "story", "minSeats": 2, "maxSeats": 6,
  "roles": [{ "name": "骑士", "entryId": "knight", "note": "守城门的人" }], "rolesRequired": false }
{ "enabled": true, "mode": "rules", "minSeats": 2, "maxSeats": 4, "rulesFile": "rules.js",
  "ai": { "names": ["老崩", "素梨"], "model": "<catalog model id>" } }
{ "enabled": true, "mode": "rules", "minSeats": 2, "maxSeats": 6 }
```

The third is a realtime card: custom mode, no rules file, the interface opens a live room. `"rules"` is only the internal key of 自定义: a realtime card sets `mode: "rules"` with no `rulesFile`. Talking to the creator, always use the Studio names (标准 / 自定义, "Standard" / "Custom"), never "rules mode". Custom mode is refused until the card has its multiplayer code (a rules file, or interface code that calls `api.room.join`), so write the game first and turn it on last.

- Seats: 2 to 12; default 2 to 6. That range is what the card page shows. A live room itself takes up to 16 people, so a realtime card's own lobby should stop at its `maxSeats` (keep the two in step). `minSeats` is what a story room waits for, but its host can start anyway with fewer: the AI then plays the roles nobody took. Only the keys you pass change; `multiplayer: null` turns it off and keeps the rest.
- Who pays is the host's choice per room: the host treats (pays every AI call), or the room splits each story round equally among the players who acted in it (public rooms default to split). A rules table has the same choice (the host's own controls on the platform; card code cannot switch it or agree for anyone). Adult cards: every player must be 18+ with their birth year on file.
- (Story rooms) A story room lives as long as its host: the host leaving, or being gone over 2 minutes, closes it. On a published card, players can open public rooms that anyone can join from the card page. These are platform features; the card does nothing for them.
- Ask the creator before turning it on; never turn it on as a side effect of other work.

## Which mode, which engine

| The card is... | Studio mode | Engine |
|---|---|---|
| A story, adventure, RP, TRPG-style scene: the AI is the narrator / GM | 标准 | story room, no code |
| A turn-based game with exact rules a computer can judge: cards, board, bluffing, voting, dice, werewolf | 自定义 | rules file (server judges, hidden info safe, AI seats) |
| A realtime game: moving, aiming, racing, shooting, physics, rhythm, anything that updates many times a second | 自定义 | live room (host's browser runs it) |
| A turn-based game that also needs realtime bits (a reaction mini-game) | 自定义 | both: the table for the turns, a live room for the realtime part |

Story mode needs no code: the existing card works as it is, read by several people. Custom mode needs the game written in the card's interface. If the creator wants an AI narrator on top of a game, build the game; the rules file can ask the AI for lines (`ai` requests), and the interface can call `api.ai` for flavour.

When the player presses 和好友一起玩 (or 开一桌 on the Multiplayer tab) on a custom-mode card, the platform starts the card and `await api.room.pendingHost()` returns true once: open the card's multiplayer lobby and a new room straight away instead of the single-player menu. Check `pendingTable()` first: an invite (or a public table the player picked) wins.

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
- Per-player state: one `json` variable keyed by player name (`players.Mira.hp`), see the variables skill. Shared state stays in ordinary variables.
- Keep replies a little longer than single-player, but cap them: several people wait on each one.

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

A table is a room `rules:<CODE>` on game-rt (CODE = 2 to 10 letters/digits the card makes up). The first person to join creates it and is the host; the host pays.

```tsx
const api = useYumina();
const r = await api.room.join("rules:" + code);       // { ok, seatId, snap } or { ok: false, reason }
const off = api.room.onFrame((f) => {
  if (f.t === "snap") setTable(f.body);                // see below
  if (f.t === "event") onEvent(f.name, f.body);        // events from apply()
  if (f.t === "bye") leaveScreen(f.reason);            // e.g. "kicked"
});
await api.room.sendCommand("addAi", { name: "素梨" }); // host, before start
await api.room.sendCommand("removeAi", { seatId });    // host, before start
await api.room.sendCommand("start", { aiSeats: 0, opts: { target: 3 } }); // host: setup() runs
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

`you` is your seat id (null for a spectator, e.g. someone who joined after the start); `me` is your player id on this card, the same whether you sit or watch. `takeable` marks, in a watcher's own snapshot, the seats they may `take` now: draw a "take this seat" button on those. `watchers` lists who is watching. `spend` is in the host's snapshot only. Platform events arrive on `onFrame` as `{ t: "event", name: "$ai", body: { paused } }` and `{ t: "event", name: "$host", body: { host, from } }`; the rules' own event names can't start with `$`. `view` is `view(state, you)`; it is null in the lobby. `turn.deadlineAt` is an epoch ms for a countdown. A command answers `{ ok: false, reason }` on refusal (`not-your-turn`, `host-only`, `not-enough-seats`, `already-started`, or the `error` your `apply` returned): show the reason as one short line.

Build the lobby (seats, add/remove AI, start, an invite button), the table drawn from `view`, and the end screen from `result`. The invite link opens the card's page with the table code; when the friend presses Play, `pendingTable()` returns it: join that table instead of showing the lobby. The same happens when a player picks a public table on the card page's Multiplayer tab. When `pendingHost()` is true instead, open a new table (a fresh code) and show its lobby with the invite button.

Public tables: a table starts private (live rooms list the same way, below). The host lists it from the invite sheet's switch or with `api.room.setPublic(true)` (only the host, only on a published card, two listed tables per person; refusals: `not-host`, `card-not-published`, `too-many-public-tables`). Listed tables show on the card page with quick-join, and `api.room.listTables()` returns them for a lobby of the card's own: free seats first (`joinable`), then games in play (joining one watches it), `you` when the player already sits there. Never keep a table list on a leaderboard or poll anything to find tables: call `listTables()` when the lobby opens and on a refresh button.

Before publishing, a card's tables seat its creator, editors and the testers on its tester list, so a full game can be tried together. Joining with a code nobody uses creates an empty table with you as host: if that was a typo, leave and say there is no such table.

## Custom mode, realtime: the live room (实时房间)

Rules tables move on turns and timers (at most a few times a second). A game that moves continuously (tanks, racing, a shooter, a physics party game) uses a live room instead: `live:<CODE>`. The server only passes messages between the people in the room; the game runs in the host's browser, the same code the card already runs alone. Nothing is deployed and no rules file is needed. The room works as soon as the code calls it (so you can build and test before turning anything on); turn on custom multiplayer when it works, so the card page shows its 联机 badge, tab and 和好友一起玩. Accounts only, the same access check as the card (drafts: creator, editors, testers), 2 to 16 people per room.

```tsx
const api = useYumina();
const r = await api.room.join("live:" + code);   // snap: { live: true, you, host, seats, kept, locked }
let me = r.snap.you, host = r.snap.host;           // ids like "p1"; never account ids
api.room.onFrame((f) => {
  if (f.t === "event" && f.name === "$msg") onMessage(f.body.from, f.body.data);
  if (f.t === "event" && f.name === "$host") host = f.body.host;  // the host left: maybe it's you now
  if (f.t === "presence") setSeats(f.seats);       // [{ seatId, name }] in joining order
  if (f.t === "status" && f.state === "closed") showDisconnected();
});
api.room.send({ k: "in", move: 1, turn: 0 }, "host");  // to: omitted/"all" | "host" | seat id | [ids]
```

How to build it:
- The host runs the game loop (as in single player), takes the others' inputs from `$msg`, and sends the state about 15 to 30 times a second (`send(state)` to everyone). The others draw the latest state they received and send their own input to `"host"` when it changes. Don't send every animation frame: past 60 messages a second they are dropped. A message is JSON, at most 48 KB: send what changed, the full picture now and then.
- The lobby is the card's: who is in (`presence`), the host's start button, AI players (they run in the host's browser like any other code). `invite({ roomId: "live:" + code })` opens the invite sheet; the friend's `pendingTable()` returns the code. On load: `pendingTable()` → join `live:` + that code; else `pendingHost()` → make a code, join, show the lobby; else the single-player menu (with a 和好友一起玩 button of its own).
- The host leaving: whoever has been in longest becomes host (`$host` event). Keep what a new host needs to carry on with `sendCommand("keep", { data })` (host only, 32 KB, given to later joiners and a new host in `kept`), or have the new host start a fresh round. Host-only commands: `keep`, `lock` {locked} (no new joiners; people who were in can come back), `remove` {seatId}, `host` {seatId} (hand over).
- Public live rooms: a live room starts private. The host lists it from the invite sheet's switch (`invite({ roomId: "live:" + code })`) or with `api.room.setPublic(true, "live:" + code)`; it shows on the card page's Multiplayer tab and in `api.room.listTables()` with `live: true`, only while it is open (not locked, fewer people than the card's `maxSeats`). Put the public rooms in the card's own online menu: `listTables()` when it opens (and every few seconds while it is open), each row joining `"live:" + t.code`. The host tells the list whether a game is going: `sendCommand("phase", { phase: "play" })` when a match starts, `{ phase: "lobby" }` back in the lobby. A real lobby (Steam-style room browser):
  - Room name and mode on the list: the host sends `sendCommand("meta", { data: { name: "周五局", quick: true } })` (a JSON object ≤ 512 bytes). `name` is the room's title everywhere, the card page's Multiplayer tab included; other keys are the card's own (a mode, a map). Every row of `listTables()` carries it as `meta`.
  - Password rooms: the host sends `sendCommand("password", { password: "1234" })` (≤ 32 chars, `""` opens it again) and lists the room as usual; its row has `password: true` (the card page shows a lock and its quick join skips it). Ask for it, then `api.room.join("live:" + code, { password })`; a refusal (`password-required`, `wrong-password`) can be retried; five wrong in a row get `password-wait` (a minute, doubling each time), so say "too many tries, wait a bit". People already in the room aren't asked again. A player who picks a password room on the card page arrives through `pendingTable()` without the password: the join is refused with `password-required`, so ask then.
  - Private rooms: don't list them; friends join by code or invite.
  - Language versions: live rooms of every published language version of the card share one list. Join a row with its own version: `api.room.join("live:" + t.code, { worldId: t.worldId })`.
  - Quick match and "N people matching": the card's quick-match button joins a listed room that is waiting (`phase: "lobby"`, `joinable`, no password), or opens one listed with `meta.quick`; the count is `seated` summed over rows with `meta.quick` in `phase: "lobby"`. Hide the count at 0.
  - Many rooms: `listTables()` returns 40 rows by default; a lobby asks `listTables({ limit: 200 })` and searches and filters on its side. Lay it out for hundreds: a compact row of entries on top, the room list filling the rest of the screen and scrolling inside its own box (the page itself never grows), a sticky column header, a search box (room name, host, code), filters such as All / Waiting / Open now (waiting, a free seat, no password), and a "nothing matches, clear filters" line. Never render the list straight under big cards so the page grows with every room.
  - A finished lobby: three entries (quick match, create room with public / password / private, join by code) over that room list (name, lock, players, waiting or playing), refreshed every few seconds. The realtime card 「AI 坦克乱斗」 is built this way.
- Voice between the players: after joining, `api.room.voice("join", "live:" + code)` (same for a `rules:` table), then a mic button calling `api.room.voice("mic", true / false)`; events (`speaking`, `talk`, `transcript`…) arrive on `onFrame` as `{ t: "voice", kind, ... }`. Call it from a click (the browser asks for the microphone).
- The host's browser is trusted: fine for friends and party games, not for ranked play with prizes. A leaderboard score from a live game is the submitting player's own word.

## What multiplayer can't do (yet)

Know these before promising anything:
- More than 12 seats in the card's setting, or more than 16 people in one live room.
- Cheat-proof realtime play: a live room trusts the host's browser. Ranked play with prizes needs a rules file (turn-based) instead.
- A game that keeps running with nobody in it, or a persistent shared world everyone drops into at any time (rooms end when everyone leaves; save progress with the card's own storage or leaderboards).
- Matchmaking strangers into a realtime game automatically.
- Server-side code other than a rules file: a card cannot deploy its own server.
- Trying a 标准 (story) room alone: 自己测 is for 自定义 cards, on a computer. A story room needs a friend or a second account.

When the creator wants one of these, say so plainly, offer the closest thing that works (e.g. invite links instead of public listing, a rules table instead of a ranked live game), and if it is still not what they want, tell them they can ask the Yumina team for it on the community's 反馈建议 board (https://yumina.io/app/community/feedback). Only after you have checked: never send them there for something the card can already do.

## Workflow

1. 标准 (story): write or adjust the entries for several players, then `update_settings({ multiplayer: { enabled: true, mode: "story", ... } })`.
2. 自定义 with a rules file (turn-based):
   1. Write the rules file with `write_custom_ui` (path e.g. `rules.js`).
   2. `check_rules` (free): plays 200 random games in the server's sandbox and reports games finished, the longest game, errors with their phase, junk moves rejected, the rules' own moves `apply` refused, possible leaks (one seat's view showing another seat's hidden data) and the largest view / aiPrompt sizes. Fix every error and leak and run it again until it is clean.
   3. Build the table in the interface (the section above).
   4. `update_settings({ multiplayer: { enabled: true, mode: "rules", rulesFile: "rules.js", minSeats, maxSeats } })`. It is refused until the file exists.
3. Realtime game: build it single-player first, then add the live room as above (host loop + state broadcast, others send input, `pendingTable()` / `pendingHost()` on load), then `update_settings({ multiplayer: { enabled: true, mode: "rules", minSeats, maxSeats } })` (custom, no rules file).
4. Tell the creator to try a 自定义 game with 自己测 ("Test it yourself") in the 联机 block on the board, under the card's cover (on a computer; phones have only 开一桌): the card opens twice side by side, window 2 joins the room window 1 opened as the creator's own second seat, so one person can play both sides (no second account). Then with a friend, and with AI seats. A 标准 room is tried with a friend or a second account. Until a 自定义 card has its rules file or room code, its 开一桌 and 自己测 stay greyed out and the block says the card has no multiplayer game yet. The assistant's `playtest` plays the story alone; it cannot sit at a multiplayer table.

`check_rules` cannot judge whether the game is fun, whether the AI seats play well, or what a person may legitimately learn (a peek power, a partner's role): read each reported leak's key and view before changing the rules.
