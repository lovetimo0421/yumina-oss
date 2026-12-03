import test from "node:test";
import assert from "node:assert/strict";
import { getVideoModel, VIDEO_MODELS, computeVideoModelPrice, type VideoAspect } from "@yumina/shared";
import type { StudioChatMessage, StudioImageProposal } from "@/features/studio/lib/types";
import type { StudioMediaToolProposal } from "./studio-media-tool";
import {
  mediaCardOf, mediaCardState, mediaPlacements, parkedPlacement, parkedVideo, patchMediaCard, samePlacement, withMediaCardAnswer, withMediaCardPlaced, withMediaCardReopened,
  withMediaCardSettled, withVideoProgress, withVideoProposal, withVideoResult, type StudioVideoProposal, type VideoProposalEvent,
} from "./studio-media-card";

const image = (over: Partial<StudioImageProposal> = {}): StudioImageProposal => ({
  runId: "run-1", toolCallId: "img-1", prompt: "A glass harbor at dusk", aspectRatio: "2:3", batchSize: 1, model: "m", unitMushies: 30, estimatedMushies: 30,
  status: "pending", ...over,
});
const tool = (over: Partial<StudioMediaToolProposal> = {}): StudioMediaToolProposal => ({
  runId: "run-1", toolCallId: "tool-1", tool: "voice", inputs: { text: "The light is never for the keeper.", voice: "Lily" }, output: "audio", seconds: 10,
  estimatedMushies: 4, status: "pending", ...over,
});
const video = (over: Partial<StudioVideoProposal> = {}): StudioVideoProposal => ({
  runId: "run-1", toolCallId: "vid-1", prompt: "fog lifts over the harbor", model: "h3", aspectRatio: "16:9", resolution: "768p", durationSeconds: 5,
  seconds: 90, estimatedMushies: 420, status: "pending", ...over,
});

test("every status of every proposal is one of the card's five states", () => {
  assert.equal(mediaCardState("pending", 0), "proposal");
  for (const making of ["generating", "running", "stillGenerating", "stillRunning"]) assert.equal(mediaCardState(making, 0), "making", making);
  assert.equal(mediaCardState("done", 1), "done");
  assert.equal(mediaCardState("done", 0), "failed", "a finished run that delivered nothing is not shown as done");
  assert.equal(mediaCardState("failed", 0), "failed");
  assert.equal(mediaCardState("declined", 0), "declined");
});

test("a picture: its words, its shape, the Atelier's price for the count, and where it is meant to go", () => {
  const view = mediaCardOf({ imageProposal: image({ batchSize: 2, placement: { where: "cover" } }) })!;
  assert.equal(view.kind, "image");
  assert.equal(view.source, "image");
  assert.equal(view.state, "proposal");
  assert.equal(view.words, "A glass harbor at dusk");
  assert.equal(view.wordsKey, "prompt");
  assert.equal(view.price, 60);
  assert.equal(view.hint, "2:3 ×2");
  assert.ok(Math.abs(view.ratio - 2 / 3) < 1e-9);
  assert.equal(view.output, "image");
  assert.deepEqual(view.placement, { where: "cover" });
  // 自定义生图 names an SDXL size, and its price is exact.
  const custom = mediaCardOf({ imageProposal: image({ mode: "custom", aspectRatio: "portrait", estimatedMushies: 12, unitMushies: 12 }) })!;
  assert.equal(custom.price, 12);
  assert.match(custom.hint ?? "", /^\d+×\d+$/);
  assert.ok(custom.ratio < 1);
  // Still being drawn after the run let go: the card follows the job itself.
  const late = mediaCardOf({ imageProposal: image({ status: "stillGenerating", jobId: "job-1" }) })!;
  assert.equal(late.state, "making");
  assert.equal(late.watching, true);
  assert.equal(late.jobId, "job-1");
});

