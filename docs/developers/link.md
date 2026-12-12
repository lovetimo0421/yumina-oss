---
title: "Yumina Link: AI NPCs for script-only games"
description: "Yumina Link runs beside a game whose mods cannot make HTTPS calls, such as Baldur's Gate 3, and gives its scripts AI NPC turns over local HTTP or files."
---

# Yumina Link (script-only games)

Yumina Link is for mods in games that give modders a script language but no way to call Yumina over HTTPS. Baldur's Gate 3's Script Extender can only read and write files, Papyrus has no HTTP, and many Lua hosts have no HTTPS. Link is a small program that runs beside the game on the player's PC. It keeps the player's Yumina sign-in and passes the script's requests to Yumina.

A script reaches Link in one of two ways: HTTP on localhost, or files in a folder. Both take the same requests as the [HTTP reference](./http), and Link adds the player's sign-in.

## Get Yumina Link

Yumina Link is not published yet, as a download or as source. Until it is, write to support@yumina.io for the program to ship with your mod.

Players start it with your game's client id:

```
YuminaLink --client ym_…
```

## Local HTTP

```
POST http://127.0.0.1:47600/v1/<client_id>/signin     { "mode": "qr" }      → status with qr / user_code
GET  http://127.0.0.1:47600/v1/<client_id>/status                            → { signed_in, sign_in, username, qr? }
POST http://127.0.0.1:47600/v1/<client_id>/turns      <a turn request>       → the turn
GET  http://127.0.0.1:47600/v1/<client_id>/me
POST http://127.0.0.1:47600/v1/<client_id>/signout
```

Link answers only requests that come from this PC and not from a web page. It refuses any request with a foreign `Origin` or `Host`, so no website can spend the player's mushies (Yumina's credits) through it.

## File drop-box

Start Link with a folder your script can write to, such as the Script Extender's own folder:

```
YuminaLink --watch "%LOCALAPPDATA%\Larian Studios\Baldur's Gate 3\Script Extender\Yumina"
```

The script writes `<id>.yumina-request.json` there:

```json
{ "client_id": "ym_…", "op": "turns", "body": { "character": "shadowheart", "card": { "id": "…" }, "text": "…", "memory": { "head": null } } }
```

Then it reads `<id>.yumina-response.json` when the file appears. The response is `{ "result": … }` or `{ "error": { "message", "code" } }`. `op` is `turns`, `status`, `signin`, `signout`, `me` or `cards`. Use a new `id` for each request.

## Sending a turn again

A turn takes 5 to 10 seconds, and some engines' HTTP gives up sooner. So that a retry doesn't run and charge a second turn, give each turn a request id:

| Where | How |
| --- | --- |
| Local HTTP | the `Idempotency-Key` header, or `?request=<id>` on the URL for scripts that can't set headers |
| File drop-box | `"request_id"` in the request file |

If the same id arrives again while that turn runs, or within 10 minutes of it, Link answers with the same turn. A failed turn isn't kept, so sending it again runs it.

## Signing in from a full-screen game

`http://127.0.0.1:47600` is also a web page. It shows every game connected through Link, a QR code to sign in, and a sign-out button. A player who opens it in the Steam overlay's browser can sign in without leaving the game.
