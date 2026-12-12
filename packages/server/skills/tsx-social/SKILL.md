---
name: tsx-social
description: Use when a card's own interface keeps data for or across players: a leaderboard or high-score board (排行榜, fastest times, streaks; api.leaderboard), a gallery where players share what they make in the card (tanks, levels, decks, builds; api.works), an X-style social simulator with posts, DMs and channels (api.social), or a player's own image gallery saved with the run (api.media).
---

# Skill: Player data in a card's own interface

Everything here is on `useYumina()` in a card's TSX (tsx skill). Leaderboards and works answer a guest `{ ok: false, reason: "sign-in" }`: keep the game playable and show a short sign-in hint, not an error.

## Leaderboards (`api.leaderboard`)

A card's own high-score boards, Steam-style: name a board, submit scores, read slices, and draw the board in the card's UI. The platform keeps each signed-in player's best per board and ranks them; every language version of the card shares the boards. Use it for any game with a score, a time or a streak, and show the board where the run ends (and on the title screen).

```tsx
const r = await api.leaderboard.submit("High score", score, { details: { ship: "falcon" } });
if (r.ok) setResult({ best: r.best, rank: r.rank, total: r.total, improved: r.improved });
const board = await api.leaderboard.get("High score", { range: "top", limit: 10 });   // or "around" / "friends"
if (board.ok) setRows(board.entries);          // [{ rank, playerId, name, image, score, details, me }]; board.me = { rank, score, playerId } | null
// board.canModerate: the viewer is the card's creator or an editor. Then:
await api.leaderboard.remove("High score", row.playerId);   // delete one row (a cheated score)
await api.leaderboard.reset("High score");                  // empty the board
await api.leaderboard.submit("Fastest run", seconds, { order: "asc" });               // lower is better; the first score sets the order
```

The board's look is entirely the card's: there is no platform widget, so draw it as part of the card's art, in its palette, type and mood (a neon arcade table, a parchment roll of honor, a chalkboard), never a plain grey table. A good board has:
- the result where the run ends: this score, "new record" when `improved`, and `#rank / total`;
- tabs for `top` / `around` / `friends`, the player's row highlighted (`me`), and a line from `board.me` when the player is off the page;
- accents for the top three, avatars from `image` (initial-letter fallback), and `details` as a small note beside the score (character, level, taps per second);
- loading, empty ("be the first") and guest states (reading also needs sign-in).

Tell players apart by `playerId` (stable per player on this card, never an account id; the same id as their seat at the card's rules tables), not by name. Offer remove/reset controls only when `board.canModerate`. Before the card is published its boards are separate test boards for its creator, editors and testers.

Submit once per finished run, never per frame or per point. Board names 1–40 characters, at most 20 boards per card, 30 submits a minute per player, `details` ≤ 500 characters of JSON, `limit` ≤ 50. Scores are computed by the card, so never tie rewards to rank. The Studio canvas preview returns a sample board so the layout can be checked; real rows appear in play.

## Player creations (`api.works`)

A card's own gallery of what players make inside it: a tank, a level, a deck, a character build, a track. The player makes it in the card's editor, shares it, and others browse, like, use and remix it. The card names a `kind` and decides what a work is; the platform keeps the works, likes, makers and removal. Every language version shares the gallery; an unpublished card keeps a separate test gallery.

```tsx
const saved = await api.works.save("tank", { name: "Flanker", data: { code }, meta: { color: "#e44", model: "Claude" } });   // new; pass saved.work.id as 3rd arg to update your own
const page = await api.works.list("tank", { sort: "top", limit: 24 });   // or "new"; { mine: true } for the player's own; offset for the next page
if (page.ok) setWorks(page.works);   // [{ id, name, meta, author: { name, image }, likes, liked, mine, createdAt }], page.more, page.canModerate
const one = await api.works.get("tank", id);   // one.work.data: the work itself (data is not in lists)
await api.works.like("tank", id, true);        // { liked, likes }
await api.works.remove("tank", id);            // its maker, or the card's creator/editors (canModerate)
await api.works.report("tank", id, "spam");    // reports from a few people hide it until the card's team decides
```

Limits: `data` any JSON up to 64 KB, `meta` up to 1 KB (put what the list shows there: a color, a short description, a thumbnail URL), names 1 to 60 characters, 30 works per person per kind. Draw the gallery in the card's own style, with sort tabs (top / new / mine), like buttons, the maker's name, and remove for `mine` or `canModerate`.

Someone else's work is their content. Show and use data (numbers, layouts, text) freely, but if a work carries code (a bot's brain, a script), never run it on the card's page with `new Function` or `eval`: it would run as the player and could use `api` in their name. Run it in a Worker made from a Blob (no `api`, no page) and talk to it with messages: send it the state it needs, take back its answer, and time it out if it hangs.

## Persistent social simulators (`api.social`)

For an X-style simulator with public posts, DMs and channels, use `api.social`. Do not route public posts and every DM through the same `api.messages` array, or treat React state / browser storage as a cloud save.

