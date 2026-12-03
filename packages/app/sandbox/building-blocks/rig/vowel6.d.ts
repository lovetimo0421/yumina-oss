/** Which mouth shape a voice is making, from its spectrum (see vowel6.js). */
export class VowelMeter {
  /** spec: dB per bin (AnalyserNode.getFloatFrequencyData); binHz: sampleRate / fftSize; level 0..1; dt seconds */
  step(spec: Float32Array, binHz: number, level: number, dt?: number): { shape: number; open: number };
}
