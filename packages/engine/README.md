# Yumina engine

`npm install @yumina.io/engine`. Inside this repository the package is named `@yumina/engine`; on npm it is published as `@yumina.io/engine`.

The part of Yumina that runs a card: variables and state, lore matching, prompt assembly, reply parsing and behaviors. It is plain TypeScript. It has no database, no network calls and no UI framework, and it depends only on `zod` and `js-tiktoken`.

## License

This package is licensed under [Apache-2.0](LICENSE). You can bundle it in a closed-source game or app. Keep the `LICENSE` and `NOTICE` files with it.

The rest of the Yumina repository (the app, the server, the editor) is AGPL-3.0-only. "Yumina" and the logo are trademarks; see `TRADEMARK.md` at the repository root.