Configure a JSON variable with **id** `social-config`, `aiAccess: "none"`, and `defaultValue: { profiles: [{ id, name, handle, avatar, loreEntryId }], replyCounts: { publicPost: 10, privateMessage: "all", channel: "all", timeline: 3 } }`. Use existing member lore entry IDs and `@asset:` avatar references. The roster supports 1–50 unique members. This API requires an owned play session. Each optional count accepts a positive safe integer or `"all"`, capped by the eligible members. Omitted post/DM/channel counts default to six, timeline to three; directed replies to a character request one reply. Configuration comes from the card's JSON default value, not mutable session variables. New actions read current configuration; existing jobs retain their assigned members.

- `await api.social.get()` → `{ state, profiles, replyCounts }`. Show the effective count before sending and explain that more members usually take longer and increase model cost. `"all"` means all selected or conversation members.
- `await api.social.action({ id: crypto.randomUUID(), type, ...payload })` → `{ state }` after the transaction commits. Reuse the same action ID on retry.
- Actions: `setup(members)`, `post(text, parentId?)`, `like(postId, value)`, `repost(postId, value)`, `follow(profileId, value)`, `conversation(name, members, channel)`, `members(conversationId, members)`, `message(conversationId, text)`, `read`, and `refresh`.
- Posts have `authorId`, `parentId`, `likes`, `reposts` and `createdAt`. Conversations have `members`, `channel` and their own `messages` array. Notifications reference a post or conversation; render actual events.
- A post, message or refresh queues a job in `state.jobs`. Generate it with `await api.social.generate({ jobId, attempt: crypto.randomUUID(), model: api.selectedModel })`. It returns `{ state }` after at most six members. Display `(job.completedCount ?? 0) / job.members.length` progress. If the returned job is `queued` with increased progress, continue after that request settles using the **same** attempt until done. Polling can also resume queued jobs. Avoid overlapping requests for the same job or retry loops on unchanged state. Recover a transport interruption with the **same** attempt. Explicitly retry an error or a running job older than four minutes with a new attempt; this may incur a new model charge. `{ ...request, cancel: true }` cancels the job. Successful batches remain saved after errors/cancellation; retries generate only remaining members. Do not automatically retry errors. Show errors and stop/continue-remaining controls, and poll `get()` to recover.
- Generation uses the billed model pipeline and only the target conversation plus permitted character lore. The engine validates structured replies and persists them. Never execute model output as code.

Within the same `state.epoch`, keep only the highest `state.revision` when parallel responses arrive. The latest authoritative `get()` may introduce a new epoch after restart/restore; clear view/job refs then, and discard late mutation responses from previous epochs. Key drafts by session and conversation; allow typing during generation and clear a draft only after its action is saved. Honor `api.readOnly`, guard IME composition, and distinguish local drafts from persisted records. This is a single-player fictional app, without real X accounts or multiplayer messaging.

Before declaring a social UI complete, check post → timeline/profile → member reply → notification → independent DM → channel, then reload and switch sessions. Verify likes persist and private text never appears in public context. Schema/TSX validation alone does not prove these behaviors.

## A player's own image gallery (`api.media`)

Images the player uploads (a portrait, a scrapbook) go to the private `api.media` service, never as `FileReader` data URLs in `api.storage` or in game variables. It stores bytes and metadata apart from AI variables, scoped to the save. Private live-session data is owner-only; being the world author does not grant access to it. Creator assets still use `@asset:`: never put a private player image in the public creator asset library or save an expiring signed URL as its identity. Persist only `entryId`/`mediaId` in `api.sessionStorage`.

```tsx
// Load pages; URL values are temporary display URLs. Persist only media/entry IDs.
const page = await api.media.list(0);
// page.items: { id, entryId, filename, metadata, version, url, thumbnailUrl, deleted }
// If page.hasMore, request the next offset. Re-fetch after writes or on reopen.
// Replays call list() too, even with an empty api.sessionId. They cannot write.
if (!api.readOnly && page.uploadsEnabled) {
  const saved = await api.media.pick({ metadata: { title: "Character portrait" } });
  // Native file chooser -> validated private cloud upload -> session association.
  // null means canceled. Only a resolved non-null result means saved.
}
// With an existing file input: api.media.upload(file, {
//   entryId: stableEntryId, uploadId: stableRequestUuid, metadata: { title }
// }); Reuse uploadId when retrying the SAME file/request after a network failure.
// Remove just one live association: api.media.remove(item.entryId, item.version).
// Permanent deletion is managed under Library > Assets > Save images.
```

Handle rejected uploads with an error state and keep the selected File for retry. When uploads are off (`uploadsEnabled` false) or the account is full, never fall back to a pretend cloud save. Static JPEG, PNG and WebP only: 16 MiB input, 40 MP decode ceiling, display image at most 2048px plus thumbnail; processed images replace the uploaded original. Refresh display URLs after five minutes. Images that exist only in one browser's local storage must be uploaded from that browser: the server cannot recover bytes it never received, so never delete local originals before both the upload and the session save are confirmed.

**Shared playthroughs and checkpoints.** `api.sessionStorage` JSON and media references travel together in checkpoints, same-account branches and shared playthroughs; a checkpoint restore restores both. A shared playthrough is read-only and keeps its frozen JSON and media; `api.media.list()` returns its authorized set, so honour `api.readOnly`. The sharer and the card's creator can always read it (hidden, unpublished or sensitive included); others pass the usual visibility, publication, moderation and content checks, and an unlisted share opens for anyone with the link. Never put secrets in data that can enter a share.
