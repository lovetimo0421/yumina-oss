import assert from "node:assert/strict";
import test from "node:test";
import type { WorldDefinition } from "@yumina/engine";
import {
  LIVE_VOICE, liveCharacterVoiceForEntry, liveCharacterVoiceNote, rigIdOfLiveRef, withOwnedLiveVoices, type LiveVoice,
} from "./live-character-voice.js";
import { executeApplyChanges, toolCallsToSchemaChanges } from "./tool-executor.js";

// A live character's own voice goes with her into a card: a write that puts her on an entry with no voice gives
// the entry hers; an entry with another voice keeps it and the result says so. Only a live character the writer
// owns gives her voice: someone else's (her @rig id is public in published cards) brings none.

const RIG = "0b6a6f8e-3c2d-4e1f-9a7b-5c4d3e2f1a0b";
const THEIRS = "1c7b7f9f-4d3e-4f20-8b8c-6d5e4f3a2b1c";
const HERS = "a".repeat(32);
const OTHER = "b".repeat(32);
const ME = "user-me", SOMEONE = "user-someone";

// RIG belongs to ME; THEIRS belongs to SOMEONE (and has a voice too)
const owned = async (userId: string, rigId: string): Promise<LiveVoice | null> =>
  rigId === RIG && userId === ME ? { id: HERS, name: "Sweet" } : rigId === THEIRS && userId === SOMEONE ? { id: OTHER, name: "Private" } : null;

const world = (entries: Record<string, unknown>[] = []) => ({
  id: "w", name: "W", version: "1", entries, variables: [], rules: [], components: [], audioTracks: [], settings: {},
}) as unknown as WorldDefinition;

async function write(w: WorldDefinition, args: Record<string, unknown>, userId = ME, lookup = owned) {
  const calls = await withOwnedLiveVoices(userId, [{ id: "c1", function: { name: "write_entry", arguments: JSON.stringify(args) } }], lookup);
  const [parsed] = toolCallsToSchemaChanges(calls, w);
  assert.ok(parsed?.change, parsed?.error);
  return executeApplyChanges(w, [parsed.change]);
}

test("refs: @rig and bare ids are characters; packs and junk are not", () => {
  assert.equal(rigIdOfLiveRef(`@rig:${RIG}`), RIG);
  assert.equal(rigIdOfLiveRef(RIG), RIG);
  assert.equal(rigIdOfLiveRef(`@asset:${RIG}`), null);
  assert.equal(rigIdOfLiveRef("nope"), null);
});

test("the note for a live character tool names her voice, and says nothing without one", () => {
  assert.match(liveCharacterVoiceNote({ id: HERS, name: "Sweet" }), /"Sweet" \(a{32}\)/);
  assert.equal(liveCharacterVoiceNote(null), "");
});

