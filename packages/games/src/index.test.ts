import { describe, it, expect } from "vitest";
import { Card, Yumina, YuminaError, type TokenStore } from "./index.js";

/** A stand-in Yumina host: just enough of the token endpoint and the game API to drive the client. */
function host() {
  const calls: Array<{ url: string; body: unknown; auth: string | null }> = [];
  let refresh = 1;
  let access = 1;
  const turns: Array<(body: Record<string, unknown>) => Response | Record<string, unknown>> = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const auth = (init.headers as Record<string, string> | undefined)?.authorization ?? null;
    const raw = init.body;
    const body = raw instanceof URLSearchParams ? Object.fromEntries(raw) : typeof raw === "string" ? JSON.parse(raw) : null;
    calls.push({ url, body, auth });
    if (url.endsWith("/api/auth/oauth2/token")) {
      const b = body as Record<string, string>;
      if (b.grant_type === "refresh_token" && b.refresh_token !== `r${refresh}`) return json(400, { error: "invalid_grant" });
      refresh++; access++;
      return json(200, { access_token: `a${access}`, refresh_token: `r${refresh}`, expires_in: 900 });
    }
    if (auth !== `Bearer a${access}`) return json(401, { error: { code: "invalid_token", message: "expired" } });
    if (url.endsWith("/turns")) {
      const next = turns.shift();
      const out = next ? next(body as Record<string, unknown>) : turnBody("t1");
      return out instanceof Response ? out : json(200, { turn: out });
    }
    if (url.endsWith("/me")) return json(200, { name: "Farmer", balance: 12 });
    if (url.endsWith("/speech")) return json(200, { speech: { url: "https://yumina.io/cdn/tts/abc", voice: "v1", cached: false, format: "mp3" }, yumina: { cost: 0.4 } });
    return json(404, { error: { code: "not_found", message: "no" } });
  }) as typeof fetch;
  return { calls, fetchImpl, turns, expire: () => { access += 100; }, json };
}
const turnBody = (id: string, extra: Record<string, unknown> = {}) => ({
  id, character: "mira", conversation: "c1", text: "Up since four?", choices: ["Thanks.", "Strong.", "How much?"],
  outputs: { friendship_delta: 5 }, action: { id: "give_item", params: { item: "coffee" }, status: "accepted" },
  memory: { head: id }, model: "m", yumina: { cost: 0.3, balance: 11.7 }, ...extra,
});
const store = (initial: string | null): TokenStore & { value: string | null } => {
  const s = { value: initial, load: () => s.value, save: (t: string | null) => { s.value = t; } };
  return s;
};
const client = (h: ReturnType<typeof host>, tokens = store("r1")) => new Yumina({ clientId: "ym_test", language: "en", fetch: h.fetchImpl, tokenStore: tokens });

