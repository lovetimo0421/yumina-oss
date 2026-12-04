import assert from "node:assert/strict";
import test from "node:test";
import { providerBusyDetail } from "../../sandbox/chat/error-codes";

test("the provider's words show only behind the server's busy code", () => {
  const said = "Custom provider error (429): you have used up your daily free allocation";
  assert.equal(providerBusyDetail(said, "UPSTREAM_UNAVAILABLE"), said);
  assert.equal(providerBusyDetail(said, null), "");
  assert.equal(providerBusyDetail(said, "CONTENT_FILTER"), "");
});

test("our own fixed busy line adds nothing under the localized one", () => {
  assert.equal(providerBusyDetail("The model provider is busy right now. Tap retry in a moment, or switch models.", "UPSTREAM_UNAVAILABLE"), "");
  assert.equal(providerBusyDetail("", "UPSTREAM_UNAVAILABLE"), "");
});

test("a provider's JSON body shows as its sentence, after the status", () => {
  const raw = 'Custom provider error (429): {"errors":[{"message":"AiError: Capacity temporarily exceeded, please try again. (3040)","code":3040}],"success":false}';
  assert.equal(providerBusyDetail(raw, "UPSTREAM_UNAVAILABLE"), "429: AiError: Capacity temporarily exceeded, please try again. (3040)");
});
