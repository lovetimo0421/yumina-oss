/**
 * @yumina.io/games — AI characters in your game.
 *
 * The player signs in with their Yumina account, and their own balance (or
 * their own key) pays for the AI, so a game ships with no model key in it and
 * its developer gets no AI bill. A character turn is one call: who is
 * speaking, what the player said, what the game knows right now. Back come
 * the line, three replies in the player's voice, the values the game reads,
 * and at most one action the game may apply under its own rules.
 *
 * Runs in browsers and in Node 18+, with no dependencies. Everything it does
 * is plain HTTPS against a Yumina host (docs/developers/http.md).
 */

export interface YuminaOptions {
  /** Your game's id from the developer console (`ym_…`). On your own server, any short name for the game. */
  clientId: string;
  /**
   * `baseUrl` is your own Yumina server (the open-source edition). There is no sign-in and no
   * balance: it answers the machine it runs on, with the API keys set in its Settings, and
   * `Card.hub(id)` names a card made in its editor.
   */
  selfHosted?: boolean;
  /**
   * Ask the player, at sign-in, to let this game make pictures, sound, video and 3D with their Yumina
   * account (`picture()`, `music()`, `media()`). Leave it out for a game that makes neither: players are asked for less.
   */
  media?: boolean;
  /** The reply language, e.g. "en", "zh-Hans", "ja". */
  language?: string;
  /** The Yumina host. Defaults to https://yumina.io. */
  baseUrl?: string;
  /** Where the refresh token is kept. Defaults to localStorage in a browser, memory elsewhere. */
  tokenStore?: TokenStore;
  /** A fetch to use in place of the global one. */
  fetch?: typeof fetch;
}

export interface TokenStore {
  load(): string | null | undefined | Promise<string | null | undefined>;
  save(token: string | null): void | Promise<void>;
}

export type CardRef = { id: string } | { world: Record<string, unknown> };

/** Which card a character runs: one published on Yumina, or one your game builds. */
export const Card = {
  /** A card made in Yumina's editor, by its id: published for your game on yumina.io, or any card in your own server's editor. */
  id(id: string): CardRef { return { id }; },
  /** The same as `Card.id`. Kept for code written before it. */
  hub(id: string): CardRef { return { id }; },
  inline(world: Record<string, unknown>): CardRef { return { world }; },
};

export type AllowEntry = string | { id: string; params?: Record<string, { enum?: string[]; min?: number; max?: number }> };

export interface SayOptions {
  /** Values for your manifest's inputs, right now. */
  inputs?: Record<string, unknown>;
  /** Actions your rules allow this turn. Left out, every action is allowed; `[]` allows none. */
  allow?: AllowEntry[];
  /** Why an action is out right now, by action id. The character declines with it. */
  blocked?: Record<string, string>;
  /** Your game's current day, week or run, for per-period limits. */
  period?: string;
  /** A model id from `models()`. Left out, the player's own choice. */
  model?: string;
  /** Called with the clean line so far as it streams. */
  onText?: (line: string) => void;
  /** Called once with the whole line, before the turn resolves. */
  onLine?: (line: string) => void;
  signal?: AbortSignal;
}

export interface TurnAction {
  id: string;
  params: Record<string, string | number | boolean>;
  /** True: apply it under your own rules. False: never apply it. */
  accepted: boolean;
  code?: "limit" | "not_allowed" | "invalid_params" | "unknown_action" | "said_not_done";
  reason?: string;
  /** With `said_not_done`: what the character's words handed over. */
  said?: string;
}

export interface Turn {
  id: string;
  character: string;
  conversation: string;
  text: string;
  /** Replies in the player's voice. Empty after a refused action. */
  choices: string[];
  outputs: Record<string, string | number | boolean>;
  action: TurnAction | null;
  memory: { head: string };
  model: string | null;
  /** What the turn cost the player, and their balance after it, when the host reports them. */
  cost: number | null;
  balance: number | null;
  /** The turn as the host sent it. */
  raw: Record<string, unknown>;
}

export interface QrLink {
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  /** `rows[r][c] === "1"` is a dark square; draw a light border of 4 squares around it. */
  qr: { size: number; rows: string[] };
  /** Resolves once the player has signed in. Rejects if they refuse or the code expires. */
  wait(): Promise<void>;
  cancel(): void;
}

/** What an open microphone hears, as it happens. */
export type ListenEvent =
  /** The session is open; `model` is the transcription model in use. */
  | { k: "ready"; model: string }
  /** Input loudness, 0 to 1, for an "I'm listening" ring. */
  | { k: "level"; v: number }
  /** The player started speaking. */
  | { k: "speech" }
  /** The player stopped speaking. */
  | { k: "pause" }
  /** The words so far for one utterance; `id` stays the same until its `final`. */
  | { k: "partial"; id: string; text: string }
  /** One utterance, finished. This is what to send as the player's line. */
  | { k: "final"; id: string; text: string };

export type ListenResult = { ok: true } | { ok: false; reason: "busy" | "unsupported" | "denied" | "unavailable" | "rate-limited" | "error" };

export interface ListenOptions {
  onEvent: (e: ListenEvent) => void;
  /** The language the player speaks, e.g. "en", "zh-Hans". Defaults to the client's `language`. */
  language?: string;
  /** Names and unusual words to expect, separated by commas. Up to 400 characters. */
  hint?: string;
  /**
   * "mini" (default): the line a moment after the player stops. "4o": the same from a larger
   * model. "live": words while they are still talking and no `final`, so take a `partial` once
   * its text has stopped changing; it does not use `hint` or `silenceMs`.
   */
  variant?: "mini" | "4o" | "live";
  /** How long a silence ends an utterance, 200 to 1200 ms. Defaults to 450. */
  silenceMs?: number;
}

export interface Listening {
  /** Resolves when the session is over: `{ ok: true }` after `stop()` or the 15 minute cap, otherwise why it could not run. */
  ended: Promise<ListenResult>;
  /** Mute the microphone while your game's own voices play, so they are not transcribed. */
  pause(paused: boolean): void;
  stop(): void;
}

/** A listening session runs at most this long; open another one to go on. */
const LISTEN_MAX_MS = 15 * 60_000;
const LISTEN_LEVEL_INTERVAL_MS = 66;

export class YuminaError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
    this.name = "YuminaError";
  }
  /** The player has to sign in (again). */
  get needsSignIn(): boolean { return this.status === 401 || this.code === "invalid_token" || this.code === "missing_token" || this.code === "not_signed_in"; }
  /** The player is out of balance: send them to `me().plansUrl`. */
  get needsMushies(): boolean { return this.status === 402 || this.code === "insufficient_balance"; }
}

