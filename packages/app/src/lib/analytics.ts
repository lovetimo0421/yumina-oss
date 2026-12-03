/**
 * Typed PostHog event emitter.
 *
 * Goals:
 *  - One call site for every custom event so the taxonomy is discoverable
 *    by reading this file.
 *  - Auto-tag every event with `environment` so prod/dev/preview never
 *    cross-pollute dashboards.
 *  - No-op at runtime if PostHog isn't loaded (VITE_PUBLIC_POSTHOG_PROJECT_TOKEN
 *    missing, ad-blocker, analytics opt-out). Never throws.
 *
 * Event names all use the `hub_` prefix to visually group them in the
 * PostHog event list and to avoid clashing with autocapture ($pageview
 * etc.).
 *
 * Properties shared by every event:
 *  - environment: "production" | "development" | "preview"
 *  - app_release:  git SHA or tag if exposed via VITE_APP_RELEASE
 *
 * Add new events at the bottom of the HubEventMap and the compiler will
 * force you to handle them in the capture() switch.
 */

import posthog from "posthog-js";
import { rememberAiReferrer, type AiReferrer } from "./ai-referrer";
import { isAnalyticsEnabled } from "./analytics-enabled";
import { arrivalProperties } from "./arrival-attribution";
import { queueFeedEvent, type FeedBeaconEvent } from "./feed-beacon";
import { linkObservedGameGuest } from "./game-identity";

export type CreatorLearningEvent = {
  release: string;
  flow_id: string;
  /** A lesson id from the learning catalog, or the welcome / finish screens. */
  step: string;
  action: "view" | "start" | "resume" | "restart" | "complete" | "skip" | "pause" | "dismiss" | "error";
  reason?: "save" | "start" | "model" | "provider" | "credits" | "promptCost" | "modelAccess" | "busy" | "tooLong" | "access" | "connection" | "request";
  outcome?: "all_verified" | "walkthrough";
};

export function captureCreatorLearningEvent(props: CreatorLearningEvent): void {
  try {
    if (typeof window === "undefined") return;
    // Explicit allowlist: never forward card names, text, prompts or raw errors.
    posthog.capture("creator_learning", {
      release: props.release, flow_id: props.flow_id, step: props.step, action: props.action,
      ...(props.reason && { reason: props.reason }), ...(props.outcome && { outcome: props.outcome }),
      environment: ENVIRONMENT, app_release: APP_RELEASE,
    });
  } catch { /* Analytics cannot interrupt creation. */ }
}

/**
 * Narrow environment label. Read from Vite's MODE first (set by Vite CLI).
 * `?.` because `tsx --test` has no import.meta.env, and this module is now
 * pulled in transitively by lib/feedback — a store under test that can show a
 * pill would otherwise throw at import time.
 */
function detectEnvironment(): "production" | "development" | "preview" {
  const mode = import.meta.env?.MODE;
  if (mode === "production") return "production";
  if (mode === "preview") return "preview";
  return "development";
}

const ENVIRONMENT = detectEnvironment();
const APP_RELEASE = import.meta.env?.VITE_APP_RELEASE ?? "unknown";

/**
 * Every hub event's payload. Extend this map — do NOT call
 * `posthog.capture(arbitraryString, ...)` elsewhere.
 */
