import { defineConfig } from "tsup";
import path from "node:path";

export default defineConfig([
  {
    entry: ["src/index.ts"],
    format: ["esm", "cjs"],
    dts: true,
    clean: true,
    sourcemap: true,
  },
  {
    // Single-file runtime for hosts that embed the engine in a JS interpreter
    // (game mods through Jint/QuickJS, the desktop app's WebView). One global,
    // no imports, ES2019 so older interpreters (Jint chokes on `??` in some
    // constructor paths) run it unmodified.
    entry: { "yumina-runtime": "src/runtime/bundle-entry.ts" },
    format: ["iife"],
    globalName: "Yumina",
    target: "es2019",
    platform: "neutral",
    noExternal: [/.*/],
    outExtension: () => ({ js: ".js" }),
    esbuildOptions(options) {
      options.alias = {
        ...(options.alias ?? {}),
        "js-tiktoken/ranks/cl100k_base": path.resolve("src/runtime/shims/no-ranks.ts"),
      };
    },
  },
]);
