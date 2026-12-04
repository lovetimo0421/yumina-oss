// The engine keeps its own copies of a few memory types and values that also live in
// @yumina/shared (the engine is Apache-2.0 and cannot import AGPL shared; shared cannot import the
// engine because the game-rt image copies single shared files). This test is what keeps the two
// copies the same: it fails to typecheck when a type differs and fails to run when a value differs.
import assert from "node:assert/strict";
import test from "node:test";
import * as shared from "@yumina/shared";
import * as engine from "@yumina/engine";
import type { ChatMessage as ServerChatMessage } from "./llm/types.js";

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
function same<_T extends true>(): void {}

same<Equal<engine.SessionSummaryMode, shared.SessionSummaryMode>>();
same<Equal<engine.SessionSummaryImplementation, shared.SessionSummaryImplementation>>();
same<Equal<engine.SessionSummaryLanguage, shared.SessionSummaryLanguage>>();
same<Equal<engine.SessionMemory, shared.SessionMemory>>();
same<Equal<typeof engine.SESSION_SUMMARY_LANGUAGES, typeof shared.SESSION_SUMMARY_LANGUAGES>>();
same<Equal<typeof engine.SESSION_SUMMARY_LANGUAGE_PROMPT_NAMES, typeof shared.SESSION_SUMMARY_LANGUAGE_PROMPT_NAMES>>();

// A prompt the engine builds can be handed to the server's providers as it is.
const engineMessage: engine.ChatMessage = { role: "system", content: "" };
const _serverMessage: ServerChatMessage = engineMessage;
void _serverMessage;

test("the engine's memory language values match @yumina/shared", () => {
  assert.deepEqual(engine.SESSION_SUMMARY_LANGUAGES, shared.SESSION_SUMMARY_LANGUAGES);
  assert.deepEqual(engine.SESSION_SUMMARY_LANGUAGE_PROMPT_NAMES, shared.SESSION_SUMMARY_LANGUAGE_PROMPT_NAMES);
});

test("the engine and @yumina/shared normalise a summary language the same way", () => {
  const inputs: unknown[] = [...shared.SESSION_SUMMARY_LANGUAGES, "", "EN", "zh", "zh-hans", null, undefined, 0, {}, []];
  for (const input of inputs) {
    assert.equal(engine.normalizeSessionSummaryLanguage(input), shared.normalizeSessionSummaryLanguage(input));
  }
});
