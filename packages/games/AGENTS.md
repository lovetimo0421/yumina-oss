# For coding assistants: building a game on Yumina

Read this before writing any AI code for a game that uses `@yumina.io/games`. It applies to web games, Electron, Node servers, and any engine that can make HTTPS calls.

## What Yumina does and what the game does

Yumina runs the character: the prompt, the model call, memory per save, and a check on anything the character asks the game to do. The game does the game: it shows the conversation, sends its own facts each turn, and applies what it allows.

So do not write these yourself:

- A prompt template or system prompt for the character. It lives in the card.
- A message history array or a summary step. Memory is kept per save by Yumina.
- A call to a model provider from the game. A shipped game cannot keep an API key secret.
- A JSON parser for "what the character wants to do". The turn returns one checked action.
- Speech-to-text or text-to-speech of your own: the Web Speech API, a Whisper call, a speech provider's key in the page. `yumina.listen` and `yumina.transcribe` hear the player, and `yumina.speak` reads a line aloud.

## Pick the host

| | yumina.io | Your own server |
| --- | --- | --- |
| Who pays for the AI | The player, from their Yumina balance | The server's own API keys |
| Sign-in | Yes (`startQrSignIn`, `signInWithRedirect`, `signInWithLoopback`) | None |
| Set up | Register the game at yumina.io/app/developer for a `clientId` | Clone `yumina-oss`, `pnpm start`, add a key in Settings |
| Client | `new Yumina({ clientId: "ym_…" })` | `new Yumina({ clientId: "my-game", baseUrl: "http://localhost:3000", selfHosted: true })` |
| Voice (`speak`, `listen`, `transcribe`) | Yes | Not yet: keep a text box |

Ask the developer which one they want if they have not said. The rest of the code is the same on both.

## The card

A card is the character or world: who they are, lore, and rules. Two ways to supply it:

- `Card.id(id)`: a card made in Yumina's editor. On yumina.io it must be published for this game; on your own server it is any card in that server's editor. Prefer this when the writing should be edited without rebuilding the game.
- `Card.inline({ name, entries: [{ content }] })`: built by the game at run time from its own data. Who the character is goes in `entries`; what is true right now goes in `inputs` on each turn.

## A character or a whole world

- `yumina.character(id, card)`: one person answers. The game owns everything else. Works on both hosts.
- `yumina.world(card)`: the whole card runs (every AI in it, shared values, the card's behaviors, AIs called by name) and the game only draws it. Works on both hosts. Use it when the card was built as a world in the editor: `world.open()`, `world.say(text, { scene, onText, onEvents })` (the two callbacks stream the turn: show `onText`'s line while it is written, then play `onEvents`), `world.callAi(name, input)`, `world.quiet()` from the game's idle clock every few seconds (free until a quiet AI is due). `yumina.save()` covers it.

## One turn

```js
import { Yumina, Card } from "@yumina.io/games";

const yumina = new Yumina({ clientId: "ym_…", language: "en" });
const mira = yumina.character("mira", Card.id("<card id>"));   // keep one object per character

const turn = await mira.say(playerText, {
  inputs: { hearts: 3, weather: "foggy" },      // facts from the game, right now
  allow: ["give_item"],                          // what the game's rules permit this turn
  period: "spring-3",                            // the game's day or week, for per-period limits
  onText: (line) => (bubble.textContent = line), // streams the clean line
});

showChoices(turn.choices);                       // suggested replies; may be empty
if (turn.action?.accepted && turn.action.id === "give_item") {
  const ok = inventory.add(turn.action.params.item);
  mira.report(turn, ok, ok ? "the player got it" : "backpack full");
}
```

## Voice

Hearing the player is free for the player. Reading a line aloud is paid by the player, and only runs when they have voice readout turned on in Yumina.