export type HubEventMap = {
  persona_selection: import("./refresh-chat-persona").PersonaSelectionEvent;
  quest_entry: { cached: boolean };
  /** Render readiness is a double-frame proxy, not proof of pixels presented by Safari. */
  quest_board_render: { phase: "mount" | "ready_proxy"; duration_ms: number; cached: boolean };
  quest_request: { operation: "board" | "claim"; request_id: number; duration_ms: number; outcome: "success" | "error" | "timeout" | "cancelled" };
  /** Client elapsed time through fetch, body decoding and accepting a Discover page; excludes paint. */
  hub_feed_load: {
    mode: "initial" | "append" | "refresh";
    outcome: "success" | "error";
    status: number | null;
    duration_ms: number;
    page_size: number;
  };
  /** The /krew page mounted its game frame (krew.io running inside Yumina). */
  krew_embed_loaded: { signed_in: boolean; has_path: boolean };
  /** How the page answered the krew frame's identity request. */
  krew_auth_handoff: {
    outcome:
      | "token"
      | "unauthenticated"
      | "error"
      | "login_redirect"
      | "login_dialog"
      | "login_popup_success"
      | "login_popup_error"
      | "login_popup_blocked"
      | "login_email_success";
  };
  /**
   * A world card became visible in the viewport (≥500ms dwell, 50% of
   * card area shown). Debounced per-card-per-session via the feature
   * render layer; this function doesn't do any dedup.
   */
  hub_impression: {
    world_id: string;
    creator_id: string;
    surface:
      | "recommended" | "popular" | "newest" | "following" | "search" | "featured" | "category"
      | "continue" | "because_played" | "trending" | "new_rising";
    position: number;
    feed_request_id: string | null;
    attribution_token?: string;
  };

  /**
   * User clicked a hub card (before the preview modal opens). Fired on
   * every click regardless of what happens next.
   */
  hub_click: {
    world_id: string;
    creator_id: string;
    surface: HubEventMap["hub_impression"]["surface"];
    position: number;
    feed_request_id: string | null;
    attribution_token?: string;
  };

  /**
   * Preview modal successfully rendered — user is actually looking at
   * world details. Distinguishes a real "engaged view" from a bot-like
   * rapid click that dismisses immediately.
   */
  hub_preview_open: {
    world_id: string;
    creator_id: string;
    source: "card" | "deep-link" | "notification";
  };

  /**
   * Preview modal closed. `dwell_ms` measures engaged look-time at the
   * world detail. Close reason lets us separate "didn't care" from
   * "explicitly rejected" later.
   */
  hub_preview_close: {
    world_id: string;
    dwell_ms: number;
    reason: "backdrop" | "close-button" | "navigated-away" | "other";
    surface?: string | null;
    position?: number | null;
    feed_request_id?: string | null;
    attribution_token?: string;
  };

  /**
   * User clicked "Start Playing" from the preview modal. This is the
   * play intent for the recommendation funnel. Fires
   * on the click itself (before the actual session is provisioned) so
   * we count intent even when the server call fails. The server will
   * still get its own play-session-created log separately, so we never
   * rely on this event alone for billing or progression.
   */
  hub_play_start: {
    world_id: string;
    creator_id: string;
    /** Whether the user was authenticated at the moment of the click. */
    authenticated: boolean;
    /**
     * Was this a returning play (world already in library) or a new
     * session from discovery? Helps separate re-engagement from
     * first-time conversion.
     */
    in_library: boolean;
    /** Slate attribution (Ship 1): which feed placement led to this play.
     * Present when the preview was opened from a tracked HubCard; absent
     * for deep links / notifications / library entries. */
    surface?: HubEventMap["hub_impression"]["surface"] | null;
    position?: number | null;
    feed_request_id?: string | null;
    attribution_token?: string;
  };

  /**
   * User clicked "Add to Library" from the preview modal. Another
   * save intent, including login gates and failed mutations. The server
   * alone records a confirmed save.
   */
  hub_library_add: {
    world_id: string;
    creator_id: string;
    surface?: string | null;
    position?: number | null;
    feed_request_id?: string | null;
    attribution_token?: string;
  };

  /**
   * A feedback pill was shown. Volume per active user is the redesign's KPI.
   * `text` is the (authored, truncated) copy so error pills can be attributed
   * to the flow that failed — without it, "235 error pills on /app/library"
   * was an unanswerable number.
   */
  feedback_pill_shown: {
    kind: "notice" | "error" | "undo" | "progress" | "persistent" | "legacy";
    text?: string;
  };

  /** The tab reloaded itself (or the user clicked Refresh) to pick up a deploy. */
  deploy_reload: {
    trigger: "navigate" | "resume" | "manual";
  };

  /** The canvas's resource-pack drawer, step by step: opened, a pack looked
   *  at, its canvas shown, opened large, added to the card. Whether anyone
   *  uses packs, and where they stop. */
  studio_pack: {
    step: "drawer_open" | "peek" | "peek_canvas" | "browse" | "install" | "publish" | "try_on";
    pack_id?: string;
    /** publish only: where the button was (drawer, market page, save window). */
    from?: string;
    /** try_on only: shown on the open card, or on a blank one. */
    on?: "card" | "blank";
    source?: "hub" | "library";
    kind?: "module" | "template";
    /** install only: the row's button, a drag onto the board, the peek's
     *  button, or the large view's. */
    via?: "button" | "drag" | "peek" | "browse" | "switcher";
    /** The pack is tagged with a language other than the viewer's. */
    other_language?: boolean;
  };
  /** The blueprint (Studio) opened for a card: the funnel's first step. */
  studio_blueprint_opened: {
    world_id: string;
    /** How many modules the card has when it opens — a 0 is a new author. */
    modules: number;
  };
  /** A save from inside Studio landed. */
  studio_blueprint_saved: {
    world_id: string;
    trigger: "manual" | "autosave" | "unsaved_chip" | "merged_retry";
  };
  /** A playtest session started from Studio (docked or full-screen). */
  studio_playtest_started: {
    world_id: string;
    /** "start" = a fresh session, "checkpoint" = from a saved test start. */
    from: "start" | "checkpoint";
  };
  /** Something was added to the board through the add menu or a block's "+". */
  studio_object_added: {
    world_id: string;
    kind: "module" | "worker" | "opening" | "setting" | "variable" | "behavior" | "interface";
    /** "menu" = the toolbar's add menu, "block" = a block's own "+". */
    via: "menu" | "block";
  };
  /** A slot was taken out of the board's "Add" tray (or the packs page opened from it). */
  studio_tray_pick: {
    world_id: string;
    item: "state" | "behavior" | "audio" | "image" | "background" | "packs";
  };
  /**
   * The box that makes a picture on a canvas spot (see spot-generate.tsx):
   * opened, a run started from it, its picture put in the spot, a run failed
   * or was refused. `spot` is where it was opened.
   */
  studio_spot_generate_open: { world_id: string; spot: "cover" | "scene" | "background" | "portrait" };
  studio_spot_generate_submit: { world_id: string; spot: "cover" | "scene" | "background" | "portrait" };
  studio_spot_generate_placed: { world_id: string; spot: "cover" | "scene" | "background" | "portrait" };
  /** The board's own Make (the dock, or right-click → make here): a picture left loose on the board. */
  studio_board_make_open: { world_id: string; via: "dock" | "menu" };
  studio_spot_generate_failed: { world_id: string; spot: "cover" | "scene" | "background" | "portrait"; code: string };
  /**
   * The assistant's media card (a picture, a clip, a voice line, music, a sound, a 3D model): shown,
   * answered yes or no, put on the card, or failed. `kind` is what it makes.
   */
  studio_assistant_media_proposed: { world_id: string; kind: string };
  studio_assistant_media_approved: { world_id: string; kind: string };
  studio_assistant_media_declined: { world_id: string; kind: string };
  studio_assistant_media_placed: { world_id: string; kind: string; where: string; by: "button" | "menu" | "drop" };
  studio_assistant_media_failed: { world_id: string; kind: string; code: string };
  /** A made thing was put on the card, from either door (the box on a canvas spot, the assistant's card). */
  studio_media_placed: { world_id: string; source: "spot" | "assistant" | "assistant_drop"; kind: string; where: string };
  /** A switch in the board's View menu was used. `on` is the state it was switched to. */
  studio_view_toggle: {
    world_id: string;
    item: "wires" | "lock" | "tidy" | "legend" | "estimate" | "rail" | "ai-table" | "ai-calls" | "ai-lineup" | "list-pin";
    on: boolean;
  };
  /**
   * The creator zoomed in far enough for rows to show their text — the first
   * time per board visit. Tells us whether zoom-to-read is being found.
   */
  studio_board_read: {
    world_id: string;
    zoom: number;
  };
  /**
   * The 画布 switch flipped. Before this the only record was an autocapture
   * click whose aria-checked had to be read backwards. `via` is the pill
   * itself or the beta intro's 「打开画布试试」; `surface` is "studio" on a
   * phone, where the switch opens the phone shell and not a board.
   */
  studio_surface_switch: {
    to: "visual" | "classic";
    via: "pill" | "intro";
    surface: "canvas" | "studio";
  };
  /** The creator's own reaction to an assistant run (Studio AI panel). Paired
   *  server-side with studio_agent_run_end (same run_id), which records what the
   *  run did and left: together they replace guessing satisfaction from words. */
  studio_assistant_action: {
    world_id: string;
    /** The run acted on: the newest run for undo/regenerate/feedback, the live run for stop. */
    run_id: string | null;
    action: "undo" | "regenerate" | "stop" | "resume_credits" | "continue" | "job_start" | "model_switch";
    model: string;
    /** model_switch: where the switch came from, and to what. */
    source?: "picker" | "pause_card" | "image_notice";
    to_model?: string;
    /** job_start: the estimate the creator accepted. */
    credits?: number | null;
  };
  studio_recovery_notice: { run_id: string | null; state: "reconnecting" | "reconnected" };
  studio_recovery_check: { world_id: string; run_id: string | null; outcome: "running" | "paused" | "result" | "unavailable" | "no_result" };
  /** 👍 / 👎 under a finished assistant run. */
  studio_assistant_feedback: {
    world_id: string;
    run_id: string;
    rating: "up" | "down";
    model: string;
  };
  /** An official theme or layout was applied in the player-view tab. */
  studio_look_applied: {
    world_id: string;
    kind: "theme" | "layout";
    /** The official preset id, or "none" when switching back to the platform default. */
    id: string;
  };

  /**
   * One step on the way into games (游戏模组 / 开发者). One event with a step so PostHog funnels
   * read straight off it: studios from the landing page to live, players from a game page to a
   * download, creators from a game page into Studio. Ids only, never names or text.
   */
  games_funnel: {
    step:
      | "landing_view" | "register_open" | "registered" | "manifest_saved" | "try_turn"
      | "code_view" | "code_copy" | "ai_copy" | "submitted"
      | "mods_view" | "game_view" | "download_click" | "write_click" | "starter_download"
      | "pack_click" | "pack_view" | "pack_try" | "pack_download";
    kind?: "game" | "mod";
    game_id?: string;
    lang?: string;
    /** ai_copy: which block was copied (the connect command or the starter prompt). */
    what?: "command" | "prompt";
  };

  /** Bounded, geometry-only diagnostics for mobile resume/interaction recovery. */
  ui_recovery: {
    reason: "viewport_resume" | "outer_scroll" | "orphaned_overlay_lock";
    previousHeight?: number;
    height?: number;
    layoutHeight?: number;
    visualHeight?: number;
    keyboardInset?: number;
    scrollTarget?: "html" | "body" | "root" | "shell" | "shell_content" | "editor_main";
    previousScrollTop?: number;
    scrollTop?: number;
  };
};

