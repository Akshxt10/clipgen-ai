/*
  ClipGen AI · Phase 1 · YAMNet front-end (pure JS, no browser APIs).
  Turns 16 kHz mono audio into the log-mel "patches" the YAMNet ONNX model takes as input: [n, 96, 64] float32.

  Parameters follow the published YAMNet description (tensorflow/models, research/audioset/yamnet: params.py, features.py):
    25 ms Hann window (periodic), 10 ms hop, 512-point FFT, magnitude spectrum, 64 mel bands 125–7500 Hz (HTK mel scale, DC bin zeroed),
    log(mel + 0.001), patches of 96 frames (0.96 s) every 48 frames (0.48 s).

  WHAT IS AND IS NOT VERIFIED (see tests/yamnet-frontend.test.mjs):
    • verified: this code reproduces an independent numpy implementation of the same published formulas (tests/ref/yamnet_frontend_ref.py);
    • NOT verified: that these formulas are byte-for-byte what the converted ONNX model expects — TensorFlow and the real model are not
      available in the test sandbox. The page's on-device self-test and the report say what the model actually returned.
*/
import { fft } from './audio-class.js';

export const YF = { rate: 16000, win: 400, hop: 160, fft: 512, bands: 64, minHz: 125, maxHz: 7500, logOffset: 0.001, patchFrames: 96, patchHop: 48 };
YF.patchSec = YF.patchFrames * YF.hop / YF.rate;        // 0.96 s
YF.patchHopSec = YF.patchHop * YF.hop / YF.rate;        // 0.48 s

const hzToMel = (f) => 1127 * Math.log(1 + f / 700);
let melCache = null;
/** [bins=257][bands=64] triangular mel weights, same semantics as tf.signal.linear_to_mel_weight_matrix (bands_to_zero = 1). */
export function melMatrix() {
  if (melCache) return melCache;
  const bins = YF.fft / 2 + 1, B = YF.bands, W = new Float64Array(bins * B);
  const lo = hzToMel(YF.minHz), hi = hzToMel(YF.maxHz), edges = new Float64Array(B + 2);
  for (let i = 0; i < B + 2; i++) edges[i] = lo + ((hi - lo) * i) / (B + 1);
  for (let k = 1; k < bins; k++) {                               // bin 0 (DC) stays zero
    const mel = hzToMel(((YF.rate / 2) * k) / (bins - 1));
    for (let b = 0; b < B; b++) {
      const l = edges[b], c = edges[b + 1], u = edges[b + 2], w = Math.max(0, Math.min((mel - l) / (c - l), (u - mel) / (u - c)));
      W[k * B + b] = w;
    }
  }
  melCache = W; return W;
}

/** log-mel spectrogram: Float32Array(nFrames × 64) and nFrames. Audio shorter than one 25 ms window gives 0 frames. */
export function logMel(pcm) {
  const n = pcm.length >= YF.win ? 1 + Math.floor((pcm.length - YF.win) / YF.hop) : 0;
  const B = YF.bands, bins = YF.fft / 2 + 1, W = melMatrix(), out = new Float32Array(n * B);
  const hann = new Float64Array(YF.win); for (let i = 0; i < YF.win; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / YF.win);   // periodic
  const re = new Float64Array(YF.fft), im = new Float64Array(YF.fft), mag = new Float64Array(bins);
  for (let f = 0; f < n; f++) {
    const a = f * YF.hop; re.fill(0); im.fill(0);
    for (let i = 0; i < YF.win; i++) re[i] = pcm[a + i] * hann[i];
    fft(re, im);
    for (let k = 0; k < bins; k++) mag[k] = Math.hypot(re[k], im[k]);
    for (let b = 0; b < B; b++) { let s = 0; for (let k = 1; k < bins; k++) { const w = W[k * B + b]; if (w) s += mag[k] * w; } out[f * B + b] = Math.log(s + YF.logOffset); }
  }
  return { mel: out, frames: n };
}

/** number of 0.96 s patches (hop 0.48 s) a log-mel spectrogram with `frames` frames yields */
export const patchCount = (frames) => (frames >= YF.patchFrames ? 1 + Math.floor((frames - YF.patchFrames) / YF.patchHop) : 0);

/** patches [first, first+count) as one Float32Array(count × 96 × 64) — the model is fed a few at a time so memory stays small */
export function patchBatch(mel, frames, first, count) {
  const B = YF.bands, P = YF.patchFrames, total = patchCount(frames), n = Math.max(0, Math.min(count, total - first)), out = new Float32Array(n * P * B);
  for (let p = 0; p < n; p++) out.set(mel.subarray((first + p) * YF.patchHop * B, ((first + p) * YF.patchHop + P) * B), p * P * B);
  return out;
}
/** centre time (s) of patch i */
export const patchCentre = (i) => i * YF.patchHopSec + YF.patchSec / 2;
