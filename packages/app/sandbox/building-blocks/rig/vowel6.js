// The rig runtime, as built in the rig lab (yumina-workspaces/rig-lab/transfer/v6/web). Change it there and copy it
// over, so the lab's tests keep covering what cards run.
// vowel6.js: which mouth shape a voice is making, read from its spectrum. Our voices come as plain audio (no word or
// phoneme timing), so the shape is guessed the way a listener's ear would: where the energy sits. An open "a" lifts
// the first formant (more energy at 650-2000 Hz against the low band), an "i" pushes the second one high (energy
// above 2 kHz), a round "o"/"u" keeps nearly everything low. Voices differ, so each measure is taken against the
// voice's own running average: a deep voice and a bright one both get their a, i and o.
//
//   const vm = new VowelMeter();
//   each frame: const { shape, open } = vm.step(analyser dB spectrum (getFloatFrequencyData), sampleRate / fftSize, level 0..1)
//   shape: -1 silence, 0 a (open), 1 i (wide), 2 o (round); open: how far the vowel opens the mouth at that level
const BANDS = [[150, 650], [650, 1250], [1250, 2000], [2000, 3800]];
const OPEN = [1, 0.62, 0.8];   // a opens widest, an o less, an i is mostly wide, little drop

class VowelMeter {
  constructor() {
    // the voice's running mean and spread of each measure (seeded with a typical voice, so the first syllables guess well)
    this.m = [0, -1.2]; this.v = [0.6, 0.6]; this.n = 0;
    this.shape = -1; this.cand = -1; this.candT = 0;
  }
  // dt: seconds since the last step (the host measures at 25 Hz, a card's own listen() every frame)
  step(spec, binHz, level, dt = 0.04) {
    if (!spec || !spec.length || !(binHz > 0)) return { shape: -1, open: 0 };
    const e = [0, 0, 0, 0];
    for (let b = 0; b < 4; b++) {
      const k0 = Math.max(1, Math.floor(BANDS[b][0] / binHz)), k1 = Math.min(spec.length - 1, Math.ceil(BANDS[b][1] / binHz));
      for (let k = k0; k < k1; k++) { const d = spec[k]; if (d > -160) e[b] += Math.pow(10, d / 10); }
    }
    const tot = e[0] + e[1] + e[2] + e[3];
    // too quiet to be a vowel (a pause, a breath, an s): no shape
    if (!(level > 0.06) || !(tot > 1e-9)) { this.candT = 0; return { shape: -1, open: 0 }; }
    const f = [Math.log10((e[1] + e[2] + 1e-12) / (e[0] + 1e-12)), Math.log10((e[3] + 1e-12) / (e[0] + e[1] + 1e-12))];
    // learn the voice: quick at first, then over the last few seconds of voiced sound
    const w = Math.min(1, dt / 0.04), a = Math.max(1 / (++this.n + 1), 0.012 * w);
    for (let i = 0; i < 2; i++) { const d = f[i] - this.m[i]; this.m[i] += a * d; this.v[i] = Math.max(0.01, (1 - a) * (this.v[i] + a * d * d)); }
    const z1 = (f[0] - this.m[0]) / Math.sqrt(this.v[0]), z2 = (f[1] - this.m[1]) / Math.sqrt(this.v[1]);
    // the two rise and fall together with loudness and breathiness; what tells the vowels apart is how they differ:
    // high energy above 2 kHz with little in the middle is an i, both low together is a round o, the rest an open a
    const guess = z2 - z1 > 1 ? 1 : z1 + z2 < -1 ? 2 : 0;
    // a shape holds until another has been heard for 70 ms (one odd frame is a consonant, not a vowel)
    if (guess === this.shape || this.shape < 0) { this.shape = guess; this.candT = 0; }
    else if (guess === this.cand) { this.candT += dt; if (this.candT >= 0.07) { this.shape = guess; this.candT = 0; } }
    else { this.cand = guess; this.candT = dt; }
    return { shape: this.shape, open: OPEN[this.shape], f, z: [z1, z2] };
  }
}
export { VowelMeter };
