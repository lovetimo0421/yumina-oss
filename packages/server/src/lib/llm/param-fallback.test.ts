import { test } from "node:test";
import assert from "node:assert/strict";
import { parseUnsupportedParam, parseUnsupportedParams, stripParamsFromBody } from "./param-fallback.js";

test("Google's Unknown name errors yield every refused field, escaped quotes included", () => {
  const raw = '[{ "error": { "code": 400, "message": "Invalid JSON payload received. Unknown name \\"frequency_penalty\\": Cannot find field.\nInvalid JSON payload received. Unknown name \\"presence_penalty\\": Cannot find field." } }]';
  assert.deepEqual(parseUnsupportedParams(raw), ["frequency_penalty", "presence_penalty"]);
  assert.deepEqual(parseUnsupportedParams('Unknown name "topP": Cannot find field.'), ["top_p"]);
});

test("the single-name patterns still count, without duplicates", () => {
  assert.deepEqual(parseUnsupportedParams("Unsupported parameter: 'max_tokens' is not supported with this model."), ["max_tokens"]);
  assert.equal(parseUnsupportedParam("Unsupported parameter: 'max_tokens'"), "max_tokens");
  assert.deepEqual(parseUnsupportedParams("something else went wrong"), []);
  assert.deepEqual(parseUnsupportedParams(""), []);
});

test("stripParamsFromBody drops only what the body carries, null when nothing", () => {
  const body = { model: "m", messages: [], frequency_penalty: 0.2, temperature: 1 };
  assert.deepEqual(stripParamsFromBody(body, ["frequency_penalty", "presence_penalty"]), { model: "m", messages: [], temperature: 1 });
  assert.equal(stripParamsFromBody(body, ["presence_penalty"]), null);
  assert.equal("frequency_penalty" in body, true);
});