describe("@yumina.io/games", () => {
  it("runs a turn: the line, replies, outputs, a checked action, cost, and the memory head for the save", async () => {
    const h = host();
    const yumina = client(h);
    const turn = await yumina.character("mira", Card.inline({ name: "Mira", entries: [{ content: "You are Mira." }] }))
      .say("Morning!", { inputs: { hearts: 3 }, allow: ["give_item"], period: "spring-3" });
    expect(turn.text).toBe("Up since four?");
    expect(turn.choices).toHaveLength(3);
    expect(turn.action).toEqual({ id: "give_item", params: { item: "coffee" }, accepted: true });
    expect(turn.cost).toBe(0.3);
    expect(yumina.memory.head).toBe("t1");
    const sent = h.calls.find((c) => c.url.endsWith("/turns"))!.body as Record<string, unknown>;
    expect(sent).toMatchObject({ character: "mira", text: "Morning!", inputs: { hearts: 3 }, allow: ["give_item"], period: "spring-3", language: "en", memory: { head: null } });
    expect(sent.stream).toBeUndefined();
  });

  it("keeps the newest refresh token, and refreshes once when the access token has expired", async () => {
    const h = host();
    const tokens = store("r1");
    const yumina = client(h, tokens);
    await yumina.me();
    expect(tokens.value).toBe("r2");
    h.expire();
    expect(await yumina.me()).toMatchObject({ name: "Farmer" });
    expect(tokens.value).toBe("r3");
    expect(h.calls.filter((c) => c.url.endsWith("/token"))).toHaveLength(2);
  });

  it("says the player must sign in when there is no sign-in or it was revoked", async () => {
    const h = host();
    await expect(client(h, store(null)).me()).rejects.toMatchObject({ code: "not_signed_in", needsSignIn: true });
    const stale = store("gone");
    await expect(client(h, stale).me()).rejects.toBeInstanceOf(YuminaError);
    expect(stale.value).toBeNull();
    expect(await client(h, stale).isSignedIn()).toBe(false);
  });

  it("carries the conversation and the save's head, and reports what the game did with an action on the next turn", async () => {
    const h = host();
    const yumina = client(h);
    const mira = yumina.character("mira", Card.hub("card-1"));
    const first = await mira.say("Anything warm?");
    mira.report(first, false, "backpack full");
    h.turns.push(() => turnBody("t2", { action: null }));
    await mira.say("Oh.");
    const second = h.calls.filter((c) => c.url.endsWith("/turns"))[1]!.body as Record<string, unknown>;
    expect(second).toMatchObject({
      card: { id: "card-1" }, conversation: "c1", memory: { head: "t1" },
      results: [{ turnId: "t1", action: "give_item", applied: false, note: "backpack full" }],
    });
    // Loading an older save hands back its head; walking away starts a new conversation.
    yumina.memory.load("older");
    mira.endConversation();
    h.turns.push(() => turnBody("t3"));
    await mira.say("Hello again.");
    const third = h.calls.filter((c) => c.url.endsWith("/turns"))[2]!.body as Record<string, unknown>;
    expect(third.memory).toEqual({ head: "older" });
    expect(third.conversation).toBeUndefined();
    expect(third.results).toBeUndefined();
  });

  it("a refused action is not accepted and says why; a save from another account starts its memory fresh", async () => {
    const h = host();
    const yumina = client(h);
    yumina.memory.load("someone-elses");
    h.turns.push(() => h.json(409, { error: { code: "unknown_head", message: "not yours" } }));
    h.turns.push((body) => turnBody("t9", { action: { id: "give_item", params: { item: "coffee" }, status: "rejected", code: "limit", reason: "already done once" }, choices: [], sentHead: (body.memory as { head: unknown }).head }));
    const turn = await yumina.character("mira", Card.hub("c")).say("One more?");
    expect(turn.action).toMatchObject({ accepted: false, code: "limit", reason: "already done once" });
    expect(turn.raw.sentHead).toBeNull();
    expect(yumina.memory.head).toBe("t9");
  });

  it("streams the clean line as it is written, then resolves with the final turn", async () => {
    const h = host();
    const sse = [
      'event: text\ndata: {"delta":"Up since"}\n\n',
      'event: text\ndata: {"delta":" four?"}\n\nevent: text\ndata: {"replace":"Up since four?"}\n\n',
      'event: line\ndata: {"text":"Up since four?"}\n\n',
      `event: turn\ndata: ${JSON.stringify({ turn: turnBody("t5") })}\n\n`,
    ];
    h.turns.push(() => new Response(new ReadableStream({ start(c) { for (const part of sse) c.enqueue(new TextEncoder().encode(part)); c.close(); } }), { status: 200, headers: { "content-type": "text/event-stream" } }));
    const seen: string[] = [];
    let line = "";
    const turn = await client(h).character("mira", Card.hub("c")).say("Morning!", { onText: (t) => seen.push(t), onLine: (t) => { line = t; } });
    expect(seen).toEqual(["Up since", "Up since four?", "Up since four?"]);
    expect(line).toBe("Up since four?");
    expect(turn.id).toBe("t5");
    expect((h.calls.find((c) => c.url.endsWith("/turns"))!.body as Record<string, unknown>).stream).toBe(true);
  });

  it("sends one turn at a time, and names what the player needs when a call fails", async () => {
    const h = host();
    const yumina = client(h);
    const mira = yumina.character("mira", Card.hub("c"));
    h.turns.push(() => turnBody("t1"), () => turnBody("t2"));
    await Promise.all([mira.say("one"), mira.say("two")]);
    const sent = h.calls.filter((c) => c.url.endsWith("/turns")).map((c) => c.body as Record<string, unknown>);
    // The second waited for the first: it carries the head the first one returned.
    expect(sent.map((b) => [b.text, (b.memory as { head: unknown }).head])).toEqual([["one", null], ["two", "t1"]]);
    h.turns.push(() => h.json(402, { error: { code: "insufficient_balance", message: "out of mushies" } }));
    await expect(mira.say("three")).rejects.toMatchObject({ status: 402, needsMushies: true, needsSignIn: false });
  });

  it("has a line read aloud", async () => {
    const h = host();
    expect(await client(h).speak("Up since four?", { voice: "v1" })).toEqual({ url: "https://yumina.io/cdn/tts/abc", voice: "v1", cached: false, format: "mp3", cost: 0.4 });
  });

  it("talks to your own server with no sign-in, naming the game so its memory stays its own", async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      seen.push({ url: String(input), headers: (init.headers ?? {}) as Record<string, string> });
      return new Response(JSON.stringify({ name: "Local player", balance: null, plan: "self-hosted" }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const yumina = new Yumina({ clientId: "my-game", baseUrl: "http://localhost:3000", selfHosted: true, fetch: fetchImpl });
    expect(await yumina.isSignedIn()).toBe(true);
    expect((await yumina.me()).plan).toBe("self-hosted");
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("http://localhost:3000/api/ai/v1/me");
    expect(seen[0]!.headers["x-yumina-game"]).toBe("my-game");
    expect(seen[0]!.headers.authorization).toBeUndefined();
  });

  it("plays a whole world: opens it, sends each turn with the session it holds, and calls a declared AI by name", async () => {
    const sent: Array<{ path: string; body: Record<string, unknown> }> = [];
    let n = 0;
    const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = String(input).replace("http://localhost:3000/api/ai/v1", "");
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      sent.push({ path, body });
      const session = { version: 1, state: { variables: { trust: ++n } }, history: [] };
      const out = path === "/worlds/open" ? { session, events: [{ type: "line", speaker: null, voice: null, text: "Rain on the windows." }], ais: [{ id: "story", name: "Story" }] }
        : path === "/worlds/turns" ? { session, events: [{ type: "line", speaker: "Mira", voice: "mira", text: "Cocoa. Sit." }] }
        : { session, answer: { text: "Great luck", fields: { number: 7 }, fallback: false }, skipped: null, events: [] };
      return new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const yumina = new Yumina({ clientId: "saloon", baseUrl: "http://localhost:3000", selfHosted: true, language: "en", fetch: fetchImpl });
    const world = yumina.world(Card.hub("card-1"));
    expect((await world.open()).events[0]).toMatchObject({ text: "Rain on the windows." });
    const turn = await world.say("Evening.", { scene: { scene: "the bar" } });
    expect(turn.events[0]).toMatchObject({ speaker: "Mira", text: "Cocoa. Sit." });
    expect(turn.variables.trust).toBe(2);
    const called = await world.callAi("Fortune Mushroom", "Will it rain?");
    expect(called.answer?.fields.number).toBe(7);
    expect(sent.map((s) => s.path)).toEqual(["/worlds/open", "/worlds/turns", "/worlds/ai"]);
    expect(sent[0]!.body.session).toBeUndefined();
    expect(sent[1]!.body).toMatchObject({ card: { id: "card-1" }, text: "Evening.", language: "en", scene: { scene: "the bar" }, session: { state: { variables: { trust: 1 } } } });
    expect(sent[2]!.body).toMatchObject({ ai: "Fortune Mushroom", input: "Will it rain?", session: { state: { variables: { trust: 2 } } } });
    // A loaded save puts its session back.
    world.session = null;
    await world.say("New game.");
    expect(sent[3]!.body.session).toBeUndefined();
  });

  it("asks the world whether anyone speaks up, keeps the session it gets back, and asks nothing before a world is open", async () => {
    const sent: Array<{ path: string; body: Record<string, unknown> }> = [];
    const answers = [
      { session: { version: 1, state: { variables: { corrosion: 0 } }, history: [] }, events: [], ais: [] },
      { reason: "not-due", speaker: null, spoke: false, events: [], session: { version: 1, state: { variables: { corrosion: 0 }, metadata: {} }, history: [] }, yumina: { cost: 0 } },
      { reason: null, speaker: { id: "walls", name: "The Walls" }, spoke: true, events: [{ type: "line", speaker: "The Walls", voice: "walls", text: "The timbers tick." }], session: { version: 1, state: { variables: { corrosion: 5 } }, history: [] }, yumina: { cost: 0.2 } },
    ];
    const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      sent.push({ path: String(input).replace("http://localhost:3000/api/ai/v1", ""), body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return new Response(JSON.stringify(answers.shift()), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const yumina = new Yumina({ clientId: "mine", baseUrl: "http://localhost:3000", selfHosted: true, language: "en", fetch: fetchImpl });
    const world = yumina.world(Card.hub("card-1"));
    expect(await world.quiet()).toMatchObject({ spoke: false, reason: "none" });
    expect(sent).toHaveLength(0);

    await world.open();
    expect(await world.quiet({ scene: { scene: "shaft 3" } })).toMatchObject({ spoke: false, reason: "not-due", events: [] });
    const spoke = await world.quiet();
    expect(spoke).toMatchObject({ spoke: true, speaker: { name: "The Walls" }, cost: 0.2 });
    expect(spoke.variables.corrosion).toBe(5);
    expect(sent.map((s) => s.path)).toEqual(["/worlds/open", "/worlds/quiet", "/worlds/quiet"]);
    expect(sent[1]!.body).toMatchObject({ card: { id: "card-1" }, scene: { scene: "shaft 3" } });
    expect(sent[1]!.body.language).toBeUndefined();
  });

  it("keeps one object for the save file: the characters' memory and every world's session, and restores both", async () => {
    let n = 0;
    const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = String(input).replace("http://localhost:3000/api/ai/v1", "");
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      n += 1;
      const session = { version: 1, state: { variables: { step: n } }, history: [] };
      const out = path === "/turns"
        ? { turn: { id: `t${n}`, character: "mira", conversation: "c1", text: "Hi.", choices: [], outputs: {}, action: null, memory: { head: `t${n}` }, model: "m", yumina: { cost: 0, balance: null }, sentHead: (body.memory as { head: unknown }).head } }
        : { session, events: [], ais: [], sentSession: body.session ?? null };
      return new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const make = () => new Yumina({ clientId: "inn", baseUrl: "http://localhost:3000", selfHosted: true, fetch: fetchImpl });

    const yumina = make();
    const town = yumina.world(Card.id("town-card"));
    const cellar = yumina.world(Card.inline({ name: "Cellar" }), "cellar");
    expect(yumina.save()).toEqual({ v: 1, memory: null, worlds: {} });
    await yumina.character("mira", Card.id("mira-card")).say("Hello");
    await town.open();
    await cellar.open();
    const saved = JSON.parse(JSON.stringify(yumina.save())) as ReturnType<typeof yumina.save>;
    expect(saved).toMatchObject({ v: 1, memory: "t1", worlds: { "town-card": { state: { variables: { step: 2 } } }, cellar: { state: { variables: { step: 3 } } } } });

    // The same game started again: load first, then create what it needs.
    const again = make();
    again.load(saved);
    expect(again.memory.head).toBe("t1");
    expect(again.world(Card.id("town-card")).session).toMatchObject({ state: { variables: { step: 2 } } });
    // A world this run never creates is still carried into the next save.
    expect(again.save().worlds.cellar).toMatchObject({ state: { variables: { step: 3 } } });

    // A new game clears both.
    again.load(null);
    expect(again.save()).toEqual({ v: 1, memory: null, worlds: {} });
    expect(Card.id("x")).toEqual(Card.hub("x"));
  });

  it("streams a world turn: each line as it is written, each AI's events as it finishes, then the same result as a plain turn", async () => {
    const sse = (blocks: Array<[string, unknown]>) => new Response(new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        for (const [event, data] of blocks) controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        controller.close();
      },
    }), { status: 200, headers: { "content-type": "text/event-stream" } });
    const line1 = { type: "line", speaker: null, voice: null, text: "The fire pops." };
    const line2 = { type: "line", speaker: "Mira", voice: "mira", text: "Cocoa. Sit." };
    const session = { version: 1, state: { variables: { trust: 1 } }, history: [] };
    let sentBody: Record<string, unknown> = {};
    const fetchImpl = (async (_input: RequestInfo | URL, init: RequestInit = {}) => {
      sentBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      return sse([
        ["text", { ai: null, speaker: null, delta: "The fire " }], ["text", { ai: null, speaker: null, delta: "pops." }],
        ["events", { events: [line1] }],
        ["text", { ai: "mira", speaker: "Mira", delta: "Coc" }], ["text", { ai: "mira", speaker: "Mira", replace: "Cocoa. Sit." }],
        ["events", { events: [line2] }],
        ["done", { events: [line1, line2], session, yumina: { cost: 0.4, balance: 9.6 } }],
      ]);
    }) as typeof fetch;
    const yumina = new Yumina({ clientId: "inn", baseUrl: "http://localhost:3000", selfHosted: true, fetch: fetchImpl });
    const world = yumina.world(Card.id("town"));
    const typed: string[] = [];
    const arrived: string[] = [];
    const turn = await world.say("Evening.", {
      onText: (line, speaker) => typed.push(`${speaker ?? "narrator"}: ${line}`),
      onEvents: (events) => arrived.push(...events.map((e) => (e.type === "line" ? e.text : e.type))),
    });
    expect(sentBody.stream).toBe(true);
    expect(typed).toEqual(["narrator: The fire ", "narrator: The fire pops.", "Mira: Coc", "Mira: Cocoa. Sit."]);
    expect(arrived).toEqual(["The fire pops.", "Cocoa. Sit."]);
    expect(turn.events).toEqual([line1, line2]);
    expect(turn).toMatchObject({ cost: 0.4, balance: 9.6, variables: { trust: 1 } });
    expect(yumina.save().worlds.town).toEqual(session);

    // A turn that fails mid-stream throws, with the server's own message.
    const failing = new Yumina({ clientId: "inn", baseUrl: "http://localhost:3000", selfHosted: true, fetch: (async () => sse([["error", { error: { code: "own_key_rejected", message: "Your API key was turned down." } }]])) as typeof fetch });
    await expect(failing.world(Card.id("town")).say("Hi", { onText: () => {} })).rejects.toMatchObject({ code: "own_key_rejected" });
  });
});
