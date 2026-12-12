import { test } from "node:test";
import assert from "node:assert/strict";
import { LOCAL_REPLY_CAP_DEFAULT, localReplyCapChoices, shownLocalReplyCap } from "./reply-cap";

test("a model is offered caps up to half the window it runs at", () => {
  assert.deepEqual(localReplyCapChoices(undefined), [2048, 4096, 8192, 16_384]);
  assert.deepEqual(localReplyCapChoices(32_768), [2048, 4096, 8192, 16_384]);
  // A model that advertises more than we ever pack still runs at 32K here.
  assert.deepEqual(localReplyCapChoices(262_144), [2048, 4096, 8192, 16_384]);
  // LM Studio's default 8K window.
  assert.deepEqual(localReplyCapChoices(8192), [2048, 4096]);
  assert.deepEqual(localReplyCapChoices(4096), [2048]);
  // Smaller than the default allows: the default is still what the server sends.
  assert.deepEqual(localReplyCapChoices(2048), [LOCAL_REPLY_CAP_DEFAULT]);
});

test("the cap shown is the saved one, or the largest the model's window still allows", () => {
  const big = localReplyCapChoices(32_768);
  assert.equal(shownLocalReplyCap(undefined, big), LOCAL_REPLY_CAP_DEFAULT);
  assert.equal(shownLocalReplyCap(8192, big), 8192);
  // The model was reloaded at 8K after the player picked 16K for it.
  assert.equal(shownLocalReplyCap(16_384, localReplyCapChoices(8192)), 4096);
  assert.equal(shownLocalReplyCap(1000, big), 2048);
});
