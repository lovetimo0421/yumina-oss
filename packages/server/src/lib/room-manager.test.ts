import test from "node:test";
import assert from "node:assert/strict";
import { publishRoomEvent, subscribeToRoom } from "./room-manager.js";

test("two tabs of one person both receive a room event, and each leaves on its own", async () => {
  const first: string[] = [];
  const second: string[] = [];
  const leaveFirst = subscribeToRoom("user:tabs", "u1", (event) => { first.push(event); });
  const leaveSecond = subscribeToRoom("user:tabs", "u1", (event) => { second.push(event); });
  await publishRoomEvent("user:tabs", "user_mute", { isMuted: true, mutedUntil: null });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(first, ["user_mute"]);
  assert.deepEqual(second, ["user_mute"]);

  leaveSecond();
  await publishRoomEvent("user:tabs", "notification", { type: "x" });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(first, ["user_mute", "notification"]);
  assert.deepEqual(second, ["user_mute"]);
  leaveFirst();
});

test("an event that excludes its sender skips every tab of that sender only", async () => {
  const sender: string[] = [];
  const other: string[] = [];
  const leave = [
    subscribeToRoom("dm:tabs", "sender", (event) => { sender.push(event); }),
    subscribeToRoom("dm:tabs", "sender", (event) => { sender.push(event); }),
    subscribeToRoom("dm:tabs", "other", (event) => { other.push(event); }),
  ];
  await publishRoomEvent("dm:tabs", "message", { text: "hi" }, { excludeUserId: "sender" });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(sender, []);
  assert.deepEqual(other, ["message"]);
  leave.forEach(off => off());
});