test("the pure rule: fill an empty voice, keep another one, respect a voice the write sets", () => {
  const data = { portraitLive: `@rig:${RIG}`, [LIVE_VOICE]: { id: HERS, name: "Sweet" } } as Record<string, unknown>;
  assert.equal(liveCharacterVoiceForEntry({ portraitLive: `@rig:${RIG}` }, data).voice, HERS);
  const kept = liveCharacterVoiceForEntry({ portraitLive: `@rig:${RIG}`, voice: OTHER }, data);
  assert.equal(kept.voice, undefined);
  assert.match(kept.note ?? "", /kept this character's voice b{32}.*ask the creator/);
  assert.deepEqual(liveCharacterVoiceForEntry({ portraitLive: `@rig:${RIG}`, voice: HERS }, data), {});
  assert.deepEqual(liveCharacterVoiceForEntry({ portraitLive: `@rig:${RIG}` }, { ...data, voice: "" }), {});
  assert.deepEqual(liveCharacterVoiceForEntry({ portraitLive: `@asset:${RIG}` }, { portraitLive: `@asset:${RIG}` }), {});
  // no owned voice on the write: nothing changes
  assert.deepEqual(liveCharacterVoiceForEntry({ portraitLive: `@rig:${RIG}` }, { portraitLive: `@rig:${RIG}` }), {});
});

test("a voice written into the arguments by the model is not taken as hers", () => {
  const [parsed] = toolCallsToSchemaChanges([{ id: "c1", function: { name: "write_entry",
    arguments: JSON.stringify({ id: "mia", name: "Mia", role: "character", portraitLive: `@rig:${THEIRS}`, liveVoice: { id: OTHER }, "Symbol(liveVoice)": { id: OTHER } }) } }], world());
  const applied = executeApplyChanges(world(), [parsed!.change!]);
  assert.equal(applied.world.entries[0]!.voice, undefined);
});

test("write_entry portraitLive on a new character gives her voice to the entry, and says so", async () => {
  const applied = await write(world(), { id: "mia", name: "Mia", role: "character", portraitLive: `@rig:${RIG}` });
  assert.ok(applied.success, applied.summary);
  assert.equal(applied.world.entries.find((e) => e.id === "mia")?.voice, HERS);
  assert.match(applied.summary, /took the live character's own voice "Sweet"/);
});

test("someone else's live character gives no voice (and says nothing about it)", async () => {
  const applied = await write(world(), { id: "mia", name: "Mia", role: "character", portraitLive: `@rig:${THEIRS}` });
  assert.ok(applied.success, applied.summary);
  const mia = applied.world.entries.find((e) => e.id === "mia")!;
  assert.equal(mia.portraitLive, `@rig:${THEIRS}`);
  assert.equal(mia.voice, undefined);
  assert.doesNotMatch(applied.summary, /b{32}|Private/);
  // and mine, written in by someone else, gives them nothing either
  const other = await write(world(), { id: "mia", name: "Mia", role: "character", portraitLive: `@rig:${RIG}` }, SOMEONE);
  assert.equal(other.world.entries[0]!.voice, undefined);
});

test("each writer's lookup is their own, also when two run at once", async () => {
  const slow = async (userId: string, rigId: string) => { await new Promise((r) => setTimeout(r, userId === ME ? 20 : 0)); return owned(userId, rigId); };
  const [mine, theirs] = await Promise.all([
    write(world(), { id: "mia", name: "Mia", role: "character", portraitLive: `@rig:${RIG}` }, ME, slow),
    write(world(), { id: "mia", name: "Mia", role: "character", portraitLive: `@rig:${RIG}` }, SOMEONE, slow),
  ]);
  assert.equal(mine.world.entries[0]!.voice, HERS);
  assert.equal(theirs.world.entries[0]!.voice, undefined);
});

test("an update that puts her on an entry with a voice keeps it and tells the assistant to ask", async () => {
  const before = world([{ id: "mia", name: "Mia", content: "", role: "character", voice: OTHER, keywords: [], conditions: [], enabled: true, position: 0, section: "system-presets" }]);
  const applied = await write(before, { id: "mia", portraitLive: `@rig:${RIG}` });
  assert.ok(applied.success, applied.summary);
  const mia = applied.world.entries.find((e) => e.id === "mia")!;
  assert.equal(mia.voice, OTHER);
  assert.equal(mia.portraitLive, `@rig:${RIG}`);
  assert.match(applied.results[0]!.note ?? "", /ask the creator whether to switch/);
});

test("a write that sets the voice itself wins, and a live character with no voice changes nothing", async () => {
  const own = await write(world(), { id: "mia", name: "Mia", role: "character", portraitLive: `@rig:${RIG}`, voice: OTHER });
  assert.equal(own.world.entries[0]!.voice, OTHER);
  assert.equal(own.results[0]!.note, undefined);
  const none = await write(world(), { id: "mia", name: "Mia", role: "character", portraitLive: `@rig:${RIG}` }, ME, async () => null);
  assert.equal(none.world.entries[0]!.voice, undefined);
});

test("withOwnedLiveVoices leaves the calls it was given alone and skips other tools", async () => {
  const call = { id: "c1", function: { name: "write_entry", arguments: JSON.stringify({ id: "m", portraitLive: RIG }) } };
  const other = { id: "c2", function: { name: "write_variable", arguments: JSON.stringify({ portraitLive: RIG }) } };
  const bad = { id: "c3", function: { name: "write_entry", arguments: "{bad" } };
  const out = await withOwnedLiveVoices(ME, [call, other, bad], owned);
  assert.deepEqual(out[0]!.liveVoice, { id: HERS, name: "Sweet" });
  assert.equal("liveVoice" in call, false);
  assert.equal(out[1], other);
  assert.equal(out[2], bad);
  // a lookup that throws brings no voice
  assert.equal((await withOwnedLiveVoices(ME, [call], async () => { throw new Error("db"); }))[0]!.liveVoice, null);
});
