// Sound check (audio-class.js) on SYNTHETIC sounds only (tests/synth.mjs). These prove the code behaves as documented on these signals.
// They do NOT prove real-world accuracy: no real recording has been tested, and the page says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from './synth.mjs';
import { classifyAudio, decideAsr, soundLine, fft } from '../audio-class.js';

const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];
const each = (make, fn) => { for (const seed of SEEDS) fn(classifyAudio(make(seed)), seed); };

test('fft: a pure tone peaks at the right bin (sanity)', () => {
  const n = 1024, re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = Math.sin((2 * Math.PI * 64 * i) / n);
  fft(re, im);
  let best = 0; for (let k = 1; k < n / 2; k++) if (re[k] * re[k] + im[k] * im[k] > re[best] * re[best] + im[best] * im[best]) best = k;
  assert.equal(best, 64);
});

test('silence: digital zero and a practically inaudible noise floor are "silence", high confidence (a direct level measurement), recogniser skipped', () => {
  for (const x of [S.digitalSilence(20), S.white(20, 1, -75), S.white(20, 2, -90)]) {
    const r = classifyAudio(x), d = decideAsr(r);
    assert.equal(r.overall, 'silence'); assert.equal(r.confidence, 'high');
    assert.equal(d.runAsr, false); assert.equal(d.credibleSpeech, 'no');
    assert.ok(r.evidence.some((e) => /inaudible|audible floor/.test(e)));
  }
});

test('ambient noise (white, pink, wind, low rumble, rain, hum, footsteps) is "ambient", never speech or music, confidence at most medium, recogniser skipped', () => {
  const makers = { white: (s) => S.white(20, s, -30), quietWhite: (s) => S.white(20, s, -50), pink: (s) => S.pink(20, s, -30), wind: (s) => S.wind(20, s, -35), rumble: (s) => S.wind(20, s, -40, 200), rain: (s) => S.rain(20, s), hum: (s) => S.hum(20, s), footsteps: (s) => S.footsteps(22, s) };
  for (const [name, make] of Object.entries(makers)) each(make, (r, seed) => {
    const tag = name + ' seed ' + seed;
    assert.equal(r.overall, 'ambient', tag + ' → ' + r.overall + ' ' + JSON.stringify(r.shares));
    assert.notEqual(r.confidence, 'high', tag);
    assert.ok(r.shares.speech === 0 && r.shares.music === 0, tag + ' ' + JSON.stringify(r.shares));
    assert.equal(decideAsr(r).runAsr, false, tag);
    assert.ok(r.evidence.length >= 2 && r.evidence.every((e) => typeof e === 'string'), tag);
  });
});

test('a steady single tone / hum is not called music (nothing changes, no beat)', () => {
  const r = classifyAudio(S.tone(20, 300)); assert.equal(r.overall, 'ambient'); assert.equal(r.shares.music, 0);
  const h = classifyAudio(S.hum(20, 3, -30, 60)); assert.equal(h.overall, 'ambient');
});

test('music-like sound (band with a beat, sustained pad, arpeggio) is "music"; the recogniser does NOT run by default (music is not speech) but can be forced', () => {
  for (const style of ['band', 'pad', 'arp']) each((s) => S.musicLike(20, { seed: s, style }), (r, seed) => {
    assert.equal(r.overall, 'music', style + ' ' + seed + ' ' + JSON.stringify(r.shares));
    assert.notEqual(r.confidence, 'high'); assert.ok(r.evidence.some((e) => /tones|tonality/.test(e)));
    assert.equal(decideAsr(r).runAsr, false); assert.equal(decideAsr(r, { force: true }).runAsr, true);
  });
});

test('speech-like sound: the clear cases are credible speech and the recogniser runs; noisy or short cases may be skipped by default (recall is limited — measured, not hidden)', () => {
  const clear = {
    low: (s) => S.speechLike(20, { seed: s, f0: 120 }), high: (s) => S.speechLike(20, { seed: s, f0: 210, sylHz: 5 }), quiet: (s) => S.speechLike(20, { seed: s, levelDb: -48 }), slowPauses: (s) => S.speechLike(24, { seed: s, pauseMax: 2.2 })
  };
  for (const [name, make] of Object.entries(clear)) {
    let yes = 0;
    each(make, (r, seed) => { const d = decideAsr(r), tag = name + ' seed ' + seed + ' ' + r.overall + ' ' + JSON.stringify(r.shares); assert.equal(d.runAsr, r.speech.verdict === 'credible', tag); if (d.runAsr) yes++; assert.ok(!['silence', 'ambient'].includes(r.overall) || !d.runAsr, tag); assert.equal(decideAsr(r, { force: true }).runAsr, true); });
    assert.ok(yes >= 6, name + ': only ' + yes + ' of ' + SEEDS.length + ' synthetic voices were accepted as credible speech');
  }
  // the clearest cases are labelled speech/mixed
  for (const make of [(s) => S.speechLike(20, { seed: s, f0: 120 }), (s) => S.speechLike(20, { seed: s, f0: 210, sylHz: 5 })]) each(make, (r, seed) => assert.ok(['speech', 'mixed'].includes(r.overall) || r.speech.verdict !== 'credible', seed + ' ' + r.overall));
});