test("a workbench run reads as what it makes: a voice line, music, a sound, a 3D model", () => {
  const voice = mediaCardOf({ mediaToolProposal: tool() })!;
  assert.equal(voice.kind, "voice");
  assert.equal(voice.wordsKey, "text");
  assert.equal(voice.words, "The light is never for the keeper.");
  assert.equal(voice.hint, "Lily");
  assert.equal(voice.output, "audio");
  assert.deepEqual(voice.tool, { id: "voice", inputs: { text: "The light is never for the keeper.", voice: "Lily" } });

  const music = mediaCardOf({ mediaToolProposal: tool({ tool: "bgm-mureka", inputs: { prompt: "calm piano at dawn" } }) })!;
  assert.equal(music.kind, "music");
  assert.equal(music.wordsKey, "prompt");
  assert.equal(music.hint, null);

  const sfx = mediaCardOf({ mediaToolProposal: tool({ tool: "sfx", inputs: { prompt: "a door creaks", seconds: 5, loop: false } }) })!;
  assert.equal(sfx.kind, "sfx");
  assert.equal(sfx.hint, "5 s");

  const model = mediaCardOf({ mediaToolProposal: tool({ tool: "to-3d", output: "model3d", inputs: { image: "@asset:pic-1", model: "hunyuan" }, seconds: 270 }) })!;
  assert.equal(model.kind, "model3d");
  assert.equal(model.wordsKey, null, "nothing to rewrite: it is made from the picture");
  assert.equal(model.fromAssetId, "pic-1");
  assert.equal(model.eta, 270);

  const song = mediaCardOf({ mediaToolProposal: tool({ tool: "song-mureka", inputs: { lyrics: "[verse] glass and salt", prompt: "folk" } }) })!;
  assert.equal(song.wordsKey, "lyrics", "the words a song is made from are its lyrics");
});

test("a clip: its length and shape, the picture it opens on, and the wait it takes", () => {
  const view = mediaCardOf({ videoProposal: video({ firstFrame: "@asset:pic-9", placement: { where: "portrait-video", entryId: "mira" } }) })!;
  assert.equal(view.kind, "video");
  assert.equal(view.hint, "5 s · 16:9");
  assert.ok(Math.abs(view.ratio - 16 / 9) < 1e-9);
  assert.equal(view.fromAssetId, "pic-9");
  assert.equal(view.price, 420);
  assert.equal(view.eta, 90);
  assert.deepEqual(view.placement, { where: "portrait-video", entryId: "mira" });
  assert.equal(mediaCardOf({}), null);
});

test("a clip's card follows its three events like the others", () => {
  let n = 0;
  const event: VideoProposalEvent = { ...video(), textContent: "I'll make a short clip of the harbor.", kind: "video", tool: "generate_video" };
  delete (event as { status?: string }).status;
  let messages: StudioChatMessage[] = [{ id: "a", role: "assistant", content: event.textContent, agentRunId: "run-1" }];
  messages = withVideoProposal(messages, event, () => `m${++n}`);
  assert.equal(messages.length, 1, "it hangs on the bubble that holds the assistant's sentence");
  assert.equal(messages[0]!.videoProposal?.status, "pending");
  assert.equal("kind" in messages[0]!.videoProposal!, false);
  messages = withMediaCardAnswer(messages, "vid-1", { approved: true, prompt: "fog lifts at dawn" });
  assert.equal(messages[0]!.videoProposal?.status, "running");
  assert.equal(messages[0]!.videoProposal?.prompt, "fog lifts at dawn", "what the creator wrote is what the card shows being made");
  messages = withVideoProgress(messages, { toolCallId: "vid-1", jobId: "job-1", status: "running", elapsed: 12 });
  assert.equal(mediaCardOf(messages[0]!)!.elapsed, 12);
  messages = withVideoResult(messages, { toolCallId: "vid-1", jobId: "job-1", status: "pending" });
  assert.equal(mediaCardOf(messages[0]!)!.watching, true);
  messages = withMediaCardSettled(messages, "vid-1", { status: "done", assetIds: ["clip-1"], costMushies: 420 });
  const done = mediaCardOf(messages[0]!)!;
  assert.equal(done.state, "done");
  assert.deepEqual(done.assetIds, ["clip-1"]);
  messages = withMediaCardPlaced(messages, "vid-1", { where: "portrait-video", entryId: "mira" });
  assert.deepEqual(mediaCardOf(messages[0]!)!.placed, { where: "portrait-video", entryId: "mira" });
  // A late progress event never reopens a finished card.
  assert.equal(withVideoProgress(messages, { toolCallId: "vid-1", jobId: "job-1", status: "running", elapsed: 99 })[0]!.videoProposal?.status, "done");
});

