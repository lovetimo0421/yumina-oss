import assert from "node:assert/strict";
import test from "node:test";
import { RESTART_ERROR, runSideCall } from "./side-call-retry";

const text = (c: string) => `event: text\ndata: ${JSON.stringify({ content: c })}\n\n`;
const done = (c: string) => `event: done\ndata: ${JSON.stringify({ content: c, usage: {} })}\n\n`;
const restart = `event: error\ndata: ${JSON.stringify({ error: "The server is restarting", code: "SERVER_RESTART" })}\n\n`;
const sse = (body: string, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/event-stream" } });
const json = (o: unknown, status: number) => new Response(JSON.stringify(o), { status });

async function run(replies: Array<() => Response | Promise<Response>>) {
  const deltas: string[] = [];
  let result: { done?: string; error?: string } = {};
  let sends = 0;
  await runSideCall({
    send: async () => replies[sends++]!(),
    callbacks: { onDelta: (t) => deltas.push(t), onDone: (t) => { result = { done: t }; }, onError: (e) => { result = { error: e }; } },
    sleep: async () => {},
  });
  return { deltas: deltas.filter(Boolean), pings: deltas.filter((d) => d === "").length, result, sends };
}

test("a normal call streams and finishes once", async () => {
  const r = await run([() => sse(text("a") + text("b") + done("ab"))]);
  assert.deepEqual(r.result, { done: "ab" });
  assert.deepEqual(r.deltas, ["a", "b"]);
  assert.equal(r.sends, 1);
});

test("a deploy during the think: sent again, the card only sees the new reply", async () => {
  const r = await run([() => sse(restart), () => sse(text("code") + done("code"))]);
  assert.deepEqual(r.result, { done: "code" });
  assert.deepEqual(r.deltas, ["code"]);
  assert.equal(r.sends, 2);
  assert.ok(r.pings > 0, "keeps the sandbox's call alive while waiting");
});

test("a stream that just ends, a network error and a 503 are all sent again", async () => {
  const r = await run([
    () => sse(""),
    () => { throw new TypeError("Failed to fetch"); },
    () => json({ error: "Service Unavailable" }, 503),
    () => sse(done("ok")),
  ]);
  assert.deepEqual(r.result, { done: "ok" });
  assert.equal(r.sends, 4);
});

test("cut after text already showed: the retry's text is not streamed twice, the full reply still arrives", async () => {
  const r = await run([() => sse(text("first half")), () => sse(text("new ") + text("reply") + done("new reply"))]);
  assert.deepEqual(r.deltas, ["first half"]);
  assert.deepEqual(r.result, { done: "new reply" });
});

test("gives up after three retries with a clear error", async () => {
  const r = await run([() => sse(restart), () => sse(restart), () => sse(restart), () => sse(restart)]);
  assert.deepEqual(r.result, { error: RESTART_ERROR });
  assert.equal(r.sends, 4);
});

test("real failures are not retried", async () => {
  const r = await run([() => sse(`event: error\ndata: ${JSON.stringify({ error: "Model refused" })}\n\n`)]);
  assert.deepEqual(r.result, { error: "Model refused" });
  const r2 = await run([() => json({ error: "Not enough mushies" }, 402)]);
  assert.deepEqual(r2.result, { error: "Not enough mushies" });
  assert.equal(r2.sends, 1);
});

test("a busy slot only counts as a switchover on a retry", async () => {
  const first = await run([() => json({ error: "Too many", code: "CONCURRENT_LIMIT" }, 429)]);
  assert.deepEqual(first.result, { error: "Too many" });
  const retry = await run([() => sse(restart), () => json({ error: "Too many", code: "CONCURRENT_LIMIT" }, 429), () => sse(done("ok"))]);
  assert.deepEqual(retry.result, { done: "ok" });
});

test("out of tries on a busy server: the card hears the server's own reason", async () => {
  const busy = () => json({ error: "The database is busy. Please retry." }, 503);
  const r = await run([busy, busy, busy, busy]);
  assert.deepEqual(r.result, { error: "The database is busy. Please retry." });
});
