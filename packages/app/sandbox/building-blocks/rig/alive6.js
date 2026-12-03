// The rig runtime, as built in the rig lab (yumina-workspaces/rig-lab/transfer/v6/web, made a module by its
// card/build_kit.py). Change it there and copy it over, so the lab's tests keep covering what cards run.
// alive6.js: what makes a rig6 character alive, on any canvas (the demo page and a card share this file).
//
//   const alive = new Alive(rig, canvas, { onTouch: (part, x, y) => … });
//   each frame: alive.frame(now, dt)  (poses and draws the rig)
//   alive.cue("happy") · alive.talk(seconds) · alive.setMood("happy" | "calm" | "low") · alive.dispose()
//   alive.hold("mouth", level) — the mouth follows a level you feed it (0..1), e.g. from speech you play
//   alive.listen(audioElement | MediaStream) — lip sync to that sound (its loudness, and its vowels read from the
//   spectrum by vowel6.js); returns a function that stops it
//   alive.voice(level, vowel) — lip sync to a voice measured elsewhere (the platform's readout plays in the host page):
//   its level 0..1 and, when known, the vowel (0 a, 1 i, 2 o); feed it every frame or so, it lets go after 0.3 s
//   alive.setActivity("listen" | "think" | null) — what she is doing between lines: listening (the player typing,
//   or waiting for them) or thinking (waiting for her own reply); the performance picks clips to match
//   alive.record(seconds) — a transparent WebM of the canvas (Chromium keeps the alpha); resolves { blob, type }
//   alive.drive({ ParamAngleX, …, mouthOpen, mouthShape } | null) — a face tracker (track6.js) takes over the head,
//   eyes, brows and mouth; the idle sway, pointer gaze and automatic blinks step aside while it does. It eases in, and
//   when it lets go (null, or no frame for half a second: the face lost) the idle eases back in over a second or so
//   new Alive(rig, canvas, { clock: () => seconds }) — run on a clock the caller steps (a video rendered frame by frame)
//   alive.perform(MOTION6 | null) — idle, talking and moods played from real people's performances (motion6.js:
//   head, eyelids, gaze, brows, mouth corners, read from free stock videos) instead of the formula sway and blinks;
//   a compressed library (enc "delta-deflate") is unpacked in the background and takes over once ready
//
// Idle sway at Cubism's breath periods, breathing, blinks (0.1 s down, 0.05 shut, 0.15 up, sometimes twice), eye
// saccades, the gaze following the pointer (eyes fast, head slow), cues as additive curves, talking in syllables,
// touch: patting the head, poking the cheek, touching the body (and its soft regions spring).
import { VowelMeter } from "./vowel6.js";
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = (t) => (t < 0 ? 0 : t > 1 ? 1 : t * t * (3 - 2 * t));
const env = (t, d, a = 0.25, r = 0.4) => Math.min(ease(t / a), ease((d - t) / r));

// arm joints: [parameter, frequency going out (Hz), coming back, damping ratio]; a gesture leads with the hand (the
// forearm is quicker going out, the upper arm follows and settles with a little sway); coming back the elbow drops
// first and the forearm unfolds last
const ARM_SPRINGS = [["ParamArmRA", 1.7, 3.0, 0.6], ["ParamArmLA", 1.7, 3.0, 0.6], ["ParamArmRB", 4.5, 1.9, 0.55], ["ParamArmLB", 4.5, 1.9, 0.55]];
const MOODS = {
  happy: { speed: 1.25, amp: 1.3, smile: 0.55, brow: 0.25, wind: 0.8, cat: "happy" },
  annoyed: { speed: 1, amp: 0.9, smile: -0.45, brow: -0.35, wind: 0.5, cat: "annoyed" },
  calm: { speed: 1, amp: 1, smile: 0.15, brow: 0, wind: 0.6, cat: "calm" },
  low: { speed: 0.75, amp: 0.6, smile: -0.4, brow: -0.5, pitch: -6, wind: 0.4, cat: "sad" },
  // drowsy: slow and small, lids half down, slow long blinks, now and then nodding off and catching herself
  sleepy: { speed: 0.55, amp: 0.45, smile: 0.05, brow: -0.15, pitch: -8, eye: 0.5, breath: 5.4, blinkSlow: 2.6, doze: true, wind: 0.35, cat: "sleepy" },
};
// a performance library (motion6.js): clips of real faces as parameter curves; a random 6-10 s stretch of a clip of the
// current kind (talking, listening, thinking, else the mood's), crossfaded; the body follows the head late. A kind the
// library lacks falls back to the nearest one it has (an older library has only calm, talk, happy and annoyed).
const KIND_FALLBACK = { listen: ["listen", "calm"], think: ["think", "calm"], shy: ["shy", "happy", "calm"], sad: ["sad", "calm"],
  sleepy: ["sleepy", "sad", "calm"], surprised: ["surprised", "happy", "calm"], happy: ["happy", "calm"], annoyed: ["annoyed", "calm"], talk: ["talk", "calm"] };
// the library's frames as int8 (frame-major, ch per frame). Plain: base64 of that. "delta-deflate": channel-major, each
// channel's frames as differences from the frame before (from zero at each clip's start), raw-deflated, then base64
const decoded = new WeakMap();
function decodeMotion(lib) {
  if (decoded.has(lib)) return decoded.get(lib);
  const bin = atob(lib.data), u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  let out;
  if (lib.enc !== "delta-deflate") out = new Int8Array(u.buffer);
  else if (typeof DecompressionStream === "undefined") out = Promise.resolve(null);
  else out = new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer().then((buf) => {
    const d = new Int8Array(buf), nc = lib.ch.length, T = d.length / nc, q = new Int8Array(d.length);
    const starts = new Uint8Array(T);
    for (const L of Object.values(lib.cats)) for (const [off] of L) starts[off] = 1;
    for (let j = 0; j < nc; j++) { let v = 0; for (let f = 0; f < T; f++) { if (starts[f]) v = 0; v = (v + d[j * T + f]) << 24 >> 24; q[f * nc + j] = v; } }
    return q;
  }).catch(() => null);
  decoded.set(lib, out);
  return out;
}
class Performer {
  constructor(lib, q) {
    this.q = q; this.nc = lib.ch.length; this.sc = lib.sc; this.fps = lib.fps; this.cats = lib.cats;
    this.ix = Object.fromEntries(lib.ch.map((k, i) => [k, i]));
    this.cur = null; this.prev = null; this.bx = 0; this.bz = 0;
  }
  kind(cat) { for (const k of KIND_FALLBACK[cat] || [cat, "calm"]) if (this.cats[k] && this.cats[k].length) return k; return Object.keys(this.cats)[0]; }
  pick(cat, now, len) {
    const L = this.cats[this.kind(cat)];
    // not the clip that just played, when there is another
    let i = Math.floor(Math.random() * L.length);
    if (L.length > 1 && this.cur && L[i][0] === this.cur.off) i = (i + 1) % L.length;
    const [off, n] = L[i], k = Math.min(n, Math.round(this.fps * (len || 6 + Math.random() * 4)));
    return { cat, off, a: off + Math.floor(Math.random() * Math.max(1, n - k)), k, t0: now };
  }
  sample(c, now) {
    const f = Math.min(c.k - 1, Math.max(0, (now - c.t0) * this.fps)), i0 = Math.floor(f), w = f - i0, i1 = Math.min(c.k - 1, i0 + 1);
    const o = {}, b0 = (c.a + i0) * this.nc, b1 = (c.a + i1) * this.nc;
    for (const k in this.ix) { const j = this.ix[k]; o[k] = (this.q[b0 + j] * (1 - w) + this.q[b1 + j] * w) * this.sc[j]; }
    return o;
  }
  frame(cat, now, dt) {
    const c = this.cur;
    // a new kind starts soon after it is asked for, but not in the first 0.6 s of a stretch (a word or two of talk
    // would flick the head from clip to clip); talking starting or stopping crossfades quicker than a mood change
    if (!c || now - c.t0 > c.k / this.fps || (c.cat !== cat && now - c.t0 > 0.6)) { this.prev = c; this.cur = this.pick(cat, now); }
    const fade = this.prev ? (this.prev.cat === cat ? 1 : cat === "talk" || this.prev.cat === "talk" ? 0.45 : 0.8) : 1;
    const a = this.sample(this.cur, now), w = this.prev ? Math.min(1, (now - this.cur.t0) / fade) : 1;
    if (this.prev && w < 1) {
      const b = this.sample(this.prev, now), s = w * w * (3 - 2 * w);
      for (const k in a) if (k !== "EL" && k !== "ER") a[k] = b[k] * (1 - s) + a[k] * s;
      a.EL = Math.min(a.EL, b.EL); a.ER = Math.min(a.ER, b.ER);   // blinks never blend away
    }
    const r = Math.min(1, dt / 0.45);
    this.bx += (a.AX * 0.3 - this.bx) * r; this.bz += (a.AZ * 0.3 - this.bz) * r;
    a.BX = this.bx; a.BZ = this.bz;
    return a;
  }
}
// the clip kind a move asks of the performance while it plays (a shy look plays a shy person's head and eyes)
const CUE_KIND = { shy: "shy", heart: "shy", clasp: "shy", surprised: "surprised", recoil: "surprised", sad: "sad", sigh: "sad",
  lookdown: "sad", doubt: "think", tilt: "think", happy: "happy", laugh: "happy", wink: "happy", angry: "annoyed", sleepy: "sleepy" };
