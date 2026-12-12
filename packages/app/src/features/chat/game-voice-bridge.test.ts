import assert from "node:assert/strict";
import test from "node:test";
import { answerGameVoiceMessage, type GameVoiceReply } from "./game-voice-bridge";

function page(pressed: boolean, ask: () => Promise<boolean>) {
  const replies: GameVoiceReply[] = [];
  let asked = 0, done = 0;
  return {
    replies,
    get asked() { return asked; },
    get done() { return done; },
    o: { pressed, reply: (m: GameVoiceReply) => { replies.push(m); }, ask: () => { asked++; return ask(); }, done: () => { done++; } },
  };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

test("a game that says hello learns the page can ask about voice readout", () => {
  const p = page(false, async () => true);
  assert.equal(answerGameVoiceMessage("yumina:voice:hello", p.o), true);
  assert.deepEqual(p.replies, [{ type: "yumina:voice:ready" }]);
  assert.equal(p.asked, 0);
});

test("the question goes up only on the player's own press, and the game hears the saved answer", async () => {
  const yes = page(true, async () => true);
  assert.equal(answerGameVoiceMessage("yumina:voice:ask", yes.o), true);
  assert.deepEqual(yes.replies, [], "No answer before the player has given one.");
  await settle();
  assert.deepEqual(yes.replies, [{ type: "yumina:voice:answer", on: true }]);
  assert.equal(yes.done, 1);

  const no = page(true, async () => false);
  answerGameVoiceMessage("yumina:voice:ask", no.o);
  await settle();
  assert.deepEqual(no.replies, [{ type: "yumina:voice:answer", on: false }]);

  const unpressed = page(false, async () => true);
  answerGameVoiceMessage("yumina:voice:ask", unpressed.o);
  await settle();
  assert.equal(unpressed.asked, 0, "A game cannot put the question up by itself.");
  assert.deepEqual(unpressed.replies, [{ type: "yumina:voice:answer", on: false }]);
});

test("a question that fails is a no, and other messages are left alone", async () => {
  const broken = page(true, async () => { throw new Error("offline"); });
  answerGameVoiceMessage("yumina:voice:ask", broken.o);
  await settle();
  assert.deepEqual(broken.replies, [{ type: "yumina:voice:answer", on: false }]);

  const other = page(true, async () => true);
  assert.equal(answerGameVoiceMessage("yumina:social:invite", other.o), false);
  assert.equal(answerGameVoiceMessage(undefined, other.o), false);
  assert.deepEqual(other.replies, []);
});