test('KNOWN LIMIT (by design): speech buried in wind, or short speech after silence/footsteps, is often NOT credible to the simple check, so it is skipped by default — the force option runs it', () => {
  const tally = {};
  const cases = { inWind: (s) => S.mix([S.speechLike(20, { seed: s, levelDb: -30 }), 0], [S.wind(20, s + 3, -34), 0]), afterSilence: (s) => S.concat(S.digitalSilence(12), S.speechLike(8, { seed: s })), afterFootsteps: (s) => S.concat(S.footsteps(14, s), S.speechLike(6, { seed: s })) };
  for (const [name, make] of Object.entries(cases)) { tally[name] = 0; each(make, (r) => { if (decideAsr(r).runAsr) tally[name]++; assert.equal(decideAsr(r, { force: true }).runAsr, true); }); }
  console.log('synthetic speech accepted by the simple (no-model) check, out of ' + SEEDS.length + ':', JSON.stringify(tally));
});

test('rhythmic or loud sound WITHOUT a pitched voice is never speech (the bear-video failure mode): chewing, rustling, snuffling and wind bursts, any seed', () => {
  const R = 16000;
  const band = (sec, seed, lo, hi) => { const x = S.white(sec, seed, -30); let a = 0, b = 0; const kl = Math.exp(-2 * Math.PI * hi / R), kh = Math.exp(-2 * Math.PI * lo / R); for (let i = 0; i < x.length; i++) { a = kl * a + (1 - kl) * x[i]; b = kh * b + (1 - kh) * a; x[i] = a - b; } return x; };
  const bursts = (sec, seed, perSec, lo, hi) => { const r = S.rng(seed), x = new Float32Array(sec * R), n = band(sec, seed + 1, lo, hi); for (let t = 0.2; t < sec; t += (1 / perSec) * (0.7 + 0.6 * r())) { const s0 = Math.round(t * R), len = Math.round((0.05 + 0.08 * r()) * R); for (let k = 0; k < len && s0 + k < x.length; k++) x[s0 + k] += n[s0 + k] * Math.sin(Math.PI * k / len) * (1 + 2 * r()); } return S.setLevel(x, -34); };
  const makers = { chewing: (s) => bursts(22, s, 4, 300, 3400), rustle: (s) => bursts(22, s, 3, 500, 4000), fastBursts: (s) => bursts(22, s, 4.3, 400, 3000), windBursts: (s) => S.mix([S.wind(22, s, -38, 900), 0], [bursts(22, s + 40, 4.3, 400, 3000), -2]) };
  for (const [name, make] of Object.entries(makers)) each(make, (r, seed) => { const d = decideAsr(r); assert.equal(d.runAsr, false, name + ' ' + seed + ' → ' + r.overall + ' ' + r.speech.verdict); assert.notEqual(r.speech.verdict, 'credible'); assert.ok(r.speechSeconds < 1.5 && r.shares.speech === 0, name + ' ' + seed + ' ' + JSON.stringify(r.shares)); });
});

test('forcing recognition on always runs it, and says that it was forced', () => {
  const r = classifyAudio(S.wind(20, 1, -35)), d = decideAsr(r, { force: true });
  assert.equal(d.runAsr, true); assert.match(d.reason, /forced/i);
});

test('the report line states the class, the confidence, whether it is a measurement or a heuristic, and the evidence', () => {
  const r = classifyAudio(S.wind(20, 1, -35)), line = soundLine(r, decideAsr(r));
  assert.match(line, /ambient noise/); assert.match(line, /medium confidence \(heuristic\)/); assert.match(line, /skipped/i); assert.match(line, /Always run speech recognition/);
  const q = classifyAudio(S.digitalSilence(10)); assert.match(soundLine(q, decideAsr(q)), /silence — high confidence \(measured level\)/);
  assert.match(r.caveat, /synthetic|not validated/i);
});

test('very short / empty audio: no classification is invented ("unclear", low confidence, verdict uncertain); recogniser is skipped by default, and runs when forced', () => {
  for (const x of [new Float32Array(0), S.white(0.5, 1, -30)]) { const r = classifyAudio(x); assert.equal(r.overall, 'unclear'); assert.equal(r.confidence, 'low'); assert.equal(r.speech.verdict, 'uncertain'); assert.equal(decideAsr(r).runAsr, false); assert.equal(decideAsr(r, { force: true }).runAsr, true); }
});

test('camera-movement noise (wind buffeting the microphone, handling rumble) is ambient, not speech', () => {
  each((s) => S.mix([S.wind(20, s, -34, 150), 0], [S.footsteps(20, s + 3, -40), 0]), (r) => { assert.equal(r.overall, 'ambient'); assert.equal(decideAsr(r).runAsr, false); });
});

test('long audio stays fast (spectral analysis is sub-sampled) and deterministic', () => {
  const x = S.speechLike(300, { seed: 3 }); const t0 = Date.now(); const a = classifyAudio(x), b = classifyAudio(x);
  assert.deepEqual(a.shares, b.shares); assert.equal(a.overall, b.overall);
  assert.ok((Date.now() - t0) / 2 < 6000, 'ms per run ' + (Date.now() - t0) / 2);
  assert.equal(decideAsr(a).runAsr, true);
});