test("one answer fits every kind, and a failure carries its refund", () => {
  const messages: StudioChatMessage[] = [
    { id: "1", role: "assistant", content: "", imageProposal: image() },
    { id: "2", role: "assistant", content: "", mediaToolProposal: tool() },
    { id: "3", role: "assistant", content: "", videoProposal: video() },
  ];
  assert.equal(withMediaCardAnswer(messages, "img-1", { approved: true, prompt: "wide" })[0]!.imageProposal?.status, "generating");
  assert.equal(withMediaCardAnswer(messages, "img-1", { approved: true, prompt: "wide" })[0]!.imageProposal?.prompt, "wide");
  const ran = withMediaCardAnswer(messages, "tool-1", { approved: true, inputs: { text: "Hello", voice: "Lily" } })[1]!.mediaToolProposal!;
  assert.equal(ran.status, "running");
  assert.deepEqual(ran.inputs, { text: "Hello", voice: "Lily" });
  for (const id of ["img-1", "tool-1", "vid-1"]) {
    const declined = withMediaCardAnswer(messages, id, { approved: false });
    assert.equal(declined.map((m) => mediaCardOf(m)!).find((v) => v.toolCallId === id)!.state, "declined");
  }
  // A yes the server refused before starting: every kind waits for an answer again.
  for (const [index, id] of ["img-1", "tool-1", "vid-1"].entries()) {
    const made = withMediaCardAnswer(messages, id, { approved: true, prompt: "wide" });
    const back = withMediaCardReopened(made, id);
    assert.equal(mediaCardOf(back[index]!)!.state, mediaCardOf(messages[index]!)!.state, id);
  }
  const failed = withMediaCardSettled(messages, "tool-1", { status: "failed", error: "CONTENT_FILTERED", refundMushies: 4 });
  const view = mediaCardOf(failed[1]!)!;
  assert.equal(view.state, "failed");
  assert.equal(view.error, "CONTENT_FILTERED");
  assert.equal(view.refundMushies, 4);
  assert.deepEqual(patchMediaCard(messages, "nobody", (p) => ({ ...p, status: "done" }) as never), messages, "an unknown card changes nothing");
});

const cast = [{ id: "mira", name: "Mira" }, { id: "oren", name: "Oren" }];

test("the places a result can go: the stated one first, then every other its kind fits", () => {
  const cover = mediaPlacements({ kind: "image", placement: { where: "library" } }, cast);
  assert.deepEqual(cover, [{ where: "cover" }, { where: "scene" }, { where: "background" }, { where: "portrait", entryId: "mira" }, { where: "portrait", entryId: "oren" }]);
  const portrait = mediaPlacements({ kind: "image", placement: { where: "portrait", entryId: "oren" } }, cast);
  assert.deepEqual(portrait[0], { where: "portrait", entryId: "oren" }, "what the assistant said it was for is the main button");
  assert.equal(portrait.length, 5);
  assert.equal(portrait.filter((p) => samePlacement(p, { where: "portrait", entryId: "oren" })).length, 1);
  // A character that is no longer on the card: the stated place is gone, so the likeliest one leads.
  assert.deepEqual(mediaPlacements({ kind: "image", placement: { where: "portrait", entryId: "gone" } }, cast)[0], { where: "cover" });
  assert.deepEqual(mediaPlacements({ kind: "video", placement: { where: "library" } }, cast), [{ where: "portrait-video", entryId: "mira" }, { where: "portrait-video", entryId: "oren" }]);
  assert.deepEqual(mediaPlacements({ kind: "video", placement: { where: "library" } }, []), [], "no character, no place for a clip");
  assert.deepEqual(mediaPlacements({ kind: "music", placement: { where: "ambient" } }, cast), [{ where: "ambient" }, { where: "bgm" }]);
  assert.deepEqual(mediaPlacements({ kind: "sfx", placement: { where: "library" } }, cast), [{ where: "sfx" }, { where: "ambient" }]);
  assert.deepEqual(mediaPlacements({ kind: "voice", placement: { where: "library" } }, cast), [{ where: "sfx" }]);
  assert.deepEqual(mediaPlacements({ kind: "model3d", placement: { where: "cover" } }, cast), [], "a 3D model has no place on the board");
});

test("a parked call comes back as the same card after a reload", () => {
  assert.deepEqual(parkedPlacement({ placement: "portrait", placementEntryId: "mira" }), { where: "portrait", entryId: "mira" });
  assert.deepEqual(parkedPlacement({}), { where: "library" });
  const spec = VIDEO_MODELS[0]!;
  const aspect = ((spec.aspects ?? ["16:9"])[0]) as VideoAspect;
  const call = { id: "vid-2", function: { name: "generate_video", arguments: JSON.stringify({ prompt: "the harbor", model: spec.id, aspectRatio: aspect,
    resolution: spec.defaultResolution, durationSeconds: spec.defaultDuration, placement: "portrait-video", placementEntryId: "mira", _sig: "x" }) } };
  const card = parkedVideo(call, "run-2")!;
  assert.equal(card.model, getVideoModel(spec.id)!.id);
  assert.equal(card.estimatedMushies, computeVideoModelPrice(spec, { aspectRatio: aspect, resolution: spec.defaultResolution, durationSeconds: spec.defaultDuration }),
    "the price after a reload is the video studio's formula again");
  assert.deepEqual(card.placement, { where: "portrait-video", entryId: "mira" });
  assert.equal(parkedVideo({ id: "x", function: { name: "generate_image", arguments: "{}" } }, "run"), null);
  assert.equal(parkedVideo({ id: "x", function: { name: "generate_video", arguments: "{" } }, "run"), null);
});
