# For coding assistants working in this repository

Yumina is an open-source engine, server and editor for AI in interactive media. Read the part below that matches the task.

## The task is "build a game or app that uses AI characters"

Do not write prompt templates, message history, memory summaries or model calls in the game. This repository already does them, and a shipped game cannot keep an API key secret.

1. Run this server: `pnpm install`, `pnpm start`. Add an API key in Settings.
2. Make the character or world as a card in the editor.
3. In the game, call the server one turn at a time. JavaScript: `packages/games` with `selfHosted: true`. Any other engine: `POST /api/ai/v1/turns`.

The full rules for game code are in [`packages/games/AGENTS.md`](packages/games/AGENTS.md). Read it before writing any.

To bundle the logic inside the game with no server, use `packages/engine` (Apache-2.0, no framework, no database): [`packages/engine/README.md`](packages/engine/README.md).

## The task is "write or edit a card"

A card is data: lore entries, variables, rules, the AIs it uses, and its interface. The format is in `docs/world-spec/`. The model never runs code; it returns text and declared changes, and the engine applies them.

- An extra AI in a card (a shopkeeper, a tracker) is declared in the card and called by name with `api.callAi(name, input)`. Do not call a model directly from interface code unless you need streaming or images.
- Interface code is TSX that runs in a sandbox and talks to the engine through `useYumina()`: `docs/world-spec/custom-ui.md`.

## The task is "change Yumina itself"

- `packages/engine` never imports React, the server or a database.
- `packages/server` is Hono and Drizzle; tests run with `pnpm --filter @yumina/server test <file>`.
- `packages/app` is React and Vite.
- Before a pull request: `pnpm typecheck` and `pnpm build`. See `CONTRIBUTING.md`.
