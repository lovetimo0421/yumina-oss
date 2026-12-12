import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { bundleTSX } from "../../../lib/tsx/tsx-bundler.js";
import { isDefaultIndex, starterGame } from "./multiplayer-starters.js";

describe("自己写 starter games", () => {
  for (const kind of ["turns", "realtime"] as const) {
    for (const lang of ["zh", "en"]) {
      it(`${kind} (${lang}) compiles, screen and game file both`, () => {
        const starter = starterGame(kind, lang);
        const screen = bundleTSX({ files: starter.files, entryFile: "index.tsx" });
        assert.equal(screen.error ?? null, null, String(screen.error));
        const game = bundleTSX({ files: starter.files, entryFile: starter.open });
        assert.deepEqual(game.fileErrors ?? {}, {});
        assert.ok(starter.open in starter.files);
      });
    }
  }

  it("the rules file plays a game to a winner", () => {
    const src = starterGame("turns", "en").files["rules.js"]!;
    const mod = { exports: {} as Record<string, (...a: unknown[]) => unknown> };
    new Function("module", src)(mod);
    const r = mod.exports;
    let state = r.setup!([{ id: "a", name: "A", ai: false }, { id: "b", name: "B", ai: true }]);
    for (let i = 0; i < 30 && r.turn!(state); i++) {
      const seat = (r.turn!(state) as { seats: string[] }).seats[0]!;
      const moves = r.legal!(state, seat) as number[];
      state = (r.apply!(state, seat, moves[moves.length - 1]) as { state: unknown }).state;
    }
    assert.equal(r.turn!(state), null);
    assert.ok((r.result!(state) as { winners: string[] }).winners.length === 1);
    assert.deepEqual(r.apply!(state, "a", 7), { error: "game-over" });
  });

  it("knows the platform's plain chat index", () => {
    assert.ok(isDefaultIndex("export default function MyWorld() {\n  return <Chat />;\n}"));
    assert.ok(!isDefaultIndex("export default function MyWorld() {\n  return <div />;\n}"));
  });
});
