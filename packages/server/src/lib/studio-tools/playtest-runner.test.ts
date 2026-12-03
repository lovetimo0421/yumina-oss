import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { Hono } from "hono";

let preferences: Record<string, unknown> = {};
const requests: Record<string, unknown>[] = [];
mock.module(new URL("../../db/index.ts", import.meta.url).href, {
  namedExports: { db: { select: () => ({ from: () => ({ where: () => ({
    limit: async () => [{ id: "creator", preferences }],
  }) }) }) } },
});
const sessionRoutes = new Hono().post("/", c => c.json({ data: { id: "test-session" } }));
const messageRoutes = new Hono().post("/sessions/:sessionId/messages", async c => {
  const body = await c.req.json();
  requests.push(body);
  // Reproduce the production default-model plan failure if model is omitted.
  if (!body.model || body.model === "anthropic/claude-sonnet-4.6") {
    return c.json({ error: "anthropic/claude-sonnet-4.6 requires the Platinum plan or higher." }, 403);
  }
  // The 2026-11-29 refusal: the turn route flags it and names the model.
  if (body.model === "google/gemini-4-argon") {
    const done = { content: "我无法继续这个故事。根据安全准则，我不能生成这类内容。", model: body.model, refusal: true, state: { turn: 1 } };
    return new Response(`event: done\ndata: ${JSON.stringify(done)}\n\n`, { headers: { "content-type": "text/event-stream" } });
  }
  if (body.model === "test/unflagged") {
    const done = { content: "I can't continue this story. It goes against my content policy as an AI assistant.", state: { turn: 1 } };
    return new Response(`event: done\ndata: ${JSON.stringify(done)}\n\n`, { headers: { "content-type": "text/event-stream" } });
  }
  return new Response('event: done\ndata: {"content":"ok","state":{"turn":1}}\n\n', {
    headers: { "content-type": "text/event-stream" },
  });
});
mock.module(new URL("../../routes/sessions.ts", import.meta.url).href, { namedExports: { sessionRoutes } });
mock.module(new URL("../../routes/messages.ts", import.meta.url).href, { namedExports: { messageRoutes } });
const { refusalNote, resolvePlaytestModel, runPlaytest, summarizePlaytest } = await import("./playtest-runner.js");

test("a refused reply ends the playtest and the summary names the model that refused", async () => {
  preferences = { aiConfig: { selectedModel: "google/gemini-4-argon" } };
  requests.length = 0;
  const result = await runPlaytest({ userId: "creator", worldId: "card", moves: ["hello", "continue", "again"] });
  // The next moves would only be refused again: one turn, then stop.
  assert.equal(result.turns.length, 1);
  assert.equal(requests.length, 1);
  assert.equal(result.turns[0]?.refusal, true);
  assert.equal(result.turns[0]?.model, "google/gemini-4-argon");
  const summary = summarizePlaytest(result);
  assert.match(summary, /REFUSED by google\/gemini-4-argon/);
  assert.match(summary, /story model google\/gemini-4-argon refused to write turn 1/);
  assert.match(summary, /Stop playing/);
  assert.match(summary, /pick another play model/);
});

test("a refusal the turn route did not flag is still caught from the text", async () => {
  preferences = { aiConfig: { selectedModel: "test/unflagged" } };
  const result = await runPlaytest({ userId: "creator", worldId: "card", moves: ["hello", "continue"] });
  assert.equal(result.turns.length, 1);
  assert.equal(result.turns[0]?.refusal, true);
  // No model in the done event: the note names the model the moves were sent with.
  assert.match(refusalNote(result) ?? "", /story model test\/unflagged refused/);
});

test("an ordinary reply carries no refusal note", async () => {
  preferences = { aiConfig: { selectedModel: "openrouter/free" } };
  const result = await runPlaytest({ userId: "creator", worldId: "card", moves: ["hello"] });
  assert.equal(result.turns[0]?.refusal, undefined);
  assert.doesNotMatch(summarizePlaytest(result), /REFUSED/);
});

test("a playtest model is checked against the play catalog", () => {
  assert.deepEqual(resolvePlaytestModel(undefined), {});
  assert.deepEqual(resolvePlaytestModel("  "), {});
  assert.deepEqual(resolvePlaytestModel("z-ai/glm-4.6"), { model: "z-ai/glm-4.6" });
  // As the creator says it: "继续以glm4.6测试".
  assert.deepEqual(resolvePlaytestModel("glm4.6"), { model: "z-ai/glm-4.6" });
  assert.deepEqual(resolvePlaytestModel("GLM 4.6"), { model: "z-ai/glm-4.6" });
  assert.match(resolvePlaytestModel("made-up/model-9").error ?? "", /not a play model/);
  assert.match(resolvePlaytestModel("glm").error ?? "", /Did you mean/);
  // A retired id plays on its successor, as a saved selection does.
  const kimi = resolvePlaytestModel("moonshotai/kimi-k2.5");
  assert.ok(kimi.model && kimi.model !== "moonshotai/kimi-k2.5" && !kimi.error);
  assert.match(resolvePlaytestModel(42).error ?? "", /model must be/);
});

test("automatic playtest uses the selected player model for every turn", async () => {
  preferences = { aiConfig: { selectedModel: "anthropic/claude-sonnet-4.6" } };
  requests.length = 0;
  const result = await runPlaytest({ userId: "creator", worldId: "card", moves: ["hello", "continue"], model: "deepseek/deepseek-v3.2" });
  assert.equal(result.turns.length, 2);
  assert.ok(result.turns.every(turn => turn.reply === "ok" && !turn.error));
  assert.deepEqual(requests.map(body => body.model), ["deepseek/deepseek-v3.2", "deepseek/deepseek-v3.2"]);
});

test("older tasks inherit the account's saved play model", async () => {
  preferences = { aiConfig: { selectedModel: "openrouter/free" } };
  requests.length = 0;
  const result = await runPlaytest({ userId: "creator", worldId: "card", moves: ["hello"] });
  assert.equal(result.turns[0]?.reply, "ok");
  assert.equal(requests[0]?.model, "openrouter/free");
});

test("missing model fails before a turn rather than selecting a premium default", async () => {
  for (const selectedModel of [undefined, null, 42, ""]) {
    preferences = { aiConfig: { selectedModel } };
    requests.length = 0;
    await assert.rejects(runPlaytest({ userId: "creator", worldId: "card", moves: ["hello"] }), /Choose a play model/);
    assert.equal(requests.length, 0);
  }
});

test("an explicitly chosen restricted model still reports its plan error without switching models", async () => {
  preferences = { aiConfig: { selectedModel: "openrouter/free" } };
  requests.length = 0;
  const result = await runPlaytest({ userId: "creator", worldId: "card", moves: ["hello", "continue"], model: "anthropic/claude-sonnet-4.6" });
  assert.equal(result.turns.length, 1);
  assert.match(result.turns[0]?.error ?? "", /requires the Platinum/);
  assert.equal(requests[0]?.model, "anthropic/claude-sonnet-4.6");
});
