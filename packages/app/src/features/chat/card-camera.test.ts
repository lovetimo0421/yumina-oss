import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createCardCamera, type CardCameraDeps } from "./card-camera-control";

function rig(over: Partial<CardCameraDeps> = {}) {
  const log = { asked: 0, opened: 0, closed: 0, sent: [] as [unknown, string][] };
  let active: { isActive: boolean } | undefined = { isActive: true };
  let answer = true;
  const cam = createCardCamera({
    activation: () => active,
    confirm: async () => { log.asked++; return answer; },
    startDrive: async () => { log.opened++; return { stop: () => { log.closed++; } }; },
    send: (f, s) => log.sent.push([f, s]),
    ...over,
  });
  return { cam, log, setActive: (a: typeof active) => { active = a; }, setAnswer: (a: boolean) => { answer = a; } };
}

describe("a card's camera", () => {
  it("asks the player every time a card starts it, also after the player stopped it from the pill", async () => {
    const { cam, log } = rig();
    assert.deepEqual(await cam.start(true), { ok: true });
    assert.equal(log.asked, 1);
    cam.stop();                                   // the host pill's Stop
    assert.equal(log.closed, 1);
    assert.deepEqual(log.sent.at(-1), [null, "off"]);
    assert.equal(cam.on, false);
    await cam.start(true);                        // the card tries again
    assert.equal(log.asked, 2);                   // asked again, not remembered
  });

  it("refused without the player's click, and where the browser can't tell (fails closed)", async () => {
    const { cam, log, setActive } = rig();
    setActive({ isActive: false });
    assert.deepEqual(await cam.start(true), { ok: false, reason: "no-click" });
    setActive(undefined);
    assert.deepEqual(await cam.start(true), { ok: false, reason: "no-click" });
    assert.equal(log.asked, 0);
    assert.equal(log.opened, 0);
  });

  it("opens nothing when the player says no, or outside a session", async () => {
    const { cam, log, setAnswer } = rig();
    setAnswer(false);
    assert.deepEqual(await cam.start(true), { ok: false, reason: "declined" });
    assert.deepEqual(await cam.start(false), { ok: false, reason: "unavailable" });
    assert.equal(log.opened, 0);
  });

  it("a stop while the dialog is up wins", async () => {
    let release!: (v: boolean) => void;
    const { cam, log } = rig({ confirm: () => new Promise<boolean>((r) => { release = r; }) });
    const p = cam.start(true);
    await Promise.resolve();
    cam.stop();
    release(true);
    assert.deepEqual(await p, { ok: false, reason: "cancelled" });
    assert.equal(log.opened, 0);
  });
});