// how far each vowel opens the mouth at a given loudness (a, i, o)
const VOWEL_OPEN = [1, 0.62, 0.8];
// below this opening the drawn mouth shapes are (nearly) gone, so one can swap for another unseen
const SHAPE_SWAP = 0.1;
const SWAY = [["ParamAngleX", 15, 6.5345], ["ParamAngleY", 8, 3.5345], ["ParamAngleZ", 10, 5.5345], ["ParamBodyAngleX", 4, 15.5345]];

// every cue: duration and the parameter offsets over time (s = the side a poke came from)
const CUES = {
  nod: { d: 1.3, f: (t) => ({ ParamAngleY: -12 * Math.sin(Math.PI * clamp(t / 0.45, 0, 1)) - 7 * Math.sin(Math.PI * clamp((t - 0.5) / 0.4, 0, 1)), ParamEyeLSmile: 0.3 * env(t, 1.3), ParamEyeRSmile: 0.3 * env(t, 1.3) }) },
  tilt: { d: 2.4, f: (t) => { const e = env(t, 2.4, 0.35, 0.5); return { ParamAngleZ: 18 * e, ParamAngleX: 6 * e, ParamBrowLY: 0.3 * e, ParamBrowRY: 0.3 * e, ParamMouthForm: 0.3 * e }; } },
  shake: { d: 1.4, f: (t) => ({ ParamAngleX: 16 * Math.sin(2 * Math.PI * t / 0.5) * env(t, 1.4, 0.2, 0.3), ParamBrowLAngle: -0.4 * env(t, 1.4), ParamBrowRAngle: -0.4 * env(t, 1.4) }) },
  shy: { d: 3, f: (t) => { const e = env(t, 3, 0.35, 0.6); return { ParamArmRB: 55 * e, ParamArmLB: 55 * e, ParamAngleY: -14 * e, ParamAngleX: 12 * e, ParamEyeBallX: -0.7 * e, ParamEyeBallY: -0.6 * e, ParamEyeLOpen: 1 - 0.3 * e, ParamEyeROpen: 1 - 0.3 * e, ParamBrowLY: 0.3 * e, ParamBrowRY: 0.3 * e, ParamMouthForm: 0.45 * e, blush: e }; } },
  // happy, the light way: a squint, a bob and a tilt, brows up, a blush, the mouth left as drawn. Nothing AI-drawn
  // shows, so it holds on every picture; "laugh" below is the big one (drawn smiling eyes and an open smile, arms)
  happy: { d: 2.4, f: (t) => { const e = env(t, 2.4, 0.2, 0.5); const sw = Math.sin(2 * Math.PI * t / 1.1); return { ParamEyeLOpen: 1 - 0.2 * e, ParamEyeROpen: 1 - 0.2 * e, ParamEyeLSmile: 0.4 * e, ParamEyeRSmile: 0.4 * e, ParamAngleZ: 6 * sw * e, ParamAngleY: 5 * e + 2 * Math.abs(sw) * e, ParamBodyAngleY: 1.5 * Math.abs(sw) * e, ParamMouthForm: e, ParamBrowLY: 0.45 * e, ParamBrowRY: 0.45 * e, blush: 0.55 * e }; } },
  laugh: { d: 2.4, f: (t) => { const e = env(t, 2.4, 0.2, 0.5); const bob = Math.abs(Math.sin(2 * Math.PI * t / 1.1)); return { ParamArmRA: 6 * e * bob, ParamArmLA: 6 * e * bob, ParamArmRB: 18 * e, ParamArmLB: 18 * e, ParamEyeLSmile: e, ParamEyeRSmile: e, ParamEyeLOpen: 1 - 0.85 * e, ParamEyeROpen: 1 - 0.85 * e, ParamAngleZ: 6 * Math.sin(2 * Math.PI * t / 1.1) * e, ParamAngleY: 6 * e, ParamMouthForm: e, ParamBrowLY: 0.4 * e, ParamBrowRY: 0.4 * e, blush: 0.5 * e, mouthOpen: 0.75 * e, mouthShape: 3 }; } },
  surprised: { d: 1.8, f: (t) => { const e = env(t, 1.8, 0.08, 0.5); return { ParamArmRA: 10 * e, ParamArmLA: 10 * e, ParamArmRB: 25 * e, ParamArmLB: 25 * e, ParamEyeLOpen: 1 + 0.3 * e, ParamEyeROpen: 1 + 0.3 * e, ParamBrowLY: e, ParamBrowRY: e, ParamAngleY: 8 * e, ParamBodyAngleY: -5 * e, mouthOpen: 0.55 * e, mouthShape: 2, surprised: e }; } },
  angry: { d: 2.2, f: (t) => { const e = env(t, 2.2, 0.15, 0.5); return { ParamBrowLAngle: -e, ParamBrowRAngle: -e, ParamBrowLY: -0.9 * e, ParamBrowRY: -0.9 * e, ParamEyeLOpen: 1 - 0.32 * e, ParamEyeROpen: 1 - 0.32 * e, ParamMouthForm: -1 * e, ParamAngleY: -7 * e, ParamAngleZ: -8 * e, ParamBodyAngleX: -3 * e, blush: 0.25 * e, ParamAngleX: 7 * Math.sin(2 * Math.PI * t / 0.35) * clamp(1 - t / 0.9, 0, 1), angry: e }; } },
  // sad: the drawn sad eyes (teary), the head down and aside, the mouth turned down, a slow breath
  sad: { d: 3.6, f: (t) => { const e = env(t, 3.6, 0.45, 0.7); return { sad: e, ParamAngleY: -10 * e, ParamAngleZ: 5 * e, ParamAngleX: -4 * e, ParamMouthForm: -0.7 * e, ParamBrowLAngle: 0.6 * e, ParamBrowRAngle: 0.6 * e, ParamEyeBallY: -0.4 * e, ParamBodyAngleY: -2 * e, ParamBreath: 0.8 * Math.sin(Math.PI * clamp(t / 2, 0, 1)) }; } },
  sigh: { d: 3, f: (t) => { const e = env(t, 3, 0.5, 0.6); return { ParamAngleY: -14 * e, ParamAngleZ: 4 * e, ParamEyeLOpen: 1 - 0.55 * e, ParamEyeROpen: 1 - 0.55 * e, ParamBrowLAngle: 0.7 * e, ParamBrowRAngle: 0.7 * e, ParamBrowLY: -0.2 * e, ParamBrowRY: -0.2 * e, ParamMouthForm: -0.5 * e, ParamBreath: 1.5 * Math.sin(Math.PI * clamp(t / 1.6, 0, 1)), ParamEyeBallY: -0.5 * e, ParamBodyAngleY: -3 * e }; } },
  poke: { d: 1.4, f: (t, s) => { const e = env(t, 1.4, 0.08, 0.5); return { ParamAngleX: s * 16 * e, ParamAngleZ: -s * 8 * e, ParamEyeBallX: -s * 0.7 * e, ParamEyeLOpen: 1 - 0.6 * e, ParamEyeROpen: 1 - 0.6 * e, ParamBrowLAngle: -0.5 * e, ParamBrowRAngle: -0.5 * e, ParamMouthForm: -0.5 * e, blush: 0.5 * e }; } },
  // nodding off: the lids sink, the head drops, then she catches herself (eyes wide, head up) and settles
  sleepy: { d: 3.4, f: (t) => {
    const sink = ease(t / 1.8), jerk = t > 1.9 ? Math.exp(-(t - 1.9) * 4) : 0, back = env(t, 3.4, 0.2, 0.8);
    return { ParamEyeLOpen: Math.max(0.02, 1 - sink) + 0.35 * jerk, ParamEyeROpen: Math.max(0.02, 1 - sink) + 0.35 * jerk,
             ParamAngleY: (t < 1.9 ? -16 * sink : -16 * Math.exp(-(t - 1.9) * 5)) * back, ParamAngleZ: 5 * sink * (t < 1.9 ? 1 : Math.exp(-(t - 1.9) * 3)),
             ParamBrowLY: 0.6 * jerk, ParamBrowRY: 0.6 * jerk }; } },
  // moves for a character whose hands are busy (holding a book, a cup, a weapon): all head, eyes and body
  // peek: she looks down at what she holds, then up at you with a smile
  peek: { d: 3.6, f: (t) => { const dn = env(t, 2.0, 0.4, 0.5), up = env(t - 1.9, 1.7, 0.35, 0.6); return { ParamAngleY: -15 * dn + 5 * up, ParamEyeBallY: -0.85 * dn + 0.15 * up, ParamAngleZ: 4 * dn - 5 * up, ParamEyeLOpen: 1 - 0.3 * dn, ParamEyeROpen: 1 - 0.3 * dn, ParamEyeLSmile: 0.6 * up, ParamEyeRSmile: 0.6 * up, ParamMouthForm: 0.7 * up, ParamBodyAngleY: -2 * dn }; } },
  // glance: her eyes go to one side first, the head after them, and back
  glance: { d: 2.8, f: (t, s = 1) => { const ey = env(t, 2.2, 0.15, 0.4), hd = env(t - 0.25, 2.3, 0.45, 0.6); return { ParamEyeBallX: 0.85 * s * ey, ParamAngleX: 13 * s * hd, ParamAngleZ: -3 * s * hd, ParamBodyAngleX: 3 * s * hd, ParamBrowLY: 0.25 * ey, ParamBrowRY: 0.25 * ey }; } },
  // sway: she rocks her weight from side to side, pleased
  sway: { d: 3.4, f: (t) => { const e = env(t, 3.4, 0.5, 0.7), w = Math.sin(2 * Math.PI * t / 1.7); return { ParamBodyAngleX: 7 * w * e, ParamBodyAngleZ: 3 * w * e, ParamAngleZ: -6 * w * e, ParamAngleX: 4 * w * e, ParamEyeLSmile: 0.35 * e, ParamEyeRSmile: 0.35 * e, ParamMouthForm: 0.6 * e }; } },
  lookdown: { d: 2.6, f: (t) => { const e = env(t, 2.6, 0.4, 0.6); return { ParamAngleY: -18 * e, ParamEyeBallY: -0.8 * e, ParamEyeLOpen: 1 - 0.35 * e, ParamEyeROpen: 1 - 0.35 * e, ParamBodyAngleY: -2 * e }; } },
  // heart eyes light up, a blush, eyes a touch wider
  heart: { d: 3.2, f: (t) => { const e = env(t, 3.2, 0.35, 0.8); return { heart: e, blush: 0.7 * e, ParamEyeLOpen: 1 + 0.08 * e, ParamEyeROpen: 1 + 0.08 * e, ParamBrowLY: 0.3 * e, ParamBrowRY: 0.3 * e }; } },
  // a wink: one eye shut in a smile, the head tipped toward it, a little blush
  wink: { d: 1.6, f: (t) => { const e = env(t, 1.6, 0.12, 0.35); return { ParamEyeLSmile: e, ParamEyeLOpen: 1 - 0.97 * e, ParamEyeRSmile: 0.25 * e, ParamMouthForm: 0.8 * e, ParamAngleZ: 7 * e, ParamAngleX: -3 * e, blush: 0.3 * e }; } },
  // a doubtful look: lids half down, eyes to the side, brows flat, the mouth a little sour
  doubt: { d: 2.6, f: (t) => { const e = env(t, 2.6, 0.25, 0.5); return { ParamEyeLOpen: 1 - 0.42 * e, ParamEyeROpen: 1 - 0.42 * e, ParamEyeBallX: 0.55 * e, ParamEyeBallY: -0.1 * e, ParamBrowLY: -0.25 * e, ParamBrowRY: -0.25 * e, ParamBrowLAngle: -0.2 * e, ParamBrowRAngle: -0.2 * e, ParamMouthForm: -0.45 * e, ParamAngleZ: -4 * e, ParamAngleX: -5 * e }; } },
  // a wave with the right hand (the character's right): the upper arm out, the forearm up, the hand rocking
  wave: { d: 2.6, f: (t) => { const e = env(t, 2.6, 0.45, 0.6); const rock = Math.sin(2 * Math.PI * t / 0.42) * clamp((t - 0.35) / 0.3, 0, 1);
    return { ParamArmRA: 42 * e, ParamArmRB: -(128 + 16 * rock) * e, ParamHandROpen: e, ParamHandRAngle: 14 * rock * e, ParamAngleZ: -5 * e, ParamAngleX: -4 * e, ParamEyeLSmile: 0.6 * e, ParamEyeRSmile: 0.6 * e, ParamMouthForm: 0.7 * e, mouthOpen: 0.4 * e, mouthShape: 3 }; } },
  // hi: the hand she already holds up in the picture rocks at the elbow, a small wave where it is (the build marks such
  // an arm raised: its other arm moves start from an arm hanging down and are off for it). Written for both sides; only
  // a raised arm takes it (see where a cue's values are weighed)
  hi: { d: 2.8, f: (t) => { const e = env(t, 2.8, 0.35, 0.5), rock = Math.sin(2 * Math.PI * t / 0.7) * clamp((t - 0.25) / 0.3, 0, 1);
    return { ParamArmRB: 7 * rock * e, ParamArmLB: 7 * rock * e, ParamHandRAngle: 9 * rock * e, ParamHandLAngle: 9 * rock * e, ParamAngleZ: -3 * e, ParamEyeLSmile: 0.5 * e, ParamEyeRSmile: 0.5 * e, ParamMouthForm: 0.6 * e }; } },
  // a shrug: both forearms out a little, shoulders' arms lifted, head tilted
  shrug: { d: 1.8, f: (t) => { const e = env(t, 1.8, 0.3, 0.5); return { ParamArmRA: 10 * e, ParamArmRB: 34 * e, ParamArmLA: 10 * e, ParamArmLB: 34 * e, ParamAngleZ: 7 * e, ParamBrowLY: 0.5 * e, ParamBrowRY: 0.5 * e, ParamMouthForm: -0.2 * e }; } },
  // hands together in front, a little shy or waiting
  clasp: { d: 3.2, f: (t) => { const e = env(t, 3.2, 0.5, 0.6); return { ParamArmRA: 2 * e, ParamArmLA: 2 * e, ParamArmRB: 70 * e, ParamArmLB: 70 * e, ParamAngleY: -4 * e, ParamMouthForm: 0.3 * e }; } },
  // a hand on the chest
  chest: { d: 2.8, f: (t) => { const e = env(t, 2.8, 0.45, 0.6); return { ParamArmRA: -6 * e, ParamArmRB: 108 * e, ParamAngleY: -3 * e, ParamEyeLOpen: 1 - 0.25 * e, ParamEyeROpen: 1 - 0.25 * e, ParamMouthForm: 0.4 * e }; } },
  // arms open, welcoming
  welcome: { d: 2.6, f: (t) => { const e = env(t, 2.6, 0.45, 0.6); return { ParamArmRA: 30 * e, ParamArmLA: 30 * e, ParamArmRB: -12 * e, ParamArmLB: -12 * e, ParamHandROpen: e, ParamHandLOpen: e, ParamHandRAngle: -10 * e, ParamHandLAngle: -10 * e, ParamAngleY: 5 * e, ParamEyeLSmile: 0.7 * e, ParamEyeRSmile: 0.7 * e, ParamMouthForm: 0.9 * e, mouthOpen: 0.5 * e, mouthShape: 3 }; } },
  recoil: { d: 1.6, f: (t) => { const e = env(t, 1.6, 0.08, 0.5); return { ParamBodyAngleY: -8 * e, ParamAngleY: 8 * e, ParamEyeLOpen: 1 + 0.25 * e, ParamEyeROpen: 1 + 0.25 * e, ParamBrowLY: 0.8 * e, ParamBrowRY: 0.8 * e, blush: 0.8 * e }; } },
};