const SCOPES = "openid profile offline_access ai:chat wallet:read cards:read";
const LOOPBACK_PORTS = [47613, 47614, 47615, 47616, 47617];

const b64url = (bytes: Uint8Array): string => {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  const b64 = typeof btoa === "function" ? btoa(s) : (globalThis as unknown as { Buffer: { from(s: string, e: string): { toString(e: string): string } } }).Buffer.from(s, "binary").toString("base64");
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

/**
 * Loads a Node built-in at run time. The name is a parameter, so no bundler finds a literal to
 * resolve: a browser never reaches these lines, yet esbuild and webpack fail a browser build on
 * an `import("crypto")` or `import("http")` they can see.
 */
const nodeModule = (name: string): Promise<unknown> => import(/* @vite-ignore */ /* webpackIgnore: true */ name);

async function webCrypto(): Promise<Crypto> {
  const g = (globalThis as { crypto?: Crypto }).crypto;
  if (g?.subtle) return g;
  // Node 18 keeps Web Crypto on the module.
  const mod = await nodeModule("node:crypto") as { webcrypto: Crypto };
  return mod.webcrypto;
}

async function pkce(): Promise<{ verifier: string; challenge: string; state: string }> {
  const crypto = await webCrypto();
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const state = b64url(crypto.getRandomValues(new Uint8Array(24)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: b64url(new Uint8Array(digest)), state };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const storage = (kind: "localStorage" | "sessionStorage"): Storage | null => {
  try { return (globalThis as unknown as Record<string, Storage | undefined>)[kind] ?? null; } catch { return null; }
};

/** The save's memory: the game stores `head` with its save and loads it back. */
/**
 * Everything Yumina needs kept with one save of your game: every character's memory and every
 * world's session. It is plain JSON. Put `yumina.save()` in your save file and hand it to
 * `yumina.load()` when that save is loaded.
 */
export interface YuminaSave {
  v: 1;
  /** Where the characters' memory stands in this save. */
  memory: string | null;
  /** Each world's session, by the name the world was created with. */
  worlds: Record<string, WorldSession>;
}

/** What a Yumina host can do for a game (GET /capabilities). New features appear as new keys. */
export interface Capabilities {
  /** The game API's version. It changes only if existing games would break, and the old one stays served. */
  protocol: number;
  /** "yumina" for yumina.io, "self-hosted" for your own server, "unknown" when the host did not say. */
  host: string;
  /** Who pays for a model call here: the signed-in player, or the server's own keys. */
  pays: string;
  /** Whether the player must sign in before the game can call. */
  signIn: boolean;
  /** Each feature by name: turns, turnStream, memory, cards, worlds, worldStream, worldCallAi, worldQuiet, ownKey, playerAccount, chatCompletions, models, speech, quests. */
  features: Record<string, boolean>;
}

/** A picture a game asked for. `urls` is empty until it is done; `cost` is what the player paid, in mushies. */
export interface Picture {
  id: string;
  status: "running" | "succeeded" | "failed";
  urls: string[];
  /** The same pictures as ids in the player's library: what a media tool takes as an input. */
  assetIds: string[];
  model: string;
  cost: number;
  balance: number | null;
  /** Why it failed, when it did. Nothing is charged for a picture that was not made. */
  error?: string;
}

/** What a media tool made. `outputs` is empty until it is done; hand an output's `assetId` to another tool. */
export interface Made {
  id: string;
  tool: string;
  status: "running" | "succeeded" | "failed";
  outputs: Array<{ url: string; assetId: string; kind: "image" | "video" | "audio" | "model3d" }>;
  cost: number;
  balance: number | null;
  /** Why it failed, when it did. A failed run is refunded. */
  error?: string;
}

function madeOf(body: Record<string, unknown>): Made {
  const money = (body.yumina ?? {}) as { cost?: number; balance?: number | null };
  const error = (body.error as { code?: unknown } | undefined)?.code;
  return {
    id: String(body.id ?? ""), tool: String(body.tool ?? ""), status: body.status === "succeeded" || body.status === "failed" ? body.status : "running",
    outputs: Array.isArray(body.outputs) ? body.outputs as Made["outputs"] : [], cost: money.cost ?? 0, balance: money.balance ?? null,
    ...(typeof error === "string" ? { error } : {}),
  };
}

function pictureOf(body: Record<string, unknown>): Picture {
  const images = Array.isArray(body.images) ? body.images as { url?: unknown; assetId?: unknown }[] : [];
  const money = (body.yumina ?? {}) as { cost?: number; balance?: number | null };
  const error = (body.error as { code?: unknown } | undefined)?.code;
  return {
    id: String(body.id ?? ""), status: body.status === "succeeded" || body.status === "failed" ? body.status : "running",
    urls: images.map((image) => String(image.url ?? "")).filter(Boolean), assetIds: images.map((image) => String(image.assetId ?? "")).filter(Boolean), model: String(body.model ?? ""),
    cost: money.cost ?? 0, balance: money.balance ?? null, ...(typeof error === "string" ? { error } : {}),
  };
}

export class Memory {
  head: string | null = null;
  /** Call when a save is loaded, before the next line. `null` for a new game. */
  load(head: string | null | undefined): void { this.head = head ?? null; }
}

/** Something that happened in a world turn, for the game to play in order. */
export type WorldEvent =
  | { type: "line"; speaker: string | null; voice: string | null; text: string }
  | { type: "state"; changes: Array<{ variableId: string; oldValue: unknown; newValue: unknown }> }
  | { type: "event"; name: string }
  | { type: "audio"; effects: unknown[] }
  | { type: "notification"; notifications: unknown[] }
  /** An AI behind the scenes wrote this for the other AIs. Show it (a ledger, a chronicle) or ignore it. */
  | { type: "written"; ai: string; name: string; text: string }
  /** A scenario ended and its memory was written. Show it (a chapter recap) or ignore it. */
  | { type: "archived"; scenario: string; name: string; run: number; text: string }
  /** An AI of the card that makes a picture, speech or video wrote what is to be made (`text`: the description, or the line). */
  | { type: "make"; ai: string; name: string; product: "picture" | "speech" | "video"; text: string }
  /** What the host made for the `make` event before it. `url` is null while a picture is still being drawn: read it with `pictureStatus(id)`. */
  | { type: "made"; ai: string; name: string; product: "picture" | "speech" | "video"; url: string | null; id?: string; assetId?: string; cost?: number };

/** A world as a save keeps it: its values and what was said. Opaque to the game; store it and hand it back. */
export type WorldSession = { version: 1; state: { variables: Record<string, unknown> } & Record<string, unknown>; history: unknown[] };

export interface WorldSayOptions {
  /** What the game shows right now, and the story events it lets the AIs set off: `{ scene, events: [{ name, when }] }`. */
  scene?: unknown;
  /** Values the game writes into the card's variables before the turn. */
  variables?: Record<string, unknown>;
  model?: string;
  signal?: AbortSignal;
  /**
   * Hear a line while it is being written: `line` is the whole line so far, `speaker` the AI's name
   * (null for the narrator). Giving this or `onEvents` streams the turn.
   */
  onText?: (line: string, speaker: string | null) => void;
  /** Hear what each AI's answer came to as soon as it finishes, in order. The same events `say` resolves with. */
  onEvents?: (events: WorldEvent[]) => void;
}

export interface AiAnswer {
  /** The spoken words, or the whole answer when the AI declares no fields. */
  text: string;
  /** The fields the card declares for this AI, checked. */
  fields: Record<string, unknown>;
  /** True when the model failed and the card's own fallback line stands in. */
  fallback: boolean;
}

/**
 * A whole card played by your game: every AI in it, the values they share, and the AIs your code
 * calls by name. Your game draws it; Yumina runs it.
 *
 * The session lives here between calls. Put `world.session` in your save and set it back on load.
 */
export class World {
  /** Keep this with the game's save; set it (or null for a new game) when a save is loaded. */
  session: WorldSession | null = null;

  private typing: Record<string, string> = {};

  constructor(private client: Yumina, readonly card: CardRef, /** The name this world is saved under. */ readonly name: string = "world") {}

  /** Starts a new game: the opening values and the card's greeting. No model call. */
  open(options: { variables?: Record<string, unknown>; greeting?: number } = {}): Promise<{ events: WorldEvent[]; ais: Array<{ id: string; name: string; makes?: string }> }> {
    return this.client.enqueue(async () => {
      const out = await this.client.post("/worlds/open", { card: this.card, ...options });
      this.session = out.session as WorldSession;
      return { events: (out.events as WorldEvent[]) ?? [], ais: (out.ais as Array<{ id: string; name: string }>) ?? [] };
    });
  }

  /** One turn: what the player said or did. Every AI in the room answers; play `events` in order. */
  say(text: string, options: WorldSayOptions = {}): Promise<{ events: WorldEvent[]; variables: Record<string, unknown>; cost: number; balance: number | null }> {
    return this.client.enqueue(async () => {
      const { signal, onText, onEvents, ...rest } = options;
      const body = { card: this.card, text, ...rest, ...(this.session ? { session: this.session } : {}) };
      const out = onText || onEvents
        ? await this.client.stream("/worlds/turns", { ...body, stream: true }, signal, (event, data) => {
            if (event === "text" && onText) {
              const key = String(data.ai ?? "");
              this.typing[key] = typeof data.replace === "string" ? data.replace : (this.typing[key] ?? "") + String(data.delta ?? "");
              onText(this.typing[key]!, (data.speaker as string | null) ?? null);
            } else if (event === "events") {
              this.typing = {};
              onEvents?.((data.events as WorldEvent[]) ?? []);
            }
          })
        : await this.client.post("/worlds/turns", body, signal);
      this.typing = {};
      this.session = out.session as WorldSession;
      const paid = (out.yumina ?? {}) as { cost?: number; balance?: number | null };
      return { events: (out.events as WorldEvent[]) ?? [], variables: this.session.state.variables, cost: paid.cost ?? 0, balance: paid.balance ?? null };
    });
  }

  /**
   * Nothing happened: does anyone speak up? Call it from your game's idle clock, every few seconds
   * while the player is doing nothing. A card with a quiet AI (the mine that creaks, the clock that
   * ticks) answers once it has waited long enough; otherwise this returns at once, with no model
   * call and nothing charged. `reason` is "not-due" or "none" when nobody was asked.
   */
  quiet(options: { scene?: unknown; model?: string; signal?: AbortSignal } = {}): Promise<{ spoke: boolean; reason: "none" | "not-due" | null; speaker: { id: string; name: string } | null; events: WorldEvent[]; variables: Record<string, unknown>; cost: number }> {
    return this.client.enqueue(async () => {
      if (!this.session) return { spoke: false, reason: "none" as const, speaker: null, events: [], variables: {}, cost: 0 };
      const { signal, ...rest } = options;
      const out = await this.client.post("/worlds/quiet", { card: this.card, ...rest, session: this.session }, signal);
      if (out.session) this.session = out.session as WorldSession;
      return {
        spoke: out.spoke === true, reason: (out.reason as "none" | "not-due" | null) ?? null, speaker: (out.speaker as { id: string; name: string } | null) ?? null,
        events: (out.events as WorldEvent[]) ?? [], variables: this.session.state.variables, cost: ((out.yumina ?? {}) as { cost?: number }).cost ?? 0,
      };
    });
  }

  /** Calls an AI the card declares, by name: a shopkeeper on a button, a judge for a dice roll. */
  callAi(name: string, input = "", options: { scene?: unknown; model?: string; signal?: AbortSignal } = {}): Promise<{ answer: AiAnswer | null; skipped: "cooldown" | null; events: WorldEvent[]; variables: Record<string, unknown> }> {
    return this.client.enqueue(async () => {
      const { signal, ...rest } = options;
      const out = await this.client.post("/worlds/ai", { card: this.card, ai: name, input, ...rest, ...(this.session ? { session: this.session } : {}) }, signal);
      this.session = out.session as WorldSession;
      return { answer: (out.answer as AiAnswer | null) ?? null, skipped: (out.skipped as "cooldown" | null) ?? null, events: (out.events as WorldEvent[]) ?? [], variables: this.session.state.variables };
    });
  }
}

export class Character {
  private conversation: string | null = null;
  private results: Array<{ turnId: string; action: string; applied: boolean; note?: string }> = [];

  constructor(private client: Yumina, readonly id: string, readonly card: CardRef) {}

  /** One turn: what the player said (or a `[stage direction]` from the game). */
  say(text: string, options: SayOptions = {}): Promise<Turn> {
    return this.client.enqueue(async () => {
      const results = this.results;
      this.results = [];
      const send = (head: string | null) => this.client.turn({
        character: this.id, card: this.card, text,
        ...(options.inputs ? { inputs: options.inputs } : {}),
        ...(options.allow ? { allow: options.allow } : {}),
        ...(options.blocked ? { blocked: options.blocked } : {}),
        ...(options.period ? { period: options.period } : {}),
        ...(options.model ? { model: options.model } : {}),
        ...(this.conversation ? { conversation: this.conversation } : {}),
        ...(results.length ? { results } : {}),
        memory: { head },
      }, options);
      let turn: Turn;
      try {
        turn = await send(this.client.memory.head);
      } catch (error) {
        // A head from another account: that save's memory starts fresh.
        if (error instanceof YuminaError && error.code === "unknown_head" && this.client.memory.head) turn = await send(null);
        else { this.results = [...results, ...this.results]; throw error; }
      }
      this.conversation = turn.conversation;
      this.client.memory.head = turn.memory.head;
      return turn;
    });
  }

  /** Tell the character what your game did with an action. Sent with its next turn. */
  report(turn: Pick<Turn, "id" | "action">, applied: boolean, note?: string): void {
    if (!turn.action) return;
    this.results.push({ turnId: turn.id, action: turn.action.id, applied, ...(note ? { note } : {}) });
  }

  /** The player walked away: the next line starts a new conversation. */
  endConversation(): void { this.conversation = null; }

  /** What this character remembers in the current save, newest first. */
  remembers(): Promise<unknown[]> {
    const head = this.client.memory.head;
    return this.client.get(`/memory?character=${encodeURIComponent(this.id)}${head ? `&head=${encodeURIComponent(head)}` : ""}`).then((r) => (r.data as unknown[]) ?? []);
  }
}

export class Yumina {
  readonly memory = new Memory();
  private readonly worlds = new Map<string, World>();
  private loaded: YuminaSave | null = null;
  private readonly base: string;
  private readonly api: string;
  private readonly fetcher: typeof fetch;
  private readonly store: TokenStore;
  private access: { token: string; expires: number } | null = null;
  private refreshing: Promise<string> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  /** The open microphone, if any: one listening session at a time. */
  private listening: object | null = null;

  constructor(private readonly options: YuminaOptions) {
    if (!options.clientId) throw new Error("Yumina: clientId is required.");
    this.base = (options.baseUrl ?? "https://yumina.io").replace(/\/+$/, "");
    this.api = `${this.base}/api/ai/v1`;
    this.fetcher = options.fetch ?? ((...args) => fetch(...args));
    const local = storage("localStorage");
    const key = `yumina:${options.clientId}:refresh`;
    let held: string | null = null;
    this.store = options.tokenStore ?? (local
      ? { load: () => local.getItem(key), save: (t) => (t ? local.setItem(key, t) : local.removeItem(key)) }
      : { load: () => held, save: (t) => { held = t; } });
  }

  // ── sign in ────────────────────────────────────────────────────────────

  async isSignedIn(): Promise<boolean> {
    if (this.options.selfHosted) return true;
    if (this.access && this.access.expires > Date.now()) return true;
    return !!(await this.store.load());
  }

  private authorizeUrl(redirectUri: string, challenge: string, state: string, consent = false): string {
    const q = new URLSearchParams({
      response_type: "code", client_id: this.options.clientId, redirect_uri: redirectUri, scope: this.options.media ? `${SCOPES} ai:media` : SCOPES,
      code_challenge: challenge, code_challenge_method: "S256", state, resource: this.api,
      ...(consent ? { prompt: "consent" } : {}),
    });
    return `${this.base}/api/auth/oauth2/authorize?${q}`;
  }

  /** Web game: send the page to Yumina and back. Add `redirectUri` to your game's redirect URIs. */
  async signInWithRedirect(redirectUri: string): Promise<void> {
    const session = storage("sessionStorage");
    if (!session) throw new Error("Yumina: signInWithRedirect needs a browser.");
    const p = await pkce();
    session.setItem(`yumina:${this.options.clientId}:pkce`, JSON.stringify({ verifier: p.verifier, state: p.state, redirectUri }));
    (globalThis as unknown as { location: { assign(url: string): void } }).location.assign(this.authorizeUrl(redirectUri, p.challenge, p.state));
  }

  /** On the page Yumina sends the player back to, before anything else. True when a sign-in was completed. */
  async handleRedirect(url?: string): Promise<boolean> {
    const session = storage("sessionStorage");
    const href = url ?? (globalThis as unknown as { location?: { href: string } }).location?.href;
    if (!session || !href) return false;
    const params = new URL(href).searchParams;
    const code = params.get("code");
    const saved = session.getItem(`yumina:${this.options.clientId}:pkce`);
    if (params.get("error")) throw new YuminaError(400, params.get("error")!, params.get("error_description") ?? "Sign-in was refused.");
    if (!code || !saved) return false;
    const { verifier, state, redirectUri } = JSON.parse(saved) as { verifier: string; state: string; redirectUri: string };
    session.removeItem(`yumina:${this.options.clientId}:pkce`);
    if (params.get("state") !== state) throw new YuminaError(400, "state_mismatch", "This sign-in did not start here.");
    await this.exchange({ grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier });
    return true;
  }

  /** Anywhere (Steam Deck, console, TV, full screen): the player scans a code and signs in on their phone. */
  async startQrSignIn(): Promise<QrLink> {
    const p = await pkce();
    const relay = `${this.base}/api/apps/link/callback`;
    const started = await this.json(`${this.base}/api/apps/link`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_id: this.options.clientId, authorize_url: this.authorizeUrl(relay, p.challenge, p.state, true) }),
    });
    let cancelled = false;
    const interval = Math.max(1, Number(started.interval ?? 2)) * 1000;
    const until = Date.now() + Number(started.expires_in ?? 600) * 1000;
    const wait = async (): Promise<void> => {
      while (!cancelled) {
        if (Date.now() > until) throw new YuminaError(410, "expired", "The code expired. Start again.");
        await sleep(interval);
        if (cancelled) break;
        const polled = await this.json(`${this.base}/api/apps/link/poll`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ poll_token: started.poll_token }),
        });
        if (polled.status === "denied") throw new YuminaError(403, "access_denied", "The player refused.");
        if (polled.status === "ready") {
          await this.exchange({ grant_type: "authorization_code", code: String(polled.code), redirect_uri: String(polled.redirect_uri ?? relay), code_verifier: p.verifier });
          return;
        }
      }
      throw new YuminaError(499, "cancelled", "Sign-in was cancelled.");
    };
    return {
      userCode: String(started.user_code), verificationUri: String(started.verification_uri),
      verificationUriComplete: String(started.verification_uri_complete), qr: started.qr as QrLink["qr"],
      wait, cancel: () => { cancelled = true; },
    };
  }

  /** Node or Electron main: open the system browser and listen on a loopback port for the answer. */
  async signInWithLoopback(open: (url: string) => void | Promise<void>): Promise<void> {
    const http = await nodeModule("node:http") as typeof import("node:http");
    const p = await pkce();
    let server: import("node:http").Server | null = null;
    let port = 0;
    for (const candidate of LOOPBACK_PORTS) {
      try {
        server = await new Promise<import("node:http").Server>((resolve, reject) => {
          const s = http.createServer();
          s.once("error", reject);
          s.listen(candidate, "127.0.0.1", () => resolve(s));
        });
        port = candidate;
        break;
      } catch { /* in use: try the next one */ }
    }
    if (!server) throw new Error("Yumina: no loopback port (47613 to 47617) is free.");
    const redirectUri = `http://127.0.0.1:${port}/callback`;
    try {
      const code = await new Promise<string>((resolve, reject) => {
        server!.on("request", (req, res) => {
          const url = new URL(req.url ?? "/", redirectUri);
          if (url.pathname !== "/callback") { res.statusCode = 404; res.end(); return; }
          res.setHeader("content-type", "text/html; charset=utf-8");
          res.end("<!doctype html><meta charset=utf-8><title>Yumina</title><p>You can close this window and go back to the game.</p>");
          const error = url.searchParams.get("error");
          if (error) reject(new YuminaError(403, error, url.searchParams.get("error_description") ?? "Sign-in was refused."));
          else if (url.searchParams.get("state") !== p.state) reject(new YuminaError(400, "state_mismatch", "This sign-in did not start here."));
          else resolve(url.searchParams.get("code") ?? "");
        });
        void Promise.resolve(open(this.authorizeUrl(redirectUri, p.challenge, p.state))).catch(reject);
      });
      await this.exchange({ grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: p.verifier });
    } finally {
      server.close();
    }
  }

  /** Disconnect this game from the player's account on this device. */
  async signOut(): Promise<void> {
    const refresh = await this.store.load();
    this.access = null;
    await this.store.save(null);
    if (!refresh) return;
    await this.fetcher(`${this.base}/api/auth/oauth2/revoke`, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: refresh, token_type_hint: "refresh_token", client_id: this.options.clientId }),
    }).catch(() => undefined);
  }

  private async exchange(form: Record<string, string>): Promise<string> {
    const res = await this.fetcher(`${this.base}/api/auth/oauth2/token`, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...form, client_id: this.options.clientId, resource: this.api }),
    });
    const body = await res.json().catch(() => ({})) as Record<string, unknown>;
    if (!res.ok || typeof body.access_token !== "string") {
      // A spent or revoked refresh token: the sign-in is gone.
      if (form.grant_type === "refresh_token") { this.access = null; await this.store.save(null); }
      throw new YuminaError(res.status === 200 ? 401 : res.status, String(body.error ?? "not_signed_in"), String(body.error_description ?? "Sign in with Yumina."));
    }
    // Refresh tokens rotate on every use: always keep the newest.
    if (typeof body.refresh_token === "string") await this.store.save(body.refresh_token);
    this.access = { token: body.access_token, expires: Date.now() + (Number(body.expires_in ?? 900) - 30) * 1000 };
    return body.access_token;
  }

  private token(force = false): Promise<string> {
    if (!force && this.access && this.access.expires > Date.now()) return Promise.resolve(this.access.token);
    this.refreshing ??= (async () => {
      const refresh = await this.store.load();
      if (!refresh) throw new YuminaError(401, "not_signed_in", "Sign in with Yumina.");
      return this.exchange({ grant_type: "refresh_token", refresh_token: refresh });
    })().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  // ── calls ──────────────────────────────────────────────────────────────

  private async fail(res: Response): Promise<never> {
    const body = await res.json().catch(() => ({})) as { error?: { message?: string; code?: string } | string };
    const error = typeof body.error === "object" && body.error ? body.error : {};
    throw new YuminaError(res.status, String(error.code ?? (typeof body.error === "string" ? body.error : "error")), String(error.message ?? `Yumina answered ${res.status}.`));
  }

  private async json(url: string, init: RequestInit): Promise<Record<string, unknown>> {
    const res = await this.fetcher(url, init);
    if (!res.ok) await this.fail(res);
    return await res.json() as Record<string, unknown>;
  }

  /** A signed call to the game API; an expired token is refreshed once. */
  private async call(path: string, init: RequestInit = {}): Promise<Response> {
    if (this.options.selfHosted) {
      const res = await this.fetcher(`${this.api}${path}`, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), "x-yumina-game": this.options.clientId } });
      if (!res.ok) await this.fail(res);
      return res;
    }
    const send = async (token: string) => this.fetcher(`${this.api}${path}`, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${token}` } });
    let res = await send(await this.token());
    if (res.status === 401) res = await send(await this.token(true));
    if (!res.ok) await this.fail(res);
    return res;
  }

  /** @internal */
  async get(path: string): Promise<Record<string, unknown>> {
    return await (await this.call(path)).json() as Record<string, unknown>;
  }

  private caps: Promise<Capabilities> | null = null;

  /**
   * What this host can do, asked once and kept. No sign-in needed. Use it to show only what works
   * here: voice exists on yumina.io and not on your own server, for example.
   */
  capabilities(): Promise<Capabilities> {
    this.caps ??= (async () => {
      const unknown: Capabilities = { protocol: 1, host: "unknown", pays: "player", signIn: !this.options.selfHosted, features: {} };
      try {
        const res = await this.fetcher(`${this.api}/capabilities`, { headers: this.options.selfHosted ? { "x-yumina-game": this.options.clientId } : {} });
        if (!res.ok) return unknown;
        const body = await res.json() as Partial<Capabilities>;
        return { ...unknown, ...body, features: { ...(body.features ?? {}) } };
      } catch { return unknown; }
    })();
    return this.caps;
  }

  /** Whether this host has a feature, by its name in `capabilities().features`. False when the host did not say. */
  async supports(feature: string): Promise<boolean> {
    return (await this.capabilities()).features[feature] === true;
  }

  /** The player: name, balance, plan, default model, and where to top up. */
  me(): Promise<Record<string, unknown>> { return this.get("/me"); }
  /** The models this player can pick. */
  models(): Promise<unknown[]> { return this.get("/models").then((r) => (r.data as unknown[]) ?? []); }
  /** Published cards made for your game; the ones this player picked come first. */
  cards(): Promise<unknown[]> { return this.get("/cards").then((r) => (r.data as unknown[]) ?? []); }
  /** The voices a line can be read in. */
  voices(): Promise<unknown[]> { return this.get("/voices").then((r) => (r.data as unknown[]) ?? []); }

  /** Have a line read aloud. Resolves the mp3's address. A player with voice turned off gets a YuminaError with code `voice_off`. */
  async speak(text: string, options: { voice?: string; language?: string } = {}): Promise<{ url: string; voice: string; cached: boolean; cost: number | null }> {
    const res = await this.call("/speech", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, ...(options.voice ? { voice: options.voice } : {}), language: options.language ?? this.options.language }),
    });
    const body = await res.json() as { speech: { url: string; voice: string; cached: boolean }; yumina?: { cost?: number } };
    return { ...body.speech, cost: body.yumina?.cost ?? null };
  }

  /**
   * A picture from a description. The player pays, and the picture is also kept in their Yumina
   * library. It takes from a few seconds to a minute or two, and this waits for it; with
   * `wait: false` it resolves at once with `status: "running"` and `pictureStatus(id)` reads it later.
   * Give your own `requestId` (8 to 64 letters, digits, - or _) to make a retry safe: the same id never draws twice.
   * Needs `media: true` in the options, and a host that can draw (`supports("images")`).
   */
  async picture(prompt: string, options: { aspect?: string; model?: string; requestId?: string; wait?: boolean; signal?: AbortSignal } = {}): Promise<Picture> {
    if (this.options.selfHosted) throw new YuminaError(503, "images_unavailable", "This server cannot make pictures yet.");
    const res = await this.call("/images", {
      method: "POST", headers: { "content-type": "application/json" }, signal: options.signal,
      body: JSON.stringify({ prompt, ...(options.aspect ? { aspect: options.aspect } : {}), ...(options.model ? { model: options.model } : {}),
        ...(options.requestId ? { requestId: options.requestId } : {}), ...(options.wait === false ? { wait: false } : {}) }),
    });
    let made = pictureOf(await res.json() as Record<string, unknown>);
    // The host waits a while itself; a slow picture is read again here until it is done (three minutes at most).
    for (let waited = 0; options.wait !== false && made.status === "running" && waited < 180_000; waited += 2_000) {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      if (options.signal?.aborted) break;
      made = await this.pictureStatus(made.id);
    }
    return made;
  }

  /**
   * A piece of music from a description: a 30-second clip, or `length: "full"` for a whole piece.
   * The player pays and keeps the track. Needs `media: true` in the options, and a host that
   * can make music (`supports("music")`).
   */
  async music(prompt: string, options: { length?: "clip" | "full"; name?: string; signal?: AbortSignal } = {}): Promise<{ url: string; seconds: number; format: string; cost: number }> {
    if (this.options.selfHosted) throw new YuminaError(503, "music_unavailable", "This server cannot make music yet.");
    const res = await this.call("/music", {
      method: "POST", headers: { "content-type": "application/json" }, signal: options.signal,
      body: JSON.stringify({ prompt, ...(options.length ? { length: options.length } : {}), ...(options.name ? { name: options.name } : {}) }),
    });
    const body = await res.json() as { music: { url: string; seconds: number; format: string }; yumina?: { cost?: number } };
    return { url: body.music.url, seconds: body.music.seconds, format: body.music.format, cost: body.yumina?.cost ?? 0 };
  }

  /**
   * A media tool: a sound effect, a song, a line in a voice, a background removed, an upscale, a
   * talking video, a 3D model. `mediaTools()` lists them with the inputs each takes.
   * A tool that takes a picture, sound or video takes an asset id (a picture's `assetIds[0]`, or an earlier run's `outputs[0].assetId`),
   * so tools chain. The player pays and keeps what is made, and agrees to each price: call
   * `mediaQuote()`, show the player its `cost`, and once they say yes pass it as `confirmMushies`.
   * Without it, or with another number, the run is refused with `confirm_required` and nothing is
   * charged. One run may cost at most what `mediaTools()` reports as `maxCost`.
   * Quick tools resolve done; slow ones are read until done (ten minutes at most), or pass `wait: false`.
   */
  async media(tool: string, inputs: Record<string, unknown>, options: { confirmMushies?: number; requestId?: string; wait?: boolean; signal?: AbortSignal } = {}): Promise<Made> {
    if (this.options.selfHosted) throw new YuminaError(503, "media_unavailable", "This server has no media tools yet.");
    const res = await this.call("/media", {
      method: "POST", headers: { "content-type": "application/json" }, signal: options.signal,
      body: JSON.stringify({ tool, inputs, ...(options.confirmMushies !== undefined ? { confirmMushies: options.confirmMushies } : {}), ...(options.requestId ? { requestId: options.requestId } : {}), ...(options.wait === false ? { wait: false } : {}) }),
    });
    let made = madeOf(await res.json() as Record<string, unknown>);
    for (let waited = 0; options.wait !== false && made.status === "running" && waited < 600_000; waited += 3_000) {
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      if (options.signal?.aborted) break;
      made = await this.mediaStatus(made.id);
    }
    return made;
  }

  /** A media run this game started for this player, by its id. */
  async mediaStatus(id: string): Promise<Made> {
    return madeOf(await this.get(`/media/${encodeURIComponent(id)}`));
  }

  /** The media tools this host has, the inputs each takes, and the most one run may cost a player. */
  async mediaTools(): Promise<{ tools: Array<{ id: string; group: string; output: string; seconds: number; inputs: unknown[] }>; maxCost: number }> {
    const body = await this.get("/media/tools");
    return { tools: (body.data as never[]) ?? [], maxCost: Number(body.maxCost ?? 0) };
  }

  /** What a run would cost this player, and whether a game may start it. Nothing is charged. */
  async mediaQuote(tool: string, inputs: Record<string, unknown>): Promise<{ cost: number; allowed: boolean; seconds: number }> {
    const body = await this.post("/media/quote", { tool, inputs });
    return { cost: Number(body.cost ?? 0), allowed: body.allowed === true, seconds: Number(body.seconds ?? 0) };
  }

  /** A picture this game started for this player, by its id. */
  async pictureStatus(id: string): Promise<Picture> {
    return pictureOf(await this.get(`/images/${encodeURIComponent(id)}`));
  }

  /**
   * Open the microphone and hear the player (browsers only). One WebRTC connection carries the
   * microphone to a transcription session that Yumina opens, so no key is in the page; the words
   * come back through `onEvent` while the player talks. Free to the player.
   *
   * It runs beside turns, not in their queue: send each `final` to `say`, and `pause(true)`
   * while a character's voice plays. One session at a time; a second call ends with `busy`.
   * `ended` never rejects: it says why a session could not run (`denied`: the browser refused
   * the microphone; `unsupported`: no microphone or no WebRTC, as in Node; `unavailable`: this
   * host has no speech-to-text, as on your own server).
   */
  listen(options: ListenOptions): Listening {
    const refused = (reason: Exclude<ListenResult, { ok: true }>["reason"]): Listening =>
      ({ ended: Promise.resolve({ ok: false, reason }), pause: () => {}, stop: () => {} });
    if (this.listening) return refused("busy");
    if (this.options.selfHosted) return refused("unavailable");
    const media = (globalThis as { navigator?: { mediaDevices?: MediaDevices } }).navigator?.mediaDevices;
    if (typeof RTCPeerConnection === "undefined" || !media?.getUserMedia) return refused("unsupported");

    const session = {};
    this.listening = session;
    let pc: RTCPeerConnection | null = null;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let levelTimer: ReturnType<typeof setInterval> | null = null;
    let maxTimer: ReturnType<typeof setTimeout> | null = null;
    let paused = false;
    let model = "";
    // Speech sent, as this page counts it: reported when the session closes.
    let speechMs = 0;
    let speechAt = 0;
    let over = false;
    let settle!: (result: ListenResult) => void;
    const ended = new Promise<ListenResult>((resolve) => { settle = resolve; });
    const emit = (event: ListenEvent) => { if (!over) options.onEvent(event); };
    const endSpeech = () => { if (speechAt) { speechMs += Date.now() - speechAt; speechAt = 0; } };
    const finish = (result: ListenResult) => {
      if (over) return;
      over = true;
      if (levelTimer) clearInterval(levelTimer);
      if (maxTimer) clearTimeout(maxTimer);
      try { pc?.close(); } catch { /* closed */ }
      stream?.getTracks().forEach((t) => t.stop());
      void ctx?.close().catch(() => {});
      endSpeech();
      if (model && speechMs > 0) {
        // keepalive: the report still leaves when the page is closing.
        void this.call("/listen/usage", {
          method: "POST", keepalive: true, headers: { "content-type": "application/json" },
          body: JSON.stringify({ model, speechMs: Math.round(speechMs) }),
        }).catch(() => undefined);
      }
      if (this.listening === session) this.listening = null;
      settle(result);
    };

    void (async () => {
      let mic: MediaStream;
      try {
        mic = await media.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      } catch (error) {
        const name = (error as { name?: string } | null)?.name;
        finish({ ok: false, reason: name === "NotAllowedError" || name === "SecurityError" ? "denied" : "unsupported" });
        return;
      }
      // Stopped while the browser was still asking for the microphone.
      if (over) { mic.getTracks().forEach((t) => t.stop()); return; }
      stream = mic;
      try {
        const peer = pc = new RTCPeerConnection();
        const track = mic.getAudioTracks()[0]!;
        track.enabled = !paused;
        peer.addTrack(track, mic);
        const channel = peer.createDataChannel("oai-events");
        const items = new Map<string, string>();
        channel.onmessage = (message) => {
          let ev: { type?: string; item_id?: string; delta?: string; transcript?: string };
          try { ev = JSON.parse(String(message.data)); } catch { return; }
          switch (ev.type) {
            case "input_audio_buffer.speech_started":
              if (!speechAt) speechAt = Date.now();
              emit({ k: "speech" });
              break;
            case "input_audio_buffer.speech_stopped":
              endSpeech();
              emit({ k: "pause" });
              break;
            case "conversation.item.input_audio_transcription.delta": {
              const id = ev.item_id ?? "";
              const text = (items.get(id) ?? "") + (ev.delta ?? "");
              items.set(id, text);
              emit({ k: "partial", id, text });
              break;
            }
            case "conversation.item.input_audio_transcription.completed": {
              const id = ev.item_id ?? "";
              items.delete(id);
              emit({ k: "final", id, text: String(ev.transcript ?? "").trim() });
              break;
            }
          }
        };
        peer.onconnectionstatechange = () => {
          if (peer.connectionState === "failed" || peer.connectionState === "closed") finish({ ok: false, reason: "error" });
        };

        const offer = await peer.createOffer();
        await peer.setLocalDescription(offer);
        let res: Response;
        try {
          const language = options.language ?? this.options.language;
          res = await this.call("/listen", {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({
              sdp: offer.sdp, ...(language ? { language } : {}), ...(options.hint ? { hint: options.hint } : {}),
              ...(options.variant ? { variant: options.variant } : {}), ...(options.silenceMs !== undefined ? { silenceMs: options.silenceMs } : {}),
            }),
          });
        } catch (error) {
          const status = error instanceof YuminaError ? error.status : 0;
          // 404: a host from before it could listen.
          finish({ ok: false, reason: status === 429 ? "rate-limited" : status === 503 || status === 404 ? "unavailable" : "error" });
          return;
        }
        if (over) return;
        model = res.headers.get("x-voice-model") ?? "";
        await peer.setRemoteDescription({ type: "answer", sdp: await res.text() });
        if (over) return;

        // Input level, for the game's "I'm listening" ring.
        try {
          const audio = ctx = new AudioContext();
          void audio.resume().catch(() => {});
          const analyser = audio.createAnalyser();
          analyser.fftSize = 512;
          audio.createMediaStreamSource(mic).connect(analyser);
          const samples = new Uint8Array(analyser.fftSize);
          let last = -1;
          levelTimer = setInterval(() => {
            if (paused) return;
            analyser.getByteTimeDomainData(samples);
            let sum = 0;
            for (const value of samples) sum += ((value - 128) / 128) ** 2;
            const level = Math.round(Math.min(1, Math.sqrt(sum / samples.length) * 4) * 20) / 20;
            if (level !== last) { last = level; emit({ k: "level", v: level }); }
          }, LISTEN_LEVEL_INTERVAL_MS);
        } catch { /* the level is optional */ }

        maxTimer = setTimeout(() => finish({ ok: true }), LISTEN_MAX_MS);
        emit({ k: "ready", model });
      } catch {
        finish({ ok: false, reason: "error" });
      }
    })();

    return {
      ended,
      pause: (value) => {
        if (over || paused === value) return;
        paused = value;
        stream?.getAudioTracks().forEach((t) => { t.enabled = !value; });
        if (value) endSpeech();
      },
      stop: () => finish({ ok: true }),
    };
  }

  /**
   * One recorded clip to text, for a push-to-talk button or anywhere `listen` cannot run (Node
   * included). `audio` is up to 2 MB of webm, mp4, m4a, ogg, mp3, wav or aac, with its `type`
   * set, as a `MediaRecorder` gives it. Free to the player.
   */
  async transcribe(audio: Blob, options: { language?: string; hint?: string } = {}): Promise<string> {
    if (this.options.selfHosted) throw new YuminaError(503, "voice_input_unavailable", "This server has no speech-to-text yet.");
    const form = new FormData();
    form.append("file", audio, (audio as { name?: string }).name || "clip");
    const language = options.language ?? this.options.language;
    if (language) form.append("language", language);
    if (options.hint) form.append("hint", options.hint);
    const res = await this.call("/transcriptions", { method: "POST", body: form });
    return String((await res.json() as { text?: unknown }).text ?? "");
  }

  /** Someone in your game the player can talk to. `id` is your own id for them; one memory per character per save. */
  character(id: string, card: CardRef): Character { return new Character(this, id, card); }
  /** A whole card played by your game: all its AIs and the values they share. */
  /**
   * A whole card played by your game: all its AIs and the values they share. `name` is what it is
   * saved under; give each world its own when your game has several (it defaults to the card's id).
   */
  world(card: CardRef, name?: string): World {
    const key = name ?? ("id" in card ? card.id : "world");
    const world = new World(this, card, key);
    // A save loaded before this world was created still reaches it.
    if (this.loaded && key in this.loaded.worlds) world.session = this.loaded.worlds[key]!;
    this.worlds.set(key, world);
    return world;
  }

  /**
   * One object for your save file: the characters' memory and every world's session. Call it when
   * the game saves. Plain JSON.
   */
  save(): YuminaSave {
    const worlds: Record<string, WorldSession> = { ...(this.loaded?.worlds ?? {}) };
    for (const [key, world] of this.worlds) {
      if (world.session) worlds[key] = world.session;
      else delete worlds[key];
    }
    return { v: 1, memory: this.memory.head, worlds };
  }

  /**
   * Call when a save is loaded, before anyone speaks, with what `save()` returned; `null` for a new
   * game. Characters remember that save's timeline and each world picks up where that save left it.
   */
  load(saved: YuminaSave | null | undefined): void {
    this.loaded = saved && saved.v === 1 ? { v: 1, memory: saved.memory ?? null, worlds: { ...(saved.worlds ?? {}) } } : null;
    this.memory.load(this.loaded?.memory ?? null);
    for (const [key, world] of this.worlds) world.session = this.loaded?.worlds[key] ?? null;
  }

  /** @internal A streamed call: `on` hears each event before the last; resolves with the `done` event's data. */
  async stream(path: string, body: Record<string, unknown>, signal: AbortSignal | undefined, on: (event: string, data: Record<string, unknown>) => void): Promise<Record<string, unknown>> {
    const res = await this.call(path, {
      method: "POST", headers: { "content-type": "application/json" }, signal,
      body: JSON.stringify({ ...body, ...(this.options.language && (path === "/worlds/turns") ? { language: this.options.language } : {}) }),
    });
    let done: Record<string, unknown> | null = null;
    let failed: YuminaError | null = null;
    await readEvents(res, (event, data) => {
      if (event === "done") done = data;
      else if (event === "error") {
        const error = (data.error ?? {}) as { code?: string; message?: string };
        failed = new YuminaError(502, String(error.code ?? "error"), String(error.message ?? "The turn failed."));
      } else on(event, data);
    });
    if (failed) throw failed;
    if (!done) throw new YuminaError(502, "stream_ended", "The turn ended before it was finished.");
    return done;
  }

  /** @internal */
  async post(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const res = await this.call(path, {
      method: "POST", headers: { "content-type": "application/json" }, signal,
      body: JSON.stringify({ ...body, ...(this.options.language && (path === "/worlds/turns") ? { language: this.options.language } : {}) }),
    });
    return await res.json() as Record<string, unknown>;
  }

  /** @internal One turn at a time per player and game: later ones wait their turn. */
  enqueue<T>(job: () => Promise<T>): Promise<T> {
    const next = this.queue.then(job, job);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** @internal */
  async turn(body: Record<string, unknown>, options: SayOptions): Promise<Turn> {
    const stream = !!(options.onText || options.onLine);
    const res = await this.call("/turns", {
      method: "POST", headers: { "content-type": "application/json" }, signal: options.signal,
      body: JSON.stringify({ ...body, ...(this.options.language ? { language: this.options.language } : {}), ...(stream ? { stream: true } : {}) }),
    });
    if (!stream) return toTurn((await res.json() as { turn: Record<string, unknown> }).turn);
    let shown = "";
    let done: Turn | null = null;
    await readEvents(res, (event, data) => {
      if (event === "text") {
        shown = typeof data.replace === "string" ? data.replace : shown + String(data.delta ?? "");
        options.onText?.(shown);
      } else if (event === "line") {
        options.onLine?.(String(data.text ?? ""));
      } else if (event === "turn") {
        done = toTurn(data.turn as Record<string, unknown>);
      } else if (event === "error") {
        const error = (data.error ?? {}) as { message?: string; code?: string };
        throw new YuminaError(502, String(error.code ?? "error"), String(error.message ?? "The turn failed."));
      }
    });
    if (!done) throw new YuminaError(502, "no_turn", "The reply ended before the turn arrived.");
    return done;
  }
}

function toTurn(raw: Record<string, unknown>): Turn {
  const a = raw.action as (Record<string, unknown> | null | undefined);
  const y = (raw.yumina ?? {}) as { cost?: number; balance?: number | null };
  return {
    id: String(raw.id), character: String(raw.character), conversation: String(raw.conversation),
    text: String(raw.text ?? ""), choices: Array.isArray(raw.choices) ? raw.choices as string[] : [],
    outputs: (raw.outputs ?? {}) as Turn["outputs"],
    action: a ? {
      id: String(a.id), params: (a.params ?? {}) as TurnAction["params"], accepted: a.status === "accepted",
      ...(a.code ? { code: a.code as TurnAction["code"] } : {}), ...(a.reason ? { reason: String(a.reason) } : {}), ...(a.said ? { said: String(a.said) } : {}),
    } : null,
    memory: { head: String((raw.memory as { head?: string } | undefined)?.head ?? raw.id) },
    model: typeof raw.model === "string" ? raw.model : null,
    cost: typeof y.cost === "number" ? y.cost : null, balance: typeof y.balance === "number" ? y.balance : null,
    raw,
  };
}

/** Reads server-sent events off a fetch response: `event:` and `data:` lines, a blank line between events. */
async function readEvents(res: Response, on: (event: string, data: Record<string, unknown>) => void): Promise<void> {
  const reader = res.body?.getReader();
  if (!reader) throw new YuminaError(502, "no_stream", "This host did not stream.");
  const decoder = new TextDecoder();
  let buffer = "";
  const flush = (block: string) => {
    let event = "message", data = "";
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data += line.slice(5).trim();
    }
    if (data) on(event, JSON.parse(data) as Record<string, unknown>);
  };
  for (;;) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done }).replace(/\r\n/g, "\n");
    let at: number;
    while ((at = buffer.indexOf("\n\n")) >= 0) {
      flush(buffer.slice(0, at));
      buffer = buffer.slice(at + 2);
    }
    if (done) break;
  }
  if (buffer.trim()) flush(buffer);
}