/**
 * Capture a typed hub event. Safe to call before PostHog has loaded —
 * events queue on the PostHog stub until initialization completes.
 *
 * Always returns undefined so callers don't accidentally chain on it.
 */
export function captureHubEvent<K extends keyof HubEventMap>(
  event: K,
  props: HubEventMap[K],
): void {
  try {
    // posthog-js exposes a no-op if not initialized, but defensive check
    // guards against server-side rendering or test harnesses that import
    // this file without a window.
    if (typeof window === "undefined") return;

    // One canonical occurrence, mirrored to product analytics with the same
    // ID. Training consumes the feed log, not both copies as separate labels.
    let occurrence: Readonly<FeedBeaconEvent> | undefined;
    if (event === "hub_impression" || event === "hub_click") {
      const p = props as HubEventMap["hub_click"];
      occurrence = queueFeedEvent({
        eventType: event === "hub_impression" ? "impression" : "click",
        worldId: p.world_id,
        position: p.position >= 0 ? p.position : null,
        feedRequestId: p.feed_request_id,
        surface: p.surface,
        attributionToken: p.attribution_token,
      });
    } else if (event === "hub_play_start" || event === "hub_library_add" || event === "hub_preview_close") {
      const p = props as HubEventMap["hub_play_start"] & Partial<HubEventMap["hub_preview_close"]>;
      occurrence = queueFeedEvent({
        eventType: event === "hub_play_start" ? "play" : event === "hub_library_add" ? "save_intent" : "preview_dwell",
        worldId: p.world_id,
        position: p.position ?? null,
        feedRequestId: p.feed_request_id ?? null,
        surface: p.surface ?? null,
        attributionToken: p.attribution_token,
        ...(event === "hub_preview_close" ? { durationMs: Math.max(0, Math.min(30 * 60_000, Math.round(p.dwell_ms ?? 0))) } : {}),
      });
    }

    const { attribution_token: _token, ...productProps } = props as HubEventMap[K] & { attribution_token?: string };
    if (isAnalyticsEnabled()) posthog.capture(event, {
      ...productProps,
      ...(occurrence ? { event_id: occurrence.eventId, $insert_id: occurrence.eventId, occurred_at: occurrence.occurredAt, event_source: "feed_beacon" } : {}),
      environment: ENVIRONMENT,
      app_release: APP_RELEASE,
    });
  } catch {
    // Never let analytics break the app.
  }
}