```js
const mic = yumina.listen({                      // browsers only; one session at a time
  hint: "Mira, Stardrop Saloon",                 // names and unusual words to expect
  onEvent: (e) => {
    if (e.k === "partial") caption.textContent = e.text;
    if (e.k === "final" && e.text) void talk(e.text);        // one finished utterance = one turn
  },
});

async function talk(text) {
  const turn = await mira.say(text);
  mic.pause(true);                               // or the character's own voice is transcribed as the player
  try { await play((await yumina.speak(turn.text)).url); }
  catch (error) { if (error.code !== "voice_off") throw error; }   // voice is off: the line stays text
  finally { mic.pause(false); }
}

const result = await mic.ended;                  // never rejects
if (!result.ok) showTextBox(result.reason);      // denied, unsupported, unavailable, rate-limited, busy, error
```

- Always keep a way to type. `listen` cannot run in Node, without a microphone, or on your own server.
- For push-to-talk, or outside a browser, record a clip and call `yumina.transcribe(blob)`: up to 2 MB of webm, mp4, m4a, ogg, mp3, wav or aac.
- `(await yumina.me()).voice` is `{ on, settingsUrl }`. When `on` is false, `speak` fails with `voice_off`: say so once and offer `settingsUrl`.
- A session ends by itself after 15 minutes. When `mic.ended` resolves `{ ok: true }` and you did not call `stop()`, open another one.

## Pictures and music

Do not call an image or music API yourself. With `media: true` in the options, `await yumina.picture("a lighthouse at dusk", { aspect: "16:9" })` resolves `{ status, urls, cost }` and `await yumina.music("a slow harbor theme")` resolves `{ url, seconds, cost }`. The player pays and keeps what is made. Check `await yumina.supports("images")` first; a self-hosted server has neither yet.

For a sound effect, a song, a line in a named voice, a talking video or a 3D model, or to remove a background or upscale a picture, use `await yumina.media(tool, inputs)`. `await yumina.mediaTools()` lists the tools and the inputs each takes; a tool that needs a picture takes an asset id: a picture's `assetIds[0]`, or an earlier run's `outputs[0].assetId`. The player agrees to every run's price: call `await yumina.mediaQuote(tool, inputs)`, show the player `cost` in the game, and only after they say yes call `yumina.media(tool, inputs, { confirmMushies: cost })`. Without it the run is refused with `confirm_required` and nothing is charged. One run may cost at most `maxCost` mushies (1500); skip a tool when `allowed` is false.

## Rules that prevent the usual bugs

1. **Keep `yumina.save()` with the game's save.** `save.yumina = yumina.save()` when saving; `yumina.load(save.yumina)` on every load, and `yumina.load(null)` for a new game, before anyone speaks. It is one object for characters and worlds together. Without it a loaded save remembers a different playthrough.
2. **Never apply an action that is not `accepted`.** A refused action carries a `code`. Show a line of narration instead, because the character's words may already have promised it.
3. **Report every accepted action**, applied or not, with `character.report(turn, applied, note)`. The character learns on the next turn what really happened.
4. **Send one turn at a time per game.** The client queues them; do not work around the queue.
5. **Handle `YuminaError`.** `needsSignIn`: show sign-in again. `needsMushies`: tell the player their balance is empty. Otherwise show `message`.
6. **Put game facts in `inputs`, not in the player's text.** Declare each input, output and action in the game's manifest so they are checked.
7. **Empty `choices` is normal.** Small models sometimes skip them. Let the player type.

## What a host can do

`await yumina.supports("speech")` (or `yumina.capabilities()`) says what this host offers, with no sign-in. Voice, the model list and the player's balance exist on yumina.io and not on a self-hosted server. Check before showing a feature, and skip an event `type` you do not know: new ones are added over time and old ones never change.

## Where to read more

- JavaScript: `docs/developers/javascript.md`
- Any engine over HTTPS: `docs/developers/http.md`
- How turns, memory and actions work: `docs/developers/concepts.md`
- Online: https://docs.yumina.io/developers/
