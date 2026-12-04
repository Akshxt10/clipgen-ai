// YAMNet front-end: the JavaScript against an independent numpy implementation of the same published formulas (tests/ref/yamnet_frontend_ref.py).
// This is a NUMERICS test on a synthetic signal. It does not prove the formulas are what the real ONNX model was trained with.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { YF, melMatrix, logMel, patchCount, patchBatch, patchCentre } from '../yamnet-frontend.js';

const ref = JSON.parse(readFileSync(new URL('./fixtures/yamnet-frontend-ref.json', import.meta.url), 'utf8'));
function signal(sec = 3) {                                    // same construction as test_signal() in the Python reference (float32 rounding included)
  const n = Math.floor(sec * 16000), x = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = i / 16000; x[i] = 0.30 * Math.sin(2 * Math.PI * 220 * t) + 0.20 * Math.sin(2 * Math.PI * 1330 * t) + 0.15 * Math.sin(2 * Math.PI * (300 + 900 * t / sec) * t) + 0.05 * Math.sin(2 * Math.PI * 3100 * t) * (Math.sin(2 * Math.PI * 3 * t) > 0 ? 1 : 0); }
  return x;
}
const { mel, frames } = logMel(signal());

test('frame and patch counts follow the published framing (25 ms / 10 ms, 96-frame patches every 48)', () => {
  assert.equal(frames, ref.frames); assert.equal(patchCount(frames), ref.patches);
  assert.equal(YF.patchSec, 0.96); assert.equal(YF.patchHopSec, 0.48);
  assert.equal(logMel(new Float32Array(399)).frames, 0); assert.equal(patchCount(95), 0); assert.equal(patchCount(96), 1); assert.equal(patchCount(144), 2);
});
test('mel matrix matches the reference (DC bin zero, triangular filters, same non-zero count and column sums)', () => {
  const W = melMatrix(), B = YF.bands, bins = YF.fft / 2 + 1; let nz = 0; const sums = new Float64Array(B);
  for (let k = 0; k < bins; k++) for (let b = 0; b < B; b++) { const w = W[k * B + b]; if (w > 0) nz++; sums[b] += w; assert.ok(w >= 0 && w <= 1.0000001); }
  for (let b = 0; b < B; b++) assert.equal(W[b], 0, 'DC bin must be zero');
  assert.equal(nz, ref.melMatrixNonzero);
  ref.melMatrixRowSums.forEach((v, b) => assert.ok(Math.abs(sums[b] - v) < 1e-6, 'column ' + b + ': ' + sums[b] + ' vs ' + v));
});
test('log-mel values match the reference within 1e-3', () => {
  for (const [i, j, v] of ref.logMelSample) assert.ok(Math.abs(mel[i * 64 + j] - v) < 1e-3, 'frame ' + i + ' band ' + j + ': ' + mel[i * 64 + j] + ' vs ' + v);
  let s = 0, s2 = 0; for (const v of mel) { s += v; s2 += v * v; } const m = s / mel.length, sd = Math.sqrt(s2 / mel.length - m * m);
  assert.ok(Math.abs(m - ref.logMelMean) < 1e-3 && Math.abs(sd - ref.logMelStd) < 1e-3, 'mean/std ' + m + '/' + sd);
});
test('patches have shape [n,96,64] and match the reference samples', () => {
  const n = patchCount(frames), all = patchBatch(mel, frames, 0, n);
  assert.equal(all.length, n * 96 * 64);
  for (const [p, i, j, v] of ref.patchSample) assert.ok(Math.abs(all[(p * 96 + i) * 64 + j] - v) < 1e-3);
  // batching hands out the same numbers, in order, and never reads past the end
  const a = patchBatch(mel, frames, 0, 2), b = patchBatch(mel, frames, 2, 99);
  assert.equal(a.length + b.length, all.length); assert.deepEqual(Array.from(a.slice(0, 50)), Array.from(all.slice(0, 50))); assert.deepEqual(Array.from(b.slice(-50)), Array.from(all.slice(-50)));
  assert.equal(patchBatch(mel, frames, n, 4).length, 0);
});
test('patch centres are 0.48 s apart, the first at 0.48 s', () => { assert.ok(Math.abs(patchCentre(0) - 0.48) < 1e-9); assert.ok(Math.abs(patchCentre(3) - patchCentre(2) - 0.48) < 1e-9); });
test('silence gives the log offset floor, not NaN or -Infinity', () => { const { mel: m } = logMel(new Float32Array(16000)); assert.ok(m.every((v) => Number.isFinite(v) && Math.abs(v - Math.log(0.001)) < 1e-6)); });