// ── Arrived from an AI assistant ────────────────────────────────────
// ChatGPT, Claude, Perplexity, Gemini or Copilot sent this session here
// (lib/ai-referrer.ts reads the landing referrer and utm_source once per
// tab). `ai_referrer` rides on every event of the session as a super
// property; `ai_referrer_first` is set once on the person when they are
// identified, so an anonymous visitor never gets a profile created just to
// hold it (person_profiles: identified_only).

/** Called from PostHog's `loaded` hook (main.tsx). */
export function registerAiReferrer(ph: { register: (props: Record<string, string>) => void }): void {
  try {
    const source = rememberAiReferrer();
    if (source) ph.register({ ai_referrer: source });
  } catch {
    // Never let analytics break the app.
  }
}

function aiReferrerFirst(): { ai_referrer_first: AiReferrer } | undefined {
  const source = rememberAiReferrer();
  return source ? { ai_referrer_first: source } : undefined;
}

/**
 * Associate the current browser session with an authenticated user id.
 * Call after login / session restore. Reset on logout.
 */
export function identifyAnalyticsUser(
  userId: string,
  traits?: Record<string, string | number | boolean | null | undefined>,
  match?: { email?: string | null },
): void {
  try {
    if (typeof window === "undefined") return;
    if (isAnalyticsEnabled()) posthog.identify(userId, traits, aiReferrerFirst());
    linkObservedGameGuest(userId);
    // Ad pixels get hashed identifiers only; the email never reaches PostHog.
    void identifyTikTokUser(userId, match?.email ?? null);
  } catch {
    // ignore
  }
}