// the moves by the names the generation page shows them under, in every language it speaks ("Look down", "低头"),
// so a card can call one either way; matched without case, spaces or punctuation
const LABELS = { "armsopen": "welcome", "asentir": "nod", "bajarlamirada": "lookdown", "brazosabiertos": "welcome", "contenta": "happy", "doubtful": "doubt", "dudar": "doubt", "enamorada": "heart", "encogersedehombros": "shrug", "enfadada": "angry", "guiñar": "wink", "handonchest": "chest", "handstogether": "clasp", "ladearlacabeza": "tilt", "manoalpecho": "chest", "manosjuntas": "clasp", "negar": "shake", "reír": "laugh", "saludar": "wave", "shakehead": "shake", "smitten": "heart", "sorprendida": "surprised", "suspirar": "sigh", "tilthead": "tilt", "triste": "sad", "tímida": "shy", "うつむく": "lookdown", "うなずく": "nod", "うれしい": "happy", "ため息": "sigh", "ときめき": "heart", "ウインク": "wink", "両手を広げる": "welcome", "低头": "lookdown", "低頭": "lookdown", "双手交握": "clasp", "叹气": "sigh", "嘆氣": "sigh", "大笑": "laugh", "大笑い": "laugh", "害羞": "shy", "开心": "happy", "张开双手": "welcome", "張開雙手": "welcome", "心动": "heart", "心動": "heart", "怀疑": "doubt", "怒り": "angry", "悲しい": "sad", "惊讶": "surprised", "懷疑": "doubt", "手を振る": "wave", "手を組む": "clasp", "手放胸前": "chest", "挥手": "wave", "揮手": "wave", "搖頭": "shake", "摇头": "shake", "歪头": "tilt", "歪頭": "tilt", "点头": "nod", "照れる": "shy", "生气": "angry", "生氣": "angry", "疑う": "doubt", "眨单眼": "wink", "眨單眼": "wink", "耸肩": "shrug", "聳肩": "shrug", "肩をすくめる": "shrug", "胸に手を当てる": "chest", "開心": "happy", "难过": "sad", "雙手交握": "clasp", "難過": "sad", "首をかしげる": "tilt", "首を振る": "shake", "驚き": "surprised", "驚訝": "surprised", "點頭": "nod" };
const norm = (s) => String(s).toLowerCase().replace(/[\s_\-·.,，。!！?？'’]/g, "");
// moves that repeat to fill a longer cue (a held nod or shake would freeze the head mid-turn); the rest hold their
// strongest moment
const REPEAT = ["nod", "shake", "poke", "recoil", "wave", "sleepy"];
// what a face is made of, for the strength of expressions (the head and arms keep their size)
const ARMS_RE = /^Param(Arm|Hand)[RL]/;
const FACE = /^(Param(Eye[LR](Open|Smile)|Brow|Mouth)|mouthOpen$|blush$|heart$|angry$|sad$|surprised$|x(?:[1-9]|1[0-2])$)/;
// the moment a move shows most (its envelope's peak), where a longer cue or a hold rests
const peakOf = (c) => {
  if (c._peak != null) return c._peak;
  let best = 0, at = c.d / 2;
  for (let i = 1; i < 48; i++) {
    const t = (c.d * i) / 48, o = c.f(t, 1);
    let m = 0;
    for (const [k, v] of Object.entries(o)) if (k !== "mouthShape") m += Math.abs(/Open$/.test(k) && k.startsWith("ParamEye") ? 1 - v : /^ParamAngle|^ParamBody|^ParamArm|^ParamHand/.test(k) ? v / 30 : v);
    if (m > best) { best = m; at = t; }
  }
  return (c._peak = at);
};

// what a creator can switch off for a character (the rest are reactions to touch and dozing, not theirs to pick),
// what is off until they switch it on, and what plays instead of one that is off (a card asking for it still gets
// a reaction). "laugh" off also keeps the drawn smiling eyes and open smile out of the wave, the welcome and a pat.
// the creator's own expressions, by slot (as many as RIG_SLOTS: 12)
const OWN = Array.from({ length: 12 }, (_, i) => `x${i + 1}`);
const CHOOSABLE = ["happy", "laugh", "surprised", "heart", "wink", "shy", "nod", "shake", "tilt", "doubt", "sigh", "lookdown", "angry", "sad", "wave", "welcome", "clasp", "chest", "shrug", ...OWN];
const DEFAULT_OFF = ["laugh", "angry", "sad"];
const INSTEAD = { laugh: "happy", angry: "doubt", sad: "sigh", surprised: "recoil", heart: "happy", wink: "happy", shy: "happy", wave: "nod", welcome: "nod", clasp: "nod", chest: "nod", shrug: "tilt" };
// the moves that are the arms; a character whose arms the build gave no skeleton (R.arms empty: most of them, the arms
// left in the clothes) only tilted her head for them, and a creator said the wave and open arms "don't work"
// (2026-11-26 feedback): they play as their milder stand-ins instead
const ARM_MOVES = ["wave", "welcome", "clasp", "chest", "shrug"];

class Alive {
  constructor(rig, canvas, opts = {}) {
    this.rig = rig; this.canvas = canvas; this.opts = opts;
    // the time everything here runs on (seconds): the page's clock, or one the caller steps (a video rendered frame by
    // frame passes its own, so a cue or a talk started between frames lands on the video's time)
    this.clock = typeof opts.clock === "function" ? opts.clock : () => performance.now() / 1000;
    this.driveW = 0;                        // how much a face tracker holds the pose (eased in and out)
    this.mood = MOODS.calm; this.moodId = "calm";
    this.blinkState = { next: 1.5, t: -1 }; this.noBlink = false;
    this.gaze = { x: 0, y: 0, hx: 0, hy: 0, tx: 0, ty: 0, last: -10, sx: 0, sy: 0, snext: 1 };
    this.cues = []; this.pat = { until: 0, dir: 0, t0: 0 }; this.talkState = { until: 0, t0: 0 };
    this.manual = {}; this.freeze = false; this.down = null; this.perf = null;
    // levels a card holds over time (heart eyes, blush, eyelids), eased toward the value it sets
    this.held = {}; this.heldNow = {};
    // moves a card holds (any face by name, at a strength), eased in and out like the levels above
    this.heldMoves = {}; this.heldMovesNow = {};
    this.bounce = -1;                       // when the iris last sprang back after a blink
    this.lip = { open: 0, shape: 0, was: 0, wait: 0 };  // lip sync (held "mouth", a listened sound, a fed voice)
    this.voiceIn = { level: 0, shape: -1, t: -9 };      // a voice measured elsewhere (voice())
    this.activity = null;                               // "listen" | "think" between lines (setActivity)
    this.accent = { slow: 0, prev: 0, last: -9, n: 0 }; // stressed syllables, and the nods and brow lifts they bring
    this.beats = [];
    // the moves that need a drawing, and whether this character has it (a creator can leave them out when making it)
    const ids = (rig.parts || []).map((q) => String(q.id)), has = (re) => ids.some((i) => re.test(i));
    // a character made without the laugh has no smiling closed eye: its plain closed eye is the only one drawn
    this.smileClosed = has(/^v_smileclosed/);
    // how far each move may take her arms, as her build's checks found (qa.reach: {move: 0..1}); none: all the way
    this.reach = (rig.R && rig.R.qa && rig.R.qa.reach) || {};
    this.drawnMoves = { laugh: this.smileClosed, heart: has(/^v_heart/), angry: has(/^v_expr_angry/), sad: has(/^v_expr_sad/), surprised: has(/^v_expr_surprised/) };
    const arms = (rig.R && rig.R.arms) || {};
    if (!arms.r && !arms.l) for (const m of ARM_MOVES) this.drawnMoves[m] = false;
    this.setSettings(rig.R && rig.R.settings);
    const on = (el, ev, fn) => { el.addEventListener(ev, fn); (this._off = this._off || []).push(() => el.removeEventListener(ev, fn)); };
    if (opts.input !== false) {
      on(canvas, "pointermove", (e) => this._move(e));
      on(canvas, "pointerdown", (e) => this._down(e));
      on(window, "pointerup", () => { this.down = null; });
      on(window, "pointercancel", () => { this.down = null; });
    }
  }
  dispose() { this.unlisten(); for (const f of this._off || []) f(); }
  static get CUES() { return Object.keys(CUES); }
  static get CHOOSABLE() { return CHOOSABLE.slice(); }
  static get DEFAULT_OFF() { return DEFAULT_OFF.slice(); }
  static get ARM_MOVES() { return ARM_MOVES.slice(); }
  // is this built-in move switched off for the character (settings.off, or the defaults when the creator never chose)
  isOff(id) {
    if (this.drawnMoves && this.drawnMoves[id] === false) return true;   // the character was made without its drawing
    const off = this.settings && Array.isArray(this.settings.off) ? this.settings.off : DEFAULT_OFF;
    return CHOOSABLE.includes(id) && off.includes(id);
  }
  // the creator's settings for this character (the pack carries them as R.settings): the feel of each kind of
  // motion as a factor (1 = as built, 0 = still, 2 = twice), the default mood, which drawing of each expression shows,
  // and the names of their own expressions (slots x1..x12)
  setSettings(s) {
    s = s && typeof s === "object" ? s : {};
    this.settings = s;
    const t = s.tuning || {}, f = (k) => (Number.isFinite(t[k]) ? clamp(t[k], 0, 2.5) : 1);
    this.tuning = { turn: f("turn"), nod: f("nod"), tilt: f("tilt"), body: f("body"), idle: f("idle"), gaze: f("gaze"),
      blink: Math.max(0.2, f("blink")), breath: f("breath"), wind: f("wind"), gesture: f("gesture"), mouth: f("mouth"), expr: f("expr") };
    if (this.rig.applySettings) this.rig.applySettings(s);
    if (s.mood && MOODS[s.mood] && !this._moodSet) { this.mood = MOODS[s.mood]; this.moodId = s.mood; }
  }
  // an expression by its name: a built-in one, or one of the creator's own by the name they gave it (or its slot)
  _slot(id) {
    if (["angry", "sad", "surprised", ...OWN].includes(id)) return id;
    const k = norm(id), c = ((this.settings && this.settings.custom) || []).find((x) => x && (x.name === id || x.slot === id || norm(x.name) === k));
    return c && OWN.includes(c.slot) ? c.slot : null;
  }
  // any name a card might use for a move: its id, its label on the generation page in any language, any case or
  // spacing ("Look down", "lookDown", "低头"), or one of the creator's own expressions by name or slot
  _name(id) {
    if (typeof id !== "string") return id;
    if (CUES[id] || this._slot(id)) return CUES[id] ? id : this._slot(id);
    const k = norm(id);
    for (const c of Object.keys(CUES)) if (norm(c) === k) return c;
    return LABELS[k] || this._slot(id) || id;
  }
  // cue(name, { seconds, strength }): a move or expression played once. seconds keeps it showing that long (a face
  // rests at its strongest; a nod or a shake repeats), strength 0..1.5 scales it. A number as the second argument is
  // the side a poke came from.
  cue(id, opts) {
    const o = typeof opts === "number" ? { side: opts } : (opts || {});
    const side = o.side ?? 1, k = Number.isFinite(o.strength) ? clamp(o.strength, 0, 1.5) : 1;
    const secs = Number.isFinite(o.seconds) && o.seconds > 0 ? Math.min(o.seconds, 600) : 0;
    id = this._name(id);
    let c = CUES[id];
    if (c) {
      if (this.isOff(id)) { const alt = INSTEAD[id] || "nod"; if (alt === id || !CUES[alt] || this.isOff(alt)) return; id = alt; c = CUES[alt]; }
    } else {
      // one of the creator's own expressions (or a drawn one by slot): shown for a few seconds, fading in and out
      const sl = this._slot(id);
      if (!sl || this.isOff(sl)) return;
      c = this._exprCue(sl); id = sl;
    }
    const t0 = this.clock(), len = secs ? Math.max(secs, c.d) : c.d;
    this.cues.push({ c, id, t0, s: side, k, len });
    if (CUE_KIND[id]) this._kindHint = { cat: CUE_KIND[id], until: t0 + len + 0.8 };
  }
  // the arm angles (ParamArm?A, ParamArm?B) that bring a hand nearest a point of the picture (default: her chest), found
  // by trying them on the arm's two bones as the rig turns them (rig6 _arms); null without that arm
  _reachTo(side, target) {
    const R = this.rig.R, arm = R.arms && R.arms[side]; if (!arm || !arm.shoulder || !arm.elbow) return null;
    const key = side + (target ? target.join() : ""); this._reach = this._reach || {};
    if (key in this._reach) return this._reach[key];
    const S = arm.shoulder, E = arm.elbow, A = R.anchors, up = Math.hypot(E[0] - S[0], E[1] - S[1]) || 1, fore = Math.max(0.3 * up, (arm.len || 2 * up) - up);
    const W = arm.hand || arm.wrist || [E[0] + (E[0] - S[0]) / up * fore, E[1] + (E[1] - S[1]) / up * fore];
    const cx = A.head_pivot[0], T = target || [cx + 0.2 * (S[0] - cx), A.chin + 1.15 * A.unit];
    const sg = side === "r" ? 1 : -1, D = Math.PI / 180;
    // the chest may be out of this arm's reach (the angles are added to how the arm is drawn, and stop at their limits): of the
    // poses that come within a quarter of a face height of the nearest it can make, the one
    // bent least, so the sleeve is not bunched at the elbow for the last few pixels
    const sols = [];
    for (let pa = -30; pa <= 120; pa += 3) for (let pb = -30; pb <= 150; pb += 3) {
      const a = sg * pa * D, b = -sg * pb * D, ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
      const ex = (E[0] - S[0]) * ca - (E[1] - S[1]) * sa + S[0], ey = (E[0] - S[0]) * sa + (E[1] - S[1]) * ca + S[1];
      const wx0 = (W[0] - S[0]) * ca - (W[1] - S[1]) * sa + S[0], wy0 = (W[0] - S[0]) * sa + (W[1] - S[1]) * ca + S[1];
      const wx = (wx0 - ex) * cb - (wy0 - ey) * sb + ex, wy = (wx0 - ex) * sb + (wy0 - ey) * cb + ey;
      sols.push([pa, pb, Math.hypot(wx - T[0], wy - T[1])]);
    }
    const near = Math.min(...sols.map((q) => q[2]));
    let best = null, bb = 1e18;
    for (const q of sols) if (q[2] <= near + 0.25 * A.unit && Math.abs(q[0]) + Math.abs(q[1]) < bb) { bb = Math.abs(q[0]) + Math.abs(q[1]); best = [q[0], q[1]]; }
    return (this._reach[key] = best);
  }
  _exprCue(sl) { const m = this._exprCues || (this._exprCues = {}); return m[sl] || (m[sl] = { d: 3.2, f: (t) => ({ [sl]: env(t, 3.2, 0.3, 0.6) }) }); }
  // the time inside a move for a cue that runs longer than the move: up to its strongest moment, held there, then
  // the rest of it; a nod or a shake starts over instead
  _warp(r, t) {
    const d = r.c.d;
    if (!r.len || r.len <= d) return t;
    if (REPEAT.includes(r.id)) return t < r.len - d ? t % d : t - (r.len - d);
    const pk = peakOf(r.c), extra = r.len - d;
    return t < pk ? t : t < pk + extra ? pk : t - extra;
  }
  // automatic blinks on (the default) or off; while a face lowers or closes the lids she never blinks either way
  blinking(on = true) { this.noBlink = !on; }
  talk(seconds = 3) { const now = this.clock(); this.talkState = { t0: now, until: now + seconds }; }
  stopTalking() { this.talkState.until = 0; }
  perform(lib) {
    const tok = (this._perfTok = {});
    this.perf = null;
    if (!lib || !lib.data) return;
    const q = decodeMotion(lib);
    if (q instanceof Int8Array) { this.perf = new Performer(lib, q); return; }
    q.then((v) => { if (v && this._perfTok === tok) this.perf = new Performer(lib, v); });
  }
  setActivity(a) { this.activity = a === "listen" || a === "think" ? a : null; }
  // a voice measured elsewhere: its level (0..1) and vowel (0 a, 1 i, 2 o; -1 or none when not known)
  voice(level, vowel) {
    const v = clamp(Number(level) || 0, 0, 1), now = this.clock(), gap = Math.max(0, now - this.voiceIn.t);
    // raw loudness, taken against the voice's own recent peak (a quiet voice still opens the mouth, a loud one not
    // all the way on every syllable); the peak fades over some seconds
    this._vpk = Math.max((this._vpk || 0.2) * Math.exp(-Math.min(gap, 1) / 6), v, 0.06);
    this.voiceIn = { level: clamp(v / (0.8 * this._vpk), 0, 1) ** 0.8, shape: vowel === 0 || vowel === 1 || vowel === 2 ? vowel : -1, t: now };
  }
  setMood(id) { if (MOODS[id]) { this.mood = MOODS[id]; this.moodId = id; this._moodSet = true; } }
  // hold a level until changed: "heart" (0..1, heart eyes), "blush" (0..1), "eyes" (lids: 1 open .. 0 shut),
  // "angry" / "sad" / "surprised" / the creator's own (0..1, the drawn expression; one shows at a time, the strongest),
  // or any move by name at a strength (hold("doubt", 0.6): the face at its strongest moment, scaled), null to let go
  hold(what, value) {
    what = this._name(what);
    const sl = this._slot(what);
    if (sl) what = sl;
    else if (CUES[what] && !["heart"].includes(what)) {
      if (value != null && this.isOff(what)) return;
      if (value == null) delete this.heldMoves[what]; else this.heldMoves[what] = clamp(value, 0, 1.5);
      return;
    }
    if (value != null && this.isOff(what)) return;            // a drawn expression the creator switched off stays off
    if (value == null) delete this.held[what]; else this.held[what] = value;
  }

  params(now, dt) {
    const rig = this.rig, P = {}, mood = this.mood, gaze = this.gaze, blink = this.blinkState, TN = this.tuning;
    for (const q of rig.R.params) P[q.id] = q.def;
    // what plays now: the cues (each at its strength; one longer than its move rests at its strongest moment) and the
    // moves a card holds, eased in and out
    this.cues = this.cues.filter((r) => now - r.t0 < (r.len || r.c.d));
    for (const id of Object.keys(this.heldMoves)) if (!(id in this.heldMovesNow)) this.heldMovesNow[id] = 0;
    for (const id of Object.keys(this.heldMovesNow)) {
      const want = this.heldMoves[id] ?? 0, cur = this.heldMovesNow[id], nx = cur + (want - cur) * (1 - Math.exp(-dt * 5));
      if (!(id in this.heldMoves) && nx < 0.002) delete this.heldMovesNow[id]; else this.heldMovesNow[id] = nx;
    }
    const plays = this.cues.map((r) => ({ id: r.id, o: r.c.f(this._warp(r, now - r.t0), r.s), k: r.k ?? 1 }));
    for (const [id, lv] of Object.entries(this.heldMovesNow)) if (CUES[id]) plays.push({ id, o: CUES[id].f(peakOf(CUES[id]), 1), k: lv });
    // a hand to the chest goes to the chest: the arm's two angles are worked out from her own arm (where its shoulder
    // and elbow are, how long it is) instead of fixed ones, which a different arm takes somewhere else
    for (const pl of plays) if (pl.id === "chest" && pl.o.ParamArmRB) {
      const g = this._reachTo("r"); if (!g) continue;
      const e = pl.o.ParamArmRB / 108; pl.o.ParamArmRA = g[0] * e; pl.o.ParamArmRB = g[1] * e;
    }
    for (const [id, lv] of Object.entries(this.heldMovesNow)) if (CUES[id]) plays.push({ id, o: CUES[id].f(peakOf(CUES[id]), 1), k: lv });
    // the strength: the cue's own, times the creator's for every face (tuning "expr"); lids scale toward open
    for (const pl of plays) {
      const o = {};
      for (const [key, v] of Object.entries(pl.o)) {
        if (key === "mouthShape") { o[key] = v; continue; }
        // hi is for the arm drawn raised, and no other
        if (pl.id === "hi" && /^Param(Arm|Hand)[RL]/.test(key)) { const a = this.rig.R && this.rig.R.arms && this.rig.R.arms[/^Param(Arm|Hand)R/.test(key) ? "r" : "l"]; if (!a || !a.raised) continue; }
        // a move her arms can't make whole (qa reach: a wide sleeve flung up by a full wave) moves them only that far
        const r = ARMS_RE.test(key) ? this.reach[pl.id] : undefined;
        const k = pl.k * (FACE.test(key) ? TN.expr : 1) * (Number.isFinite(r) ? r : 1);
        o[key] = /^ParamEye[LR]Open$/.test(key) ? 1 - (1 - v) * k : v * k;
      }
      pl.o = o;
    }
    // a face that lowers or closes the lids (a sigh, a doubtful look, a smile, a pat on the head) holds blinks back:
    // a blink over half-shut eyes looks wrong. blinking(false) holds them back always.
    let quiet = this.noBlink || now < this.pat.until ? 1 : 0;
    for (const { o } of plays) {
      const push = Math.max(1 - Math.min(o.ParamEyeLOpen ?? 1, o.ParamEyeROpen ?? 1), 0.6 * Math.max(o.ParamEyeLSmile ?? 0, o.ParamEyeRSmile ?? 0), o.heart ?? 0);
      quiet = Math.max(quiet, clamp(push * 5, 0, 1));
    }
    quiet = Math.max(quiet, clamp((1 - (this.heldNow.eyes ?? 1)) * 5, 0, 1));
    const T = now * mood.speed;
    // a tracked face drives the base pose (it stops counting half a second after its last frame, or when let go); it
    // eases in quickly and back out to the idle slowly, so a face lost for a moment doesn't snap the head
    const dOn = !!this.driven && !this.driven.off && now - this.driven.t < 0.5;
    this.driveW += ((dOn ? 1 : 0) - this.driveW) * (1 - Math.exp(-dt * (dOn ? 8 : 2.5)));
    if (!dOn && this.driveW < 0.003) this.driveW = 0;
    const dw = this.driveW, D = dw > 0 && this.driven ? this.driven.v : null, Dfull = !!D && dw > 0.985;
    // a performance from the library: the head, lids, gaze, brows and mouth corners of a real face
    const fed = now - this.voiceIn.t < 0.3;
    const talking = now < this.talkState.until || this.lip.open > 0.08 || (this.held.mouth ?? 0) > 0.05 || (fed && this.voiceIn.level > 0.05);
    if (talking) this._talkSeen = now;
    const PF = this.perf && !this.freeze && !Dfull ? this.perf.frame(this._kind(now), now, dt) : null;
    if (PF) {
      const g = 0.7 * Math.max(0.5, mood.amp) * TN.idle;
      P.ParamAngleX += g * PF.AX; P.ParamAngleY += g * PF.AY; P.ParamAngleZ += g * PF.AZ;
      P.ParamBodyAngleX += g * PF.BX; P.ParamBodyAngleZ += g * PF.BZ;
    }
    if (!this.freeze && !Dfull && !PF) for (const [id, amp, per] of SWAY) P[id] += amp * mood.amp * TN.idle * Math.sin(2 * Math.PI * T / per) * (id === "ParamAngleZ" ? 0.5 : 0.6);
    P.ParamAngleY += mood.pitch || 0;
    // the arms hang loose: a little out from the body, swinging slowly and a touch after the body's sway
    if (!this.freeze) {
      const sw = Math.sin(2 * Math.PI * (T - 0.6) / 15.5345) * mood.amp;
      P.ParamArmRA = 2.5 + 2.2 * sw + 0.8 * Math.sin(2 * Math.PI * T / 4.1); P.ParamArmLA = 2.5 - 2.2 * sw + 0.8 * Math.sin(2 * Math.PI * T / 4.7 + 1);
      P.ParamArmRB = 3 + 1.5 * Math.sin(2 * Math.PI * T / 5.3); P.ParamArmLB = 3 + 1.5 * Math.sin(2 * Math.PI * T / 6.1 + 2);
    }
    P.ParamBreath = 0.5 + 0.5 * TN.breath * Math.sin(2 * Math.PI * now / (mood.breath || (this.moodId === "low" ? 4.4 : 3.2345)));
    if (mood.eye) { P.ParamEyeLOpen *= mood.eye; P.ParamEyeROpen *= mood.eye; }
    // drowsy: every so often she nods off on her own
    if (mood.doze) {
      if (!this.nextDoze) this.nextDoze = now + 6 + Math.random() * 6;
      if (now > this.nextDoze) { this.cue("sleepy"); this.nextDoze = now + 9 + Math.random() * 9; }
    } else this.nextDoze = 0;
    P.ParamMouthForm = mood.smile;
    P.ParamBrowLY = P.ParamBrowRY = mood.brow;
    if (PF) {
      // the mouth corners of the performance; a smiling talker's smile stays small on a cross face
      P.ParamMouthForm = clamp(P.ParamMouthForm + 0.8 * (mood.smile < 0 && PF.MF > 0 ? 0.3 : 1) * PF.MF, -1, 1);
      P.ParamBrowLY += 0.8 * PF.BL; P.ParamBrowRY += 0.8 * PF.BR;
      P.ParamEyeLSmile = (P.ParamEyeLSmile || 0) + PF.SM; P.ParamEyeRSmile = (P.ParamEyeRSmile || 0) + PF.SM;
      // (a tracked face blinks for itself: the performance's lids fade out under it)
      P.ParamEyeLOpen *= 1 - (1 - PF.EL) * (1 - quiet) * (1 - dw); P.ParamEyeROpen *= 1 - (1 - PF.ER) * (1 - quiet) * (1 - dw);
    }
    // gaze: the pointer when it moved lately, else small saccades; eyes jump fast, the head follows slowly
    const active = now - gaze.last < 3;
    if (!active && now > gaze.snext) { gaze.sx = (Math.random() - 0.5) * 0.5; gaze.sy = (Math.random() - 0.5) * 0.3; gaze.snext = now + 0.6 + Math.random() * 2.2; }
    const gx = active ? gaze.tx : PF ? 0.8 * PF.GX : gaze.sx, gy = active ? gaze.ty : PF ? 0.8 * PF.GY : gaze.sy;
    gaze.x += (gx - gaze.x) * (1 - Math.exp(-dt * 28)); gaze.y += (gy - gaze.y) * (1 - Math.exp(-dt * 28));
    // the head follows the eyes slowly (a performance already moves its own head: then only the pointer pulls it)
    const hgx = PF && !active ? 0 : gx, hgy = PF && !active ? 0 : gy;
    gaze.hx += (hgx - gaze.hx) * (1 - Math.exp(-dt * 4)); gaze.hy += (hgy - gaze.hy) * (1 - Math.exp(-dt * 4));
    P.ParamEyeBallX = gaze.x; P.ParamEyeBallY = gaze.y;
    if (!Dfull) {
      // a small turn toward the pointer: a head turned far shows the drawing's weakest angles (the back of the hair,
      // a face stretched thin), so the pointer moves it half as far as it used to
      P.ParamAngleX += 12 * TN.gaze * gaze.hx; P.ParamAngleY += 9 * TN.gaze * gaze.hy; P.ParamBodyAngleX += 2 * TN.gaze * gaze.hx;
      P.ParamAngleZ += -3 * gaze.hx * gaze.hy;
    }
    if (D) {
      for (const [k, v] of Object.entries(D)) if (k in P && k !== "ParamEyeLOpen" && k !== "ParamEyeROpen" && Number.isFinite(v)) P[k] += (v - P[k]) * dw;
      P.ParamEyeLOpen *= 1 - dw + dw * (D.ParamEyeLOpen ?? 1); P.ParamEyeROpen *= 1 - dw + dw * (D.ParamEyeROpen ?? 1);
    }
    let blush = this.moodId === "happy" ? 0.15 : 0, mouthOpen = 0, mouthShape = 0, heart = 0;
    const EXPR = ["angry", "sad", "surprised", ...OWN], expr = Object.fromEntries(EXPR.map((k) => [k, 0]));
    for (const k of ["heart", "blush", "eyes", ...EXPR]) {
      const want = k in this.held ? this.held[k] : (k === "eyes" ? 1 : 0), cur = this.heldNow[k] ?? want;
      this.heldNow[k] = cur + (want - cur) * (1 - Math.exp(-dt * 5));
    }
    heart = this.heldNow.heart; blush = Math.max(blush, this.heldNow.blush);
    for (const k of EXPR) expr[k] = this.heldNow[k] * TN.expr;
    P.ParamEyeLOpen *= this.heldNow.eyes; P.ParamEyeROpen *= this.heldNow.eyes;
    // a one-arm move (a wave, a hand on the chest) made with the arm the character has, when only one moves (the
    // other is hidden, held still, or not an arm the split gave): mirrored, the head tilting the other way too
    const arms = (this.rig.R && this.rig.R.arms) || {}, onlyL = !arms.r && !!arms.l;
    const mirror = (o) => {
      if (!onlyL || Object.keys(o).some((k) => /^Param(Arm|Hand)L/.test(k))) return o;
      const m = {};
      for (const [k, v] of Object.entries(o)) {
        const k2 = k.replace(/^Param(Arm|Hand)R/, "Param$1L");
        m[k2] = k === "ParamAngleZ" || k === "ParamAngleX" || k === "ParamBodyAngleX" ? -v : v;
      }
      return m;
    };
    const noLaugh = this.isOff("laugh");   // the open smile and the drawn smiling eyes stay out
    for (const pl of plays) {
      const o = mirror(pl.o), smile = noLaugh && o.mouthShape === 3;   // an open smile held back: the mouth stays as drawn
      for (const [k, v] of Object.entries(o)) {
        if (k === "blush") blush = Math.max(blush, v);
        else if (k === "heart") heart = Math.max(heart, v);
        else if (k in expr) expr[k] = Math.max(expr[k], v);
        else if (k === "mouthOpen") mouthOpen = Math.max(mouthOpen, smile ? 0 : v);
        else if (k === "mouthShape") mouthShape = smile ? 0 : v;
        else if (k === "ParamEyeLOpen" || k === "ParamEyeROpen") P[k] *= v;   // eye targets multiply, the rest add
        // the creator's gesture size: how high the upper arm lifts and how much the wrist swings (the forearm's
        // bend stays: scaled, a wave would flatten into an arm held out)
        else if (/^Param(Arm[RL]A|Hand[RL]Angle)$/.test(k)) P[k] = (P[k] || 0) + v * TN.gesture;
        else P[k] = (P[k] || 0) + v;
      }
    }
    const pat = this.pat;
    if (now < pat.until) {
      const e = Math.min(1, (pat.until - now) / 0.4, (now - pat.t0) / 0.25);
      P.ParamAngleZ += pat.dir * 8 * e; P.ParamAngleY -= 6 * e;
      const shut = this.isOff("laugh") ? 0.2 : 0.9;     // without the laugh, a squint instead of the drawn smiling eyes
      P.ParamEyeLSmile += e; P.ParamEyeRSmile += e; P.ParamEyeLOpen *= 1 - shut * e; P.ParamEyeROpen *= 1 - shut * e;
      P.ParamMouthForm += 0.6 * e; blush = Math.max(blush, 0.8 * e);
    }
    // a drawn expression: the strongest one alone (two patches over each other would show both pairs of eyes); its
    // eyes are drawn, so no blink starts under it
    const top = EXPR.reduce((a, k) => (expr[k] > expr[a] ? k : a), EXPR[0]);
    for (const k of EXPR) P["ParamExpr" + k[0].toUpperCase() + k.slice(1)] = k === top ? Math.min(1, expr[k]) : 0;
    if ((expr[top] > 0.3 || quiet > 0.5) && blink.t < 0) blink.next = Math.max(blink.next, now + 0.6);
    if (Dfull || PF) { blink.t = -1; blink.next = now + 1; }     // tracked or performed eyes blink for themselves
    if (blink.t < 0 && now > blink.next) blink.t = now;
    if (blink.t >= 0) {
      const k = mood.blinkSlow || 1, b = (now - blink.t) / k;
      const v0 = b < 0.1 ? 1 - b / 0.1 : b < 0.15 ? 0 : b < 0.3 ? (b - 0.15) / 0.15 : 1, v = v0 + (1 - v0) * quiet;
      P.ParamEyeLOpen *= v; P.ParamEyeROpen *= v;
      if (b >= 0.17 && this.bounce < blink.t) this.bounce = now;   // the eye opening again: the iris springs
      if (b >= 0.3) { blink.t = -1; blink.next = now + (Math.random() < 0.15 ? 0.25 : (1.5 + Math.random() * 5) / TN.blink) * k; }
    }
    P.ParamCheek = blush; P.ParamHeart = heart;
    // a smile fades the plain closed eye out for the smiling one; with no smiling one drawn, a wink (one eye shut in a
    // smile) showed neither: a patch of bare lid where the eye was (7 of 18 creators' characters, 2026-11-26). There the
    // smile gives way as the eye closes; an open eye's smile (happy) is untouched.
    if (!this.smileClosed) {
      P.ParamEyeLSmile = (P.ParamEyeLSmile || 0) * clamp(P.ParamEyeLOpen / 0.25, 0, 1);
      P.ParamEyeRSmile = (P.ParamEyeRSmile || 0) * clamp(P.ParamEyeROpen / 0.25, 0, 1);
    }
    // the brows come down a little as the lids close (any closing: blinks, smiles, dozing)
    P.ParamBrowLY -= 0.22 * (1 - clamp(P.ParamEyeLOpen, 0, 1)); P.ParamBrowRY -= 0.22 * (1 - clamp(P.ParamEyeROpen, 0, 1));
    // after a blink the iris overshoots: a quick squash and stretch that dies away in half a second
    let isx = 1, isy = 1;
    if (this.bounce >= 0) {
      const q = (now - this.bounce) / 0.5;
      if (q >= 1) this.bounce = -1;
      else { const d = Math.exp(-2.4 * q), w = Math.sin(q * Math.PI * 4); isx = 1 + 0.06 * w * d; isy = 1 - 0.07 * w * d; }
    }
    rig.fx.iris = [isx, isy];
    rig.fx.wind = this.freeze ? 0 : (mood.wind ?? 0.6) * TN.wind;
    // talking with no voice to follow (a reply streaming in, talk(seconds)): syllables (open fast, close slower), a
    // vowel per syllable chosen while the mouth is shut, the head dipping on the stronger ones
    const tk = this.talkState;
    if (now < tk.until && !fed) {
      const t = now - tk.t0, syl = 0.21, k = (t % syl) / syl, n = Math.floor(t / syl);
      const amp = 0.45 + 0.55 * Math.abs(Math.sin(n * 2.399));
      const e = k < 0.35 ? k / 0.35 : 1 - (k - 0.35) / 0.65;
      const fade = Math.min(1, t / 0.15, (tk.until - now) / 0.2);
      mouthOpen = Math.max(mouthOpen, amp * e * fade);
      mouthShape = [0, 1, 0, 2, 0, 1, 2, 0][n % 8];
      if (!PF) { P.ParamAngleY += 2.5 * e * fade; P.ParamAngleX += 3 * Math.sin(t * 1.3) * fade; }
      if (n !== tk.n) { tk.n = n; if (amp > 0.9 && fade > 0.9 && now - this.accent.last > 0.7) { this.accent.last = now; this._beat(now, 0.7); } }
    }
    // lip sync to a level from outside (held "mouth", a sound being listened to, a voice fed from the host) and its
    // vowel when one is known
    let lvl = this.held.mouth ?? 0, vowel = -1;
    if (this._listenLevel) { const r = this._listenLevel(); if (r.level >= lvl) { lvl = r.level; vowel = r.shape; } }
    if (fed && this.voiceIn.level >= lvl) { lvl = this.voiceIn.level; vowel = this.voiceIn.shape; }
    if (D && (D.mouthOpen || 0) * dw > mouthOpen) { mouthOpen = D.mouthOpen * dw; mouthShape = D.mouthShape ?? 0; }
    const lp = this.lip;
    // a pause between words shuts the mouth; an i opens it less than an a
    let want = lvl < 0.07 ? 0 : lvl * (vowel >= 0 ? VOWEL_OPEN[vowel] : 1), quick = false;
    if (vowel < 0) {
      // no vowel known: each new syllable (the level rising out of a nearly shut mouth) picks one
      if (lp.open > 0.18 && lp.was <= 0.18) lp.shape = [0, 1, 2, 0, 1][Math.floor(Math.random() * 5)];
      lp.wait = 0;
    } else if (vowel !== lp.shape) {
      // the drawn shapes don't blend, so a new vowel swaps in only where the mouth is nearly shut; one that holds a
      // moment closes the mouth a little to get there (as the consonant between two vowels would)
      if (lp.open < SHAPE_SWAP) { lp.shape = vowel; lp.wait = 0; }
      else if ((lp.wait += dt) > 0.05) { want = Math.min(want, SHAPE_SWAP * 0.5); quick = true; }
    } else lp.wait = 0;
    lp.open += (want - lp.open) * (1 - Math.exp(-dt * (want > lp.open ? 30 : quick ? 45 : 16)));
    if (lp.open < SHAPE_SWAP && vowel >= 0) lp.shape = vowel;
    lp.was = lp.open;
    if (lp.open > mouthOpen) { mouthOpen = lp.open; mouthShape = lp.shape; }
    // stressed syllables in a voice: the level jumping well above where it has been running
    const ac = this.accent, voiced = fed || !!this._listenLevel || (this.held.mouth ?? 0) > 0;
    ac.slow += (lvl - ac.slow) * (1 - Math.exp(-dt * 3));
    if (voiced && !Dfull && lvl > 0.4 && lvl - ac.slow > 0.2 && lvl >= ac.prev && now - ac.last > 0.55) { ac.last = now; this._beat(now, clamp(lvl, 0.5, 1)); }
    ac.prev = lvl;
    this.beats = this.beats.filter((b) => now - b.t0 < 0.5);
    for (const b of this.beats) {
      const e = Math.sin(Math.PI * clamp((now - b.t0) / 0.45, 0, 1));
      P.ParamAngleY -= 4 * b.k * e;
      if (b.brow) { P.ParamBrowLY += 0.3 * b.k * e; P.ParamBrowRY += 0.3 * b.k * e; }
      if (b.tilt) P.ParamAngleZ += 3 * b.tilt * b.k * e;
    }
    mouthOpen = Math.min(1, mouthOpen * TN.mouth);
    P.ParamMouthOpenY = mouthOpen; P.ParamMouthShape = mouthShape;
    // the closed mouth's smile or frown (packs drawn with it; on older ones nothing has that keyform and it does nothing)
    P.ParamMouthForm = clamp(P.ParamMouthForm || 0, -1, 1);
    rig.fx.jaw = mouthOpen * [1, 0.45, 0.85, 0.7][mouthShape | 0];
    // the arms follow their targets through springs (ARM_SPRINGS), so a gesture flows and settles instead of starting
    // and stopping all at once; raising an arm lifts that shoulder, the body leaning a little the other way
    if (!this.freeze) {
      const S = this.armS || (this.armS = {});
      const n = Math.max(1, Math.ceil(Math.min(dt, 0.1) / (1 / 240))), h = Math.min(dt, 0.1) / n;
      for (const [k, fo, fi, z] of ARM_SPRINGS) {
        const want = P[k] || 0, s = S[k] || (S[k] = { x: want, v: 0 }), w = 2 * Math.PI * (Math.abs(want) > Math.abs(s.x) ? fo : fi);
        for (let i = 0; i < n; i++) { s.v += h * (w * w * (want - s.x) - 2 * z * w * s.v); s.x += h * s.v; }
        P[k] = s.x;
      }
      const lift = (S.ParamArmRA ? S.ParamArmRA.x : 0) - (S.ParamArmLA ? S.ParamArmLA.x : 0);
      const reach = Math.abs(S.ParamArmRB ? S.ParamArmRB.v : 0) + Math.abs(S.ParamArmLB ? S.ParamArmLB.v : 0);
      P.ParamBodyAngleZ = (P.ParamBodyAngleZ || 0) - 0.06 * lift;
      P.ParamAngleZ = (P.ParamAngleZ || 0) + 0.035 * lift;
      P.ParamBodyAngleY = (P.ParamBodyAngleY || 0) + clamp(0.004 * reach, 0, 1.2);
      // a hand trails its forearm a little when it moves fast, then settles (the wrist is loose)
      P.ParamHandRAngle = (P.ParamHandRAngle || 0) - clamp(0.06 * (S.ParamArmRB ? S.ParamArmRB.v : 0), -14, 14);
      P.ParamHandLAngle = (P.ParamHandLAngle || 0) - clamp(0.06 * (S.ParamArmLB ? S.ParamArmLB.v : 0), -14, 14);
    }
    // the creator's ranges: how far the head turns, nods and tilts, how much the body moves
    P.ParamAngleX *= TN.turn; P.ParamAngleY *= TN.nod; P.ParamAngleZ *= TN.tilt;
    P.ParamBodyAngleX = (P.ParamBodyAngleX || 0) * TN.body; P.ParamBodyAngleY = (P.ParamBodyAngleY || 0) * TN.body; P.ParamBodyAngleZ = (P.ParamBodyAngleZ || 0) * TN.body;
    for (const [k, v] of Object.entries(this.manual)) P[k] = v;
    return P;
  }
  // the kind of clip the performance plays now: talking, a move's own kind for a while, listening or thinking between
  // lines, else the mood's
  _kind(now) {
    if (now - (this._talkSeen || -9) < 0.8) return "talk";
    if (this._kindHint && now < this._kindHint.until) return this._kindHint.cat;
    return this.activity || this.mood.cat || "calm";
  }
  // a stressed syllable: the head dips a little on it, every other one the brows lift, now and then a small tilt
  _beat(now, k) {
    const n = ++this.accent.n;
    this.beats.push({ t0: now, k: k * this.tuning.expr, brow: n % 2 === 0, tilt: n % 3 === 0 ? (n % 6 === 0 ? 1 : -1) : 0 });
    if (this.beats.length > 4) this.beats.shift();
  }
  // a face tracker's frame (null lets go: the pose eases back to the idle)
  drive(v) { if (v) this.driven = { v, t: this.clock() }; else if (this.driven) this.driven.off = true; }
  // lip sync to a sound: an <audio>/<video> element (played through here as well) or a MediaStream (a microphone)
  listen(src) {
    this.unlisten();
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC || !src) return () => {};
    const ac = this._ac || (this._ac = new AC());
    if (ac.state === "suspended") ac.resume().catch(() => {});
    let node;
    if (src instanceof MediaStream) node = ac.createMediaStreamSource(src);
    else { node = src.__rigNode || (src.__rigNode = ac.createMediaElementSource(src)); node.connect(ac.destination); }
    const an = ac.createAnalyser(); an.fftSize = 1024; an.smoothingTimeConstant = 0.5;
    node.connect(an);
    const buf = new Float32Array(an.fftSize), spec = new Float32Array(an.frequencyBinCount), vm = new VowelMeter();
    let floor = 0.004, peak = 0.05, last = 0;
    this._listenLevel = () => {
      an.getFloatTimeDomainData(buf);
      let e = 0; for (let i = 0; i < buf.length; i++) e += buf[i] * buf[i];
      const rms = Math.sqrt(e / buf.length);
      floor = Math.min(floor * 1.002 + 1e-6, Math.max(rms, 0.001)); peak = Math.max(peak * 0.995, rms, floor * 4);
      const level = clamp((rms - floor * 1.5) / (peak - floor * 1.5), 0, 1) ** 0.7;
      an.getFloatFrequencyData(spec);
      const now = performance.now() / 1000, r = vm.step(spec, ac.sampleRate / an.fftSize, level, clamp(now - last, 0.005, 0.1));
      last = now;
      return { level, shape: r.shape };
    };
    this._unlisten = () => { try { node.disconnect(an); } catch (_) {} this._listenLevel = null; };
    return () => this.unlisten();
  }
  unlisten() { if (this._unlisten) { this._unlisten(); this._unlisten = null; } }
  // a transparent video of the canvas as it plays
  record(seconds = 5, { fps = 30, bits } = {}) {
    const c = this.canvas;
    if (typeof MediaRecorder === "undefined" || !c.captureStream) return Promise.reject(new Error("recording is not supported here"));
    const type = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4"].find((t) => MediaRecorder.isTypeSupported(t));
    if (!type) return Promise.reject(new Error("no video format available"));
    const stream = c.captureStream(fps);
    const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: bits || Math.round(clamp(c.width * c.height * fps * 0.12, 4e6, 40e6)) });
    const chunks = [];
    return new Promise((res, rej) => {
      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onerror = (e) => { stream.getTracks().forEach((t) => t.stop()); rej(e.error || new Error("recording failed")); };
      rec.onstop = () => { stream.getTracks().forEach((t) => t.stop()); res({ blob: new Blob(chunks, { type: type.split(";")[0] }), type }); };
      rec.start(250);
      setTimeout(() => rec.state !== "inactive" && rec.stop(), seconds * 1000);
    });
  }
  frame(now, dt) {
    Object.assign(this.rig.P, this.params(now, dt));
    this.rig.pose(dt);
    this.rig.draw();
  }

  // ---- input ------------------------------------------------------------------------------------------------
  toRig(e) {
    const r = this.canvas.getBoundingClientRect(), dpr = this.canvas.width / r.width, v = this.rig.view;
    return [((e.clientX - r.left) * dpr - v.x) / v.scale, ((e.clientY - r.top) * dpr - v.y) / v.scale];
  }
  _look(e) {
    const [x, y] = this.toRig(e), A = this.rig.R.anchors;
    // the eyes go at most 0.6 of the way to their corners after the pointer (all the way, the whites show wide)
    this.gaze.tx = clamp((x - A.head_c[0]) / (2.2 * A.unit), -0.6, 0.6);
    this.gaze.ty = clamp(-(y - A.eye_y) / (2.2 * A.unit), -0.6, 0.6);
    this.gaze.last = this.clock();
  }
  hitOf([x, y]) {
    const A = this.rig.R.anchors;
    const dx = (x - A.head_c[0]) / (A.Rx * 1.25), dyTop = (y - A.eye_y) / (A.Rx * 1.5);
    if (y < A.eye_y - 0.35 * A.unit && dx * dx + dyTop * dyTop < 1) return "head";
    if (Math.abs(x - A.head_c[0]) < A.Rx && y >= A.eye_y - 0.35 * A.unit && y < A.chin) return "face";
    if (Math.abs(x - A.head_c[0]) < 2.6 * A.unit && y > A.chin + 0.5 * A.unit) return "body";
    return null;
  }
  _move(e) {
    if (!this.rig.R) return;
    this._look(e);
    if (this.down && this.down.part === "head") {
      const [x] = this.toRig(e), now = this.clock();
      if (Math.abs(x - this.down.x) > 4) { this.pat.dir = x > this.down.x ? 1 : -1; this.down.x = x; }
      this.pat.until = Math.max(this.pat.until, now + 0.9);
    }
  }
  _down(e) {
    if (!this.rig.R) return;
    this._look(e);
    const p = this.toRig(e), part = this.hitOf(p), now = this.clock();
    this.down = { part, x: p[0] };
    const soft = this.rig.poke ? this.rig.poke(p[0], p[1]) : false;
    if (part === "head") this.pat = { until: now + 1.6, dir: 0, t0: now };
    else if (part === "face") this.cue("poke", p[0] < this.rig.R.anchors.head_c[0] ? 1 : -1);
    else if (part === "body") this.cue("recoil");
    if (this.opts.onTouch && (part || soft)) this.opts.onTouch(part || "body", p[0], p[1], soft);
  }
}
export { Alive };
