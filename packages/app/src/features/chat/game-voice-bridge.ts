/**
 * What the page around a game does with the game's voice messages (see game-frame.tsx).
 * Voice readout bills the player for every line, so a game cannot switch it on: it asks, and Yumina puts
 * the question to the player in its own dialog. The game is told only the answer.
 *
 *   { type: "yumina:voice:hello" }  ->  { type: "yumina:voice:ready" }
 *   { type: "yumina:voice:ask" }    ->  { type: "yumina:voice:answer", on: boolean }
 *
 * Returns true when the message was a voice message.
 */
export type GameVoiceReply = { type: "yumina:voice:ready" } | { type: "yumina:voice:answer"; on: boolean };

export function answerGameVoiceMessage(
  type: unknown,
  o: {
    /** The player pressed something in the game just now (its click or key press). */
    pressed: boolean;
    reply: (message: GameVoiceReply) => void;
    /** Yumina's own question; resolves true once the yes is saved. */
    ask: () => Promise<boolean>;
    /** After the answer went back, whatever it was. */
    done?: () => void;
  },
): boolean {
  if (type === "yumina:voice:hello") {
    o.reply({ type: "yumina:voice:ready" });
    return true;
  }
  if (type !== "yumina:voice:ask") return false;
  if (!o.pressed) {
    o.reply({ type: "yumina:voice:answer", on: false });
    return true;
  }
  void o.ask().catch(() => false).then((on) => {
    o.reply({ type: "yumina:voice:answer", on });
    o.done?.();
  });
  return true;
}
