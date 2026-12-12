import { z } from "zod";
import { config } from "dotenv";

config({ path: "../../.env" });

// Edition is resolved BEFORE the schema so defaults can depend on it.
//   hosted — yumina.io: hub, billing, community, admin, multi-user auth.
//   local  — the open-source self-hosted build: no platform services, one
//            local account by default, embedded PGlite + on-disk assets.
// The open-source export pins this to "local"; the private build defaults to
// "hosted" and can be flipped with YUMINA_EDITION=local to test the OSS shape.
const RAW_EDITION = process.env.YUMINA_EDITION === "hosted" ? "hosted" : "local";
const IS_LOCAL = RAW_EDITION === "local";

/** Treat "" the same as unset so `.optional()` / `.default()` apply. */
const emptyToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const envSchema = z.object({
  DATABASE_URL: z.preprocess(
    (value) => {
      if (typeof value === "string" && value.trim() === "") return undefined;
      return value;
    },
    z.string().url().optional()
  ),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(100),
  /** How long a deploy keeps the old instance up for a reply still being written
   *  by a player's local model (lib/stream-registry.ts). 0 keeps the ordinary
   *  50-second drain. Must stay below the service's Railway drainingSeconds,
   *  or Railway kills the process mid-reply with no message to the player. */
  LOCAL_REPLY_DRAIN_SECONDS: z.coerce.number().int().min(0).max(3600).default(0),
  IMAGE_EXECUTION_MODE: z.enum(["embedded", "external"]).default("embedded"),
  IMAGE_EVENT_MAX_CONNECTIONS: z.coerce.number().int().min(1).max(50_000).default(25_000),
  YUMINA_EDITION: z.enum(["hosted", "local"]).default("hosted"),
  // single-user: one auto-signed-in local account, no login screen (local default).
  // multi-user: Better Auth email/password (+ optional social providers).
  YUMINA_AUTH_MODE: z.preprocess(emptyToUndefined, z.enum(["single-user", "multi-user"]).optional()),
  // Root folder for everything a local install persists (PGlite + assets).
  YUMINA_DATA_DIR: z.preprocess(emptyToUndefined, z.string().default(IS_LOCAL ? "./data" : "./.yumina-data")),
  // On-disk asset storage, used when no S3 bucket is configured. Resolved below.
  YUMINA_STORAGE_DIR: z.preprocess(emptyToUndefined, z.string().optional()),
  // Public origin of this deployment (cookies, CORS, links in emails, SEO).
  // Unset = derive from BETTER_AUTH_URL.
  PUBLIC_ORIGIN: z.preprocess(emptyToUndefined, z.string().url().optional()),
  // Bind address. Unset = Node's default (all interfaces, IPv6 included, which
  // Railway's networking needs). The local edition defaults to loopback below:
  // single-user mode has no login, so exposing it on a LAN makes everyone "you".
  HOST: z.preprocess(emptyToUndefined, z.string().optional()),
  PGLITE_DATA_DIR: z.preprocess(
    emptyToUndefined,
    z.string().default(process.env.NODE_TEST_CONTEXT ? "memory://" : IS_LOCAL ? "./data/pglite" : "./dev.db"),
  ),
  /**
   * Accounts created at or after this instant default story memory to 16,000
   * instead of carrying their whole context window. Unset = nobody is moved,
   * so the split ships dark and the behaviour change is one env flip that can
   * be reverted without a deploy. An explicit user choice always applies,
   * flag or no flag (packages/shared/src/story-memory.ts).
   */
  STORY_MEMORY_DEFAULT_AT: z.preprocess(emptyToUndefined, z.string().optional()),
  /**
   * Story memory for accounts older than STORY_MEMORY_DEFAULT_AT that never
   * chose one (tokens, e.g. 32000). Unset = they keep their whole window.
   * Meant to be flipped together with STORY_SUMMARY_DEFAULT_ON so what falls
   * out of the window is summarized rather than forgotten.
   */
  STORY_MEMORY_CARRIED_OVER_DEFAULT: z.preprocess(emptyToUndefined, z.coerce.number().int().positive().optional()),
  /**
   * Run the story summary for every player, not only those who installed the
   * memory extension or play a card that asks for it. Overflow-driven only:
   * it summarizes exactly what the trimmed window drops, so it costs nothing
   * until a chat outgrows its story memory. An explicit uninstall still wins.
   */
  STORY_SUMMARY_DEFAULT_ON: z.preprocess(
    (v) => (typeof v === "string" ? ["1", "true", "on"].includes(v.trim().toLowerCase()) : v),
    z.boolean().default(false),
  ),
  /**
   * Treat story memory as a RESERVATION rather than a leftover: the lorebook
   * budget becomes what remains after setting it aside, so triggered entries
   * trim to make room instead of the conversation being squeezed out. Only
   * bites when a world is large relative to the plan's window. Off = the
   * budget is the full window, exactly as before.
   */
  LOREBOOK_RESERVES_STORY_MEMORY: z.preprocess(
    (v) => (typeof v === "string" ? ["1", "true", "on"].includes(v.trim().toLowerCase()) : v),
    z.boolean().default(false),
  ),
  // The value in .env.example is public. Sessions, upload tokens and (without
  // ENCRYPTION_KEY) stored API keys all hang on this secret, so a production
  // server refuses to start with the placeholder rather than run forgeable.
  BETTER_AUTH_SECRET: z.string().min(1).refine(
    (value) => process.env.NODE_ENV !== "production" || value !== "your-secret-key-here",
    "BETTER_AUTH_SECRET is still the placeholder from .env.example. Set a long random value.",
  ),
  // Key material for encrypting stored BYOK API keys. Unset = derived from
  // BETTER_AUTH_SECRET (the historical behaviour, kept so existing rows keep
  // decrypting). Set it on a fresh install so rotating the auth secret never
  // bricks every stored provider key. Changing it AFTER keys exist invalidates them.
  ENCRYPTION_KEY: z.preprocess(emptyToUndefined, z.string().min(16).optional()),
  // Comma-separated retired key material, tried after ENCRYPTION_KEY when
  // decrypting. Rotate by moving the old value here (for a deployment that
  // never set ENCRYPTION_KEY, that is the old BETTER_AUTH_SECRET), re-encrypt
  // the rows, then drop it.
  ENCRYPTION_KEY_PREVIOUS: z.preprocess(emptyToUndefined, z.string().optional()),
  // Stable, comma-separated HMAC keys for deleted-identity tombstones. Put a
  // new key first and retain old keys while rotating. Falls back to the auth
  // secret for existing deployments, but production should set this explicitly.
  DELETED_IDENTITY_HMAC_SECRETS: z.string().default(""),
  BETTER_AUTH_URL: z.string().url().default("http://localhost:3000"),
  GOOGLE_CLIENT_ID: z.string().default(""),
  GOOGLE_CLIENT_SECRET: z.string().default(""),
  GITHUB_CLIENT_ID: z.string().default(""),
  GITHUB_CLIENT_SECRET: z.string().default(""),
  DISCORD_CLIENT_ID: z.string().default(""),
  DISCORD_CLIENT_SECRET: z.string().default(""),
  TWITTER_CLIENT_ID: z.string().default(""),
  TWITTER_CLIENT_SECRET: z.string().default(""),
  // krew.io inside Yumina (docs/superpowers/specs/2026-09-12-krew-yumina-identity-handoff-design.md).
  // KREW_CLIENT_ORIGIN = the origin the /krew page frames (prod: https://play.krew.io).
  // Empty = the /krew page reports "not available" and the token endpoint 404s,
  // so the feature is dark until the env is set — a kill switch without a deploy.
  KREW_CLIENT_ORIGIN: z.string().default(""),
  // Krew's API origin, echoed in the public config for the client's benefit.
  // Yumina never calls it; the frame talks to it directly.
  KREW_API_ORIGIN: z.string().default("https://game.krew.io"),
  // The krew TEST stack's client origin. `/krew?env=test` frames this instead of
  // KREW_CLIENT_ORIGIN so testers sign in through Yumina as usual while the game
  // runs on the hidden test servers. Empty = no test variant.
  KREW_TEST_CLIENT_ORIGIN: z.string().default("https://test.krew.io"),
  // `aud` claim krew checks on the identity token.
  KREW_TOKEN_AUDIENCE: z.string().default("krew.io"),
  APP_URL: z.string().url().default("http://localhost:5173"),
  PORT: z.coerce.number().default(3000),
  // S3-compatible storage (Railway Storage Buckets)
  AWS_S3_BUCKET_NAME: z.string().default(""),
  AWS_ACCESS_KEY_ID: z.string().default(""),
  AWS_SECRET_ACCESS_KEY: z.string().default(""),
  AWS_ENDPOINT_URL: z.string().default("https://t3.storageapi.dev"),
  AWS_DEFAULT_REGION: z.string().default("sjc"),
  // Cloudflare Turnstile (anti-bot)
  TURNSTILE_SECRET_KEY: z.string().default(""),
  // Resend (email) — required in production
  RESEND_API_KEY: process.env.NODE_ENV === "production" && !IS_LOCAL
    ? z.string().min(1, "RESEND_API_KEY is required in production")
    : z.string().default(""),
  // Official Yumina API keys (regular = self-signup users, invite = invite code users)
  YUMINA_OPENROUTER_KEY: z.string().default(""),
  YUMINA_INVITE_OPENROUTER_KEY: z.string().default(""),
  // Continuity judge (decision model after each reply — see lib/continuity).
  // Key falls back to YUMINA_OPENROUTER_KEY; URL/model default to OpenRouter's
  // decisions endpoint. CONTINUITY_DISABLED=true is the global kill switch.
  CONTINUITY_DISABLED: z.string().default(""),
  CONTINUITY_JEV_KEY: z.string().default(""),
  /** "off" disables Jev emotion cues on voice readout (lib/tts/emotion.ts). */
  TTS_EMOTION: z.string().default(""),
  /** "off" reads each reply in one voice again (lib/tts/cast.ts). */
  TTS_CAST: z.string().default(""),
  CONTINUITY_JEV_URL: z.string().default(""),
  CONTINUITY_JEV_MODEL: z.string().default(""),
  CONTINUITY_TIMEOUT_MS: z.coerce.number().int().positive().default(1500),
  // Missed-update repair (lib/continuity/missed-updates.ts): the decision model
  // spots state changes the story model forgot; "true" switches it off.
  MISSED_UPDATE_DISABLED: z.string().default(""),
  MISSED_UPDATE_TIMEOUT_MS: z.coerce.number().int().positive().default(2500),
  /** Platform model that writes the forgotten state (official key, platform-paid). */
  MISSED_UPDATE_MODEL: z.string().default("google/gemini-3-flash-preview"),
  // Stripe
  STRIPE_SECRET_KEY: z.string().default(""),
  STRIPE_WEBHOOK_SECRET: z.string().default(""),
  STRIPE_CONNECT_WEBHOOK_SECRET: z.string().default(""),
  // Redis (shared state for multi-replica scaling)
  REDIS_URL: z.string().default(""),
  // Read replica (optional — falls back to DATABASE_URL if not set)
  DATABASE_READ_URL: z.string().default(""),
  // Client-side execution deadline, with connection disposal on timeout.
  // Explicit maintenance work has a separate bounded 5-minute scope.
  DATABASE_QUERY_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300_000).default(60_000),
  // Temporary diagnostic capture; zero disables it. Never opens a debug port.
  RUNTIME_CPU_PROFILE_SECONDS: z.coerce.number().int().min(0).max(180).default(0),
  // Same capture, armed when the event loop stays saturated for a minute; at
  // most one per process every six hours. Zero disables it.
  RUNTIME_STALL_PROFILE_SECONDS: z.coerce.number().int().min(0).max(120).default(30),
  // A main thread stuck this long in one synchronous call is killed so the platform restarts it
  // (lib/freeze-watchdog.ts). 0 turns it off; off by default outside hosted production, where a
  // debugger paused at a breakpoint would look the same.
  FREEZE_RESTART_SECONDS: z.coerce.number().int().min(0).max(600)
    .default(!IS_LOCAL && process.env.NODE_ENV === "production" ? 30 : 0),
  // The Studio assistant's own service (routes/agent.ts, the outside-AI agent API and /mcp), on
  // the private network. When set, this process relays those requests there and runs none of
  // them itself (lib/studio-agent-proxy.ts). Unset: everything runs here, as before.
  STUDIO_AGENT_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
  // PostHog analytics
  POSTHOG_API_KEY: z.string().default(""),
  POSTHOG_HOST: z.string().default("https://us.i.posthog.com"),
  // Reddit Ads Conversions API (server-side Purchase/SignUp reporting).
  // Empty token disables sends entirely (dev/local). Pixel id must match the
  // browser pixel in packages/app/index.html so dedupe-by-conversion_id works.
  REDDIT_CAPI_TOKEN: z.string().default(""),
  REDDIT_PIXEL_ID: z.string().default("a2_jeuli9udatr6"),
  // TikTok Events API (server-side copy of the browser pixel's conversions).
  // Empty token disables sends. Pixel id must match packages/app/index.html.
  // Test code (Events Manager → Test events) tags sends as tests when set.
  TIKTOK_EVENTS_ACCESS_TOKEN: z.string().default(""),
  TIKTOK_PIXEL_ID: z.string().default("DB47JFBC77UA626ELO2G"),
  TIKTOK_EVENTS_TEST_CODE: z.string().default(""),
  // OpenAI — used for content embeddings (Phase 7 reco). Empty string
  // disables embedding generation; existing embeddings still work.
  OPENAI_API_KEY: z.string().default(""),
  // AI media generation (ComfyUI workers). All empty by default — the whole
  // feature is disabled unless a provider is configured.
  // RunPod serverless endpoint(s) running runpod/worker-comfyui (production
  // path). Comma-separated for multi-region failover — the provider health-
  // checks each and submits to the healthiest (e.g. "abc123,def456").
  RUNPOD_API_KEY: z.string().default(""),
  OPENROUTER_IMAGE_API_KEY: z.string().default(""),
  // "comfy-router": the models Router serves better go there first (see
  // routerFirst; OpenRouter prices on our team workspace), OpenRouter whenever
  // Router refuses before dispatching (concurrency, credits). Default: OpenRouter only.
  SMART_IMAGE_PROVIDER: z.enum(["openrouter", "comfy-router"]).default("openrouter"),
  // A Comfy team-workspace key for Router; empty uses COMFY_CLOUD_API_KEY.
  COMFY_ROUTER_API_KEY: z.string().default(""),
  // Fleet limits are deploy-time controls, never values supplied by the client.
  // Raising the ceiling requires provider capacity and load-test evidence.
  OPENROUTER_IMAGE_MAX_CONCURRENT: z.coerce.number().int().min(1).max(5000).default(10),
  // Was capped at 10 and defaulted to 4 because each in-flight response cost
  // roughly five copies of the picture in memory. The reader now decodes as the
  // bytes arrive (lib/generation/image-response.ts), which measured 81MB -> 30MB
  // of peak for a typical 2K image, so eight concurrent now costs less than the
  // old four did. The ceiling is raised well past the new default so this can be
  // tuned from the environment once the container's real memory is known,
  // without another deploy.
  OPENROUTER_IMAGE_LOCAL_CONCURRENT: z.coerce.number().int().min(1).max(64).default(8),
  OPENROUTER_IMAGE_MAX_QUEUED: z.coerce.number().int().min(1).max(50_000).default(100),
  // Per-creator jobs in flight. Was the shared GPU cap of 2, which a creator hit
  // after two clicks on a two-minute model; smart jobs cost us no GPU, so let
  // them queue. The fleet limits above still bound total load.
  OPENROUTER_IMAGE_MAX_ACTIVE_PER_USER: z.coerce.number().int().min(1).max(50).default(4),
  // Daily supplier-cost reservation (USD); isolates image spend from chat.
  OPENROUTER_IMAGE_DAILY_BUDGET_USD: z.coerce.number().positive().default(25),
  // One creator's own 24h image spend may use at most this share of that budget. Default 1 (no per-creator
  // cap beyond the budget itself): at 0.2 a paying creator was stopped after ~20 pictures ($5) for the day and
  // Studio batches stalled. Spend caps must sit far above normal heavy use; set this only to deliberately
  // stop one person from using up the whole budget.
  OPENROUTER_IMAGE_USER_SHARE: z.coerce.number().positive().max(1).default(1),
  // The workbench tool lane (fal): its own fleet-wide 24h provider budget (USD), and one creator's share of it.
  MEDIA_TOOLS_DAILY_BUDGET_USD: z.coerce.number().positive().default(300),
  MEDIA_TOOLS_USER_SHARE: z.coerce.number().positive().max(1).default(0.2),
  RUNPOD_COMFY_ENDPOINT_ID: z.string().default(""),
  // Comfy Cloud workspace API key. Used only when GENERATION_PROVIDER is
  // "comfy-cloud"; otherwise RunPod, then COMFY_LOCAL_URL, is picked.
  COMFY_CLOUD_API_KEY: z.string().default(""),
  COMFY_CLOUD_URL: z.string().default("https://cloud.comfy.org"),
  // Viggle (JST-2) scene model: AI scenes for the blockout builder. Empty
  // hides the option.
  VIGGLE_API_KEY: z.string().default(""),
  GENERATION_PROVIDER: z.enum(["", "runpod", "local", "comfy-cloud"]).default(""),
  // Our Comfy API deployments (https://<deployment>.run.comfy.app). The image
  // one serves 自定义生图 in place of the shared pool; the other is the
  // per-turn illustration build.
  COMFY_IMAGE_DEPLOY_URL: z.string().default(""),
  COMFY_DEPLOY_URL: z.string().default(""),
  // The live-character build (comfyui_yumina_rig: layer split + rig build);
  // its edit-model drawings run on COMFY_IMAGE_DEPLOY_URL.
  COMFY_RIG_DEPLOY_URL: z.string().default(""),
  /** Rig and LoRA-training deployments (URLs, comma-separated) whose build has the file nodes (YuminaRigFileIn/Out,
   *  YuminaLoraFileIn/Out): projects, packs, turn bundles, datasets and LoRAs go in and out as plain files there, not
   *  carrier PNGs (rig/deploy.ts). Any other keeps carrier PNGs. */
  COMFY_FILE_DEPLOYS: z.string().default(""),
  /** Rig deployments (URLs, comma-separated) whose build has YuminaRigBodyFill: a new character made there gets what
   *  her hair hides of her body from a picture of the body alone (rig/partners.ts rigBodyPicture). Any other is
   *  built as before. */
  COMFY_BODY_FILL_DEPLOYS: z.string().default(""),
  // The live characters' own image deployment (the same models as COMFY_IMAGE_DEPLOY_URL): their drawings and head
  // turns run here, off the story illustrations' queue. Empty: they share COMFY_IMAGE_DEPLOY_URL.
  COMFY_RIG_IMAGE_DEPLOY_URL: z.string().default(""),
  // LoRA training (comfyui_yumina_lora_train: kohya sd-scripts on Anima Base). Its dataset drawings and
  // sample pictures run on COMFY_IMAGE_DEPLOY_URL.
  COMFY_TRAIN_DEPLOY_URL: z.string().default(""),
  // "1": creators train their own Anima LoRAs in the workbench (lib/lora-train). Off: no UI, no routes.
  LORA_TRAINING: z.string().default(""),
  // Platform styles marked optIn (e.g. anime-story) are offered only when
  // listed here (comma-separated slugs), once the deployment carries them.
  IMAGE_OPT_IN_STYLES: z.string().default(""),
  // Per-turn pictures (experimental, opt-in per player in Settings › Display).
  // Off unless "1"; needs a generation provider and YUMINA_OPENROUTER_KEY.
  PER_TURN_IMAGES: z.string().default(""),
  PER_TURN_IMAGE_CHECKPOINT: z.string().default("waiIllustriousSDXL_v170.safetensors"),
  // "file:weight[:trigger words]" joined by "|". Always applied, e.g. the DMD2 speed LoRA.
  PER_TURN_IMAGE_LORAS: z.string().default(""),
  // Same format: the house art style, dropped when an author's portrait sets the style.
  PER_TURN_IMAGE_STYLE_LORAS: z.string().default(""),
  // "steps:cfg:sampler:scheduler" for the primary recipe, e.g. "8:2:euler:sgm_uniform"
  // for SDXL-Lightning. Empty: derived from the LoRAs (speed LoRA → 8 steps lcm).
  PER_TURN_IMAGE_SAMPLING: z.string().default(""),
  // Quality tags leading every prompt, and the base negative prompt, for the
  // configured checkpoint (each model card has its own). Empty: the defaults.
  PER_TURN_IMAGE_QUALITY: z.string().default(""),
  PER_TURN_IMAGE_NEGATIVE: z.string().default(""),
  // "1": append the tagger's plain-English caption after the tags, for
  // checkpoints trained on natural-language captions (RouWei).
  PER_TURN_IMAGE_CAPTION: z.string().default(""),
  // "steps:cfg:sampler:scheduler" for the optional fine redraw: the speed
  // LoRAs are dropped and the checkpoint runs its full schedule (sharper
  // lines, ~2x the GPU time). Empty: no fine redraw is offered.
  PER_TURN_IMAGE_FINE_SAMPLING: z.string().default(""),
  // A picture of characters with an author's portrait is drawn by this
  // multi-reference edit model (Qwen-Image-Edit 2511) from the portraits
  // themselves. Empty: the older SDXL + IP-Adapter path.
  PER_TURN_IMAGE_EDIT_MODEL: z.string().default(""),
  // "1": sex acts with portraits go to the edit model too (it keeps the face
  // but doesn't draw the act); otherwise they are drawn by the SDXL path from
  // the characters' tags alone. Nudity without an act always goes to it.
  PER_TURN_IMAGE_EDIT_EXPLICIT: z.string().default(""),
  // Non-explicit moments without portraits are drawn by this story model
  // (Z-Anime) from the tagger's caption. Empty: the SDXL path.
  PER_TURN_IMAGE_STORY_MODEL: z.string().default(""),
  // Anima (CircleStone's anime DiT, licensed through Comfy) draws every moment
  // without portraits, explicit or not, and sex acts with them. Empty: the
  // story/SDXL routes. Its text encoder and VAE are fixed (qwen_3_06b_base,
  // qwen_image_vae).
  PER_TURN_IMAGE_ANIMA_MODEL: z.string().default(""),
  // "steps:cfg:sampler:scheduler" for it. Empty: 10:1:euler:simple for the
  // Turbo distill (file name contains "turbo"), else 30:4:er_sde:simple.
  PER_TURN_IMAGE_ANIMA_SAMPLING: z.string().default(""),
  // The SDXL checkpoint for explicit moments, when it differs from
  // PER_TURN_IMAGE_CHECKPOINT. Same LoRAs and sampling.
  PER_TURN_IMAGE_EXPLICIT_CHECKPOINT: z.string().default(""),
  // The players' "detailed" style (Settings › Story illustrations): Anima's
  // full model, e.g. anima-aesthetic-v1.1.safetensors, drawn instead of
  // PER_TURN_IMAGE_ANIMA_MODEL. Empty: the style isn't offered.
  PER_TURN_IMAGE_ANIMA_DETAILED_MODEL: z.string().default(""),
  // "steps:cfg:sampler:scheduler" for it. Empty: 30:4:er_sde:simple (its card).
  PER_TURN_IMAGE_ANIMA_DETAILED_SAMPLING: z.string().default(""),
  // The players' "vivid" style: an Illustrious checkpoint (e.g.
  // waiIllustriousSDXL_v170.safetensors) for one-person pictures; two or more
  // people stay on Anima. Empty: the style isn't offered.
  PER_TURN_IMAGE_VIVID_CHECKPOINT: z.string().default(""),
  // "steps:cfg:sampler:scheduler" for it. Empty: 20:5:euler_ancestral:normal
  // (as good as 28 steps on 4 real turns, ~6.5s; bench 2026-11-14).
  PER_TURN_IMAGE_VIVID_SAMPLING: z.string().default(""),
  // Workbench platform styles (their slugs, comma-separated) offered as story-illustration bases
  // beside Anima and the vivid checkpoint; only SDXL ones that read tags are taken. Empty: none.
  PER_TURN_IMAGE_SDXL_BASES: z.string().default(""),
  // "1": authors bind Anima LoRAs to a card (art style) and its characters,
  // players to their persona, and story illustrations are drawn with them.
  // The LoRAs are uploaded to the Comfy Cloud workspace library. Off: no UI,
  // no import on Comfy, bindings are ignored.
  TURN_IMAGE_LORAS: z.string().default(""),
  // "1": the workbench's custom images take creators' LoRAs on Comfy Cloud too
  // (SDXL-family LoRAs on the SDXL styles, Anima LoRAs on the Anima styles),
  // uploaded to the same workspace library. Off: platform models only, as before.
  WORKBENCH_LORAS: z.string().default(""),
  // Our storage keeps every LoRA; the Comfy library is a cache of them. A
  // library file no row has drawn with for this many days is deleted from the
  // library and uploaded again on its next use. 0: never evicted.
  TURN_IMAGE_LORA_EVICT_DAYS: z.coerce.number().int().min(0).default(30),
  // What one account may keep in the Comfy library for this.
  /** "0" turns off creators' own base models (SDXL checkpoints in the Comfy library). */
  /** Story illustrations' polish: "", "hires", "face" or "hires,face" (illustrate.ts polishGraph). */
  PER_TURN_IMAGE_POLISH: z.string().default(""),
  /** The hires pass: scale:denoise:steps. */
  PER_TURN_IMAGE_HIRES: z.string().default("1.5:0.4:14"),
  PER_TURN_IMAGE_UPSCALER: z.string().default("RealESRGAN_x4plus_anime_6B.pth"),
  /** "" (our deployment has no photo upscaler): a realistic base's second pass starts from a plain resize. */
  PER_TURN_IMAGE_REAL_UPSCALER: z.string().default(""),
  TURN_IMAGE_CHECKPOINTS: z.string().default(""),
  /** Base models one account may keep (each ~7 GB; collected ones from the square don't count). */
  TURN_IMAGE_CHECKPOINT_MAX_PER_USER: z.coerce.number().int().min(0).default(5),
  TURN_IMAGE_LORA_MAX_PER_USER: z.coerce.number().int().min(1).default(20),
  TURN_IMAGE_LORA_MAX_BYTES_PER_USER: z.coerce.number().int().min(1).default(4 * 1024 ** 3),
  // What a per-turn picture costs (mushies), and how many each account gets free.
  PER_TURN_IMAGE_PRICE_MUSHIES: z.coerce.number().min(0).default(12),
  PER_TURN_IMAGE_FREE_COUNT: z.coerce.number().int().min(0).default(5),
  // Draw limits: per player per minute, per player at once, and site-wide per
  // UTC day (0 = no daily ceiling). Over a limit the draw answers "busy"/"unavailable".
  PER_TURN_IMAGE_MAX_PER_MINUTE: z.coerce.number().int().min(1).default(10),
  PER_TURN_IMAGE_MAX_ACTIVE_PER_USER: z.coerce.number().int().min(1).default(2),
  PER_TURN_IMAGE_DAILY_CAP: z.coerce.number().int().min(0).default(20_000),
  // Pictures one save's card interface may ask for in a day (api.images.generate); 0 = no cap.
  CARD_IMAGE_SESSION_DAILY_CAP: z.coerce.number().int().min(0).default(40),
  // Tagging models (comma-separated, tried in order). Empty = the built-in list.
  PER_TURN_TAG_MODEL: z.string().default(""),
  // Direct ComfyUI server (http://127.0.0.1:8188) — local development only.
  COMFY_LOCAL_URL: z.string().default(""),
  // Scene video, the realtime film (experimental, opt-in per player, paid in mushies).
  // Off unless "1"; needs COMFY_CLOUD_API_KEY and YUMINA_OPENROUTER_KEY.
  REALTIME_FILM: z.string().default(""),
  // Comfy Cloud's price of one GPU-second in USD, what film clips are billed from.
  REALTIME_FILM_GPU_USD_PER_SEC: z.string().default(""),
  // Our own Comfy API deployment for scene video clips (build "yumina-film"), e.g.
  // https://dep-….run.comfy.app. Empty: clips render on the shared Comfy Cloud pool.
  REALTIME_FILM_DEPLOY_URL: z.string().default(""),
  /** Our always-warm Comfy deployment (the 自定义生图 build, which also carries
   *  Wan 2.2): video lane Wan jobs run here instead of the shared pool. */
  // Model-volume regions for user LoRA/checkpoint distribution, as
  // "dataCenterId:networkVolumeId" pairs, comma-separated
  // (e.g. "EU-CZ-1:6mf2cryrph,US-IL-1:0g073cgjw6").
  RUNPOD_MODEL_REGIONS: z.string().default(""),
  // Optional stable sync-pod ownership scope. Defaults to the Railway
  // environment ID, or auth origin locally; never share it across databases.
  RUNPOD_SYNC_NAMESPACE: z.string().trim().max(80).default(""),
  // Base64-encoded OpenSSH private key whose public half is injected into
  // sync pods via PUBLIC_KEY (the server drives downloads over SSH).
  RUNPOD_SSH_PRIVATE_KEY: z.string().default(""),
  RUNPOD_SSH_PUBLIC_KEY: z.string().default(""),
  // Optional Civitai API token for downloading gated models.
  CIVITAI_API_TOKEN: z.string().default(""),
  // Platform daily reset clock — ONE universal boundary for ALL users.
  // Check-in AND daily-supply recovery both reset at 04:00 in this IANA
  // zone. Asia/Shanghai = UTC+8 with no DST, so the boundary is a fixed
  // 20:00 UTC every day. ~86% of users are already UTC+8 (Shanghai/Taipei/
  // Hong Kong), so 04:00 Beijing IS their local 4 AM. Non-UTC+8 users reset
  // at their local midday — an accepted tradeoff for a single global clock.
  // Must match 'Asia/Shanghai' hardcoded in scripts/install-daily-recovery-fn.sql.
  YUMINA_CHECKIN_TIME_ZONE: z.string().default("Asia/Shanghai"),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment variables:", parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
export const IS_DEV = process.env.NODE_ENV !== "production";

/** "hosted" (yumina.io) or "local" (open-source self-hosted build). */
export const EDITION = env.YUMINA_EDITION;
export const IS_LOCAL_EDITION = EDITION === "local";
/** Effective auth mode: local edition defaults to a single auto-signed-in account. */
export const AUTH_MODE: "single-user" | "multi-user" =
  env.YUMINA_AUTH_MODE ?? (IS_LOCAL_EDITION ? "single-user" : "multi-user");
/** Where on-disk assets live when S3 is not configured. */
export const STORAGE_DIR = env.YUMINA_STORAGE_DIR ?? `${env.YUMINA_DATA_DIR.replace(/[\/]+$/, "")}/assets`;
/** Bind address for the HTTP server; undefined keeps Node's dual-stack default. */
export const BIND_HOST: string | undefined = env.HOST ?? (IS_LOCAL_EDITION ? "127.0.0.1" : undefined);
/** Canonical public origin (no trailing slash). */
export const PUBLIC_ORIGIN = (env.PUBLIC_ORIGIN ?? env.BETTER_AUTH_URL).replace(/\/+$/, "");