// TikTok advanced matching: hashed email + external_id raise the share of
// conversions TikTok can attribute (its "Email and phone are missing"
// diagnostic). Hashed here with SubtleCrypto so plaintext never leaves the
// page; the pixel would hash it anyway, but this keeps it explicit.
let lastTikTokIdentity = "";

async function sha256Hex(value: string): Promise<string> {
  const data = new TextEncoder().encode(value.trim().toLowerCase());
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function identifyTikTokUser(userId: string, email: string | null): Promise<void> {
  try {
    if (typeof window === "undefined" || !userId) return;
    const w = window as unknown as { ttq?: TikTokPixel };
    if (!w.ttq || typeof w.ttq.identify !== "function") return;
    if (typeof crypto === "undefined" || !crypto.subtle) return;
    const key = `${userId}|${email ?? ""}`;
    if (key === lastTikTokIdentity) return;
    lastTikTokIdentity = key;
    const identity: Record<string, string> = { external_id: await sha256Hex(userId) };
    if (email && email.includes("@")) identity.email = await sha256Hex(email);
    w.ttq.identify(identity);
  } catch {
    // Never let analytics break the app.
  }
}

export function resetAnalyticsUser(): void {
  try {
    if (typeof window === "undefined") return;
    if (isAnalyticsEnabled()) posthog.reset();
  } catch {
    // ignore
  }
}

// ── Signup conversion (ad attribution) ──────────────────────────────
// One chokepoint for every "a new account was just created" signal:
//  - PostHog `signup_completed` (carries utm_* event properties from the
//    session, so acquisition dashboards can break down by campaign/ad)
//  - Reddit Ads pixel `SignUp` (pixel is injected in index.html, prod only)
//  - Meta pixel `CompleteRegistration` (no-op until the Meta pixel ships)
// Device-local guard so login loops / refreshes can't refire; dashboards
// should still count unique persons, not raw events (a same-account signup
// seen from a second device inside the freshness window fires again).
const SIGNUP_FIRED_KEY = "y_signup_conversion_at";

export function trackSignupConversion(userId?: string | null): void {
  try {
    if (typeof window === "undefined") return;
    try {
      const prev = localStorage.getItem(SIGNUP_FIRED_KEY);
      if (prev && Date.now() - Number(prev) < 24 * 60 * 60 * 1000) return;
      localStorage.setItem(SIGNUP_FIRED_KEY, String(Date.now()));
    } catch {
      // storage unavailable (private mode) — still fire, just unguarded
    }
    if (isAnalyticsEnabled()) posthog.capture("signup_completed", { ...arrivalProperties(), ...(userId ? { user_id: userId } : {}) });
    const w = window as unknown as {
      rdt?: (...args: unknown[]) => void;
      fbq?: (...args: unknown[]) => void;
      ttq?: TikTokPixel;
    };
    // conversionId must match the server-side CAPI SignUp's conversion_id
    // (the user id) — Reddit dedupes the pixel/CAPI pair on it.
    if (typeof w.rdt === "function") {
      w.rdt("track", "SignUp", userId ? { conversionId: userId } : undefined);
    }
    if (typeof w.fbq === "function") w.fbq("track", "CompleteRegistration");
    // TikTok: the campaign conversion. event_id = user id so a future
    // Events API (server-side) copy dedupes against this one.
    if (w.ttq && typeof w.ttq.track === "function") {
      w.ttq.track("CompleteRegistration", {}, userId ? { event_id: userId } : undefined);
    }
  } catch {
    // Never let analytics break the app.
  }
}

/**
 * OAuth signups have no client-side success callback (the browser round-trips
 * through the provider), so we detect them by account age when the profile
 * first loads: created within the last 30 minutes = this session's signup.
 * Email signups fire directly from the register page and are deduped by the
 * device guard above.
 */
export function maybeTrackSignupFromCreatedAt(
  createdAt: string | null | undefined,
  userId?: string | null,
): void {
  if (!createdAt) return;
  const created = new Date(createdAt).getTime();
  if (!Number.isFinite(created)) return;
  if (Date.now() - created > 30 * 60 * 1000) return;
  trackSignupConversion(userId);
}

// ── Reddit pixel engagement events (retargeting fuel) ───────────────
// ActiveUser: fired at most once per device per 24h when an authenticated
// profile loads. Feeds the "existing users" exclusion audience so paid
// campaigns don't pay to reach people who already use Yumina — the pixel
// only exists since 2026-07-28, so a SignUp-based exclusion misses every
// account older than that.
const ACTIVE_USER_FIRED_KEY = "y_active_user_pixel_at";

export function trackActiveUserPixel(): void {
  try {
    if (typeof window === "undefined") return;
    try {
      const prev = localStorage.getItem(ACTIVE_USER_FIRED_KEY);
      if (prev && Date.now() - Number(prev) < 24 * 60 * 60 * 1000) return;
      localStorage.setItem(ACTIVE_USER_FIRED_KEY, String(Date.now()));
    } catch {
      // storage unavailable (private mode) — still fire, just unguarded
    }
    const w = window as unknown as { rdt?: (...args: unknown[]) => void };
    if (typeof w.rdt === "function") {
      w.rdt("track", "Custom", { customEventName: "ActiveUser" });
    }
  } catch {
    // Never let analytics break the app.
  }
}

// Lead: a logged-out visitor clicked "Start Playing" — the highest-intent
// pre-signup moment we can observe. Doubles as (a) a retargeting include
// audience ("hit the login wall, never signed up") and (b) a fallback
// conversion goal if SignUp volume is too thin for Reddit's learning phase.
const GUEST_PLAY_INTENT_FIRED_KEY = "y_lead_pixel_at";

export function trackGuestPlayIntentPixel(): void {
  try {
    if (typeof window === "undefined") return;
    try {
      const prev = localStorage.getItem(GUEST_PLAY_INTENT_FIRED_KEY);
      if (prev && Date.now() - Number(prev) < 24 * 60 * 60 * 1000) return;
      localStorage.setItem(GUEST_PLAY_INTENT_FIRED_KEY, String(Date.now()));
    } catch {
      // storage unavailable (private mode) — still fire, just unguarded
    }
    const w = window as unknown as { rdt?: (...args: unknown[]) => void; ttq?: TikTokPixel };
    if (typeof w.rdt === "function") w.rdt("track", "Lead");
    if (w.ttq && typeof w.ttq.track === "function") w.ttq.track("ClickButton");
  } catch {
    // Never let analytics break the app.
  }
}

// ── TikTok pixel (injected in index.html, prod hostnames only) ──────────
// Standard events only, so the ad account can optimize on them:
//   CompleteRegistration (signup, above), ClickButton (guest play intent,
//   above), CompletePayment (checkout success), and page() per SPA route.
type TikTokPixel = {
  track?: (event: string, properties?: Record<string, unknown>, options?: { event_id?: string }) => void;
  page?: () => void;
  identify?: (identity: Record<string, string>) => void;
};

// ViewContent: a world's detail opened (direct link or a card tap). TikTok's
// "missing funnel events" diagnostic wants this ahead of registration.
export function trackViewContent(content: { id: string; name?: string | null }): void {
  try {
    if (typeof window === "undefined" || !content.id) return;
    const w = window as unknown as { ttq?: TikTokPixel };
    if (w.ttq && typeof w.ttq.track === "function") {
      w.ttq.track("ViewContent", {
        content_id: content.id,
        content_type: "product",
        ...(content.name ? { content_name: content.name.slice(0, 100) } : {}),
      });
    }
  } catch {
    // Never let analytics break the app.
  }
}

// InitiateCheckout: the buyer is being sent to Stripe (or the WeChat flow).
export function trackInitiateCheckout(priceId?: string | null): void {
  try {
    if (typeof window === "undefined") return;
    const w = window as unknown as { ttq?: TikTokPixel };
    if (w.ttq && typeof w.ttq.track === "function") {
      w.ttq.track("InitiateCheckout", { content_type: "product", ...(priceId ? { content_id: priceId } : {}) });
    }
  } catch {
    // Never let analytics break the app.
  }
}

// index.html already fired page() for the first document, so start from the
// landing path and only report real route changes.
let lastTikTokPagePath = typeof window !== "undefined" ? window.location.pathname : "";

export function trackTikTokPageView(pathname?: string): void {
  try {
    if (typeof window === "undefined") return;
    const path = pathname ?? window.location.pathname;
    if (path === lastTikTokPagePath) return;
    lastTikTokPagePath = path;
    const w = window as unknown as { ttq?: TikTokPixel };
    if (w.ttq && typeof w.ttq.page === "function") w.ttq.page();
  } catch {
    // Never let analytics break the app.
  }
}

// CompletePayment: fired once per Stripe checkout session when the plans
// page comes back with ?success=true&session_id=cs_…. The session id is the
// dedupe key (device-local) and the event_id, so a server-side copy can
// dedupe against it later. Value is optional: the plans page does not know
// the charged amount, and TikTok accepts the event without it.
const PURCHASE_FIRED_PREFIX = "y_purchase_pixel_";

export function trackPurchaseConversion(sessionId: string, value?: number | null, currency?: string | null): void {
  try {
    if (typeof window === "undefined" || !sessionId) return;
    try {
      const key = PURCHASE_FIRED_PREFIX + sessionId;
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, String(Date.now()));
    } catch {
      // storage unavailable (private mode) — still fire, just unguarded
    }
    const w = window as unknown as { ttq?: TikTokPixel };
    if (w.ttq && typeof w.ttq.track === "function") {
      const props: Record<string, unknown> = { content_type: "product", currency: (currency ?? "USD").toUpperCase() };
      if (typeof value === "number" && Number.isFinite(value) && value > 0) props.value = value;
      w.ttq.track("CompletePayment", props, { event_id: sessionId });
    }
  } catch {
    // Never let analytics break the app.
  }
}

/**
 * Generate a feed-request id on the client when the backend didn't
 * provide one. Lets us stitch together an impression event with the
 * click event that followed — even if the click is on a cached card
 * loaded in a different session.
 */
export function newFeedRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `fr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}
