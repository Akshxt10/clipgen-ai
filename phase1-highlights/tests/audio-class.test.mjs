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

test('music-like sound (band with a beat, sustained pad, arpeggio) is "music" and the recogniser still runs (it may hold singing or speech)', () => {
  for (const style of ['band', 'pad', 'arp']) each((s) => S.musicLike(20, { seed: s, style }), (r, seed) => {
    assert.equal(r.overall, 'music', style + ' ' + seed + ' ' + JSON.stringify(r.shares));
    assert.notEqual(r.confidence, 'high'); assert.ok(r.evidence.some((e) => /tones|tonality/.test(e)));
    assert.equal(decideAsr(r).runAsr, true);
  });
});

test('speech-like sound is recognised as speech (or at least mixed) and the recogniser ALWAYS runs: no false skip across voices, levels and noise', () => {
  const makers = {
    low: (s) => S.speechLike(20, { seed: s, f0: 120 }), high: (s) => S.speechLike(20, { seed: s, f0: 210, sylHz: 5 }), quiet: (s) => S.speechLike(20, { seed: s, levelDb: -48 }), veryQuiet: (s) => S.speechLike(20, { seed: s, levelDb: -56 }),
    inWhiteNoise: (s) => S.mix([S.speechLike(20, { seed: s }), 0], [S.white(20, s + 9, -36), 0]),
    overMusic: (s) => S.mix([S.speechLike(20, { seed: s, levelDb: -24 }), 0], [S.musicLike(20, { seed: s, levelDb: -30 }), 0]), afterSilence: (s) => S.concat(S.digitalSilence(12), S.speechLike(8, { seed: s })),
    withFootsteps: (s) => S.concat(S.footsteps(14, s), S.speechLike(6, { seed: s })), slowPauses: (s) => S.speechLike(24, { seed: s, pauseMax: 2.2 })
  };
  for (const [name, make] of Object.entries(makers)) each(make, (r, seed) => {
    const d = decideAsr(r), tag = name + ' seed ' + seed + ' ' + r.overall + ' ' + JSON.stringify(r.shares);
    assert.equal(d.runAsr, true, 'must never skip real speech-like sound: ' + tag);
    const partial = name === 'afterSilence' || name === 'withFootsteps';      // short speech inside long silence / footsteps: the label may be weak, the recogniser must still run
    if (!partial) { assert.ok(r.speechLikeSeconds >= 3 || r.speechSeconds >= 3, tag + ' speech-like seconds ' + r.speechLikeSeconds); assert.ok(!['silence', 'ambient'].includes(r.overall), tag); }
  });
  // the clearest cases are labelled speech/mixed
  for (const make of [(s) => S.speechLike(20, { seed: s, f0: 120 }), (s) => S.speechLike(20, { seed: s, f0: 210, sylHz: 5 })]) each(make, (r, seed) => assert.ok(['speech', 'mixed'].includes(r.overall), seed + ' ' + r.overall));
});

test('KNOWN WEAKNESS: speech buried in wind can be labelled "music" (tonal harmonics, no pauses visible) — but the recogniser still runs, which is what matters for the gate', () => {
  const labels = new Set();
  each((s) => S.mix([S.speechLike(20, { seed: s, levelDb: -28 }), 0], [S.wind(20, s + 9, -30), 0]), (r, seed) => { labels.add(r.overall); assert.equal(decideAsr(r).runAsr, true, 'seed ' + seed + ' ' + r.overall); assert.ok(!['silence', 'ambient'].includes(r.overall)); });
  console.log('speech-in-wind labels over 8 seeds:', [...labels].join(', '));
});

test('speech then silence: speech seconds are reported, the recogniser runs', () => {
  each((s) => S.concat(S.speechLike(8, { seed: s }), S.digitalSilence(12)), (r) => { assert.ok(r.shares.silence >= 0.4); assert.equal(decideAsr(r).runAsr, true); assert.ok(r.speechLikeSeconds >= 3); });
});

test('forcing recognition on always runs it, and says that it was forced', () => {
  const r = classifyAudio(S.wind(20, 1, -35)), d = decideAsr(r, { force: true });
  assert.equal(d.runAsr, true); assert.match(d.reason, /forced/i);
});

test('the report line states the class, the confidence, whether it is a measurement or a heuristic, and the evidence', () => {
  const r = classifyAudio(S.wind(20, 1, -35)), line = soundLine(r, decideAsr(r));
  assert.match(line, /ambient noise/); assert.match(line, /medium confidence \(heuristic\)/); assert.match(line, /skipped/i);
  const q = classifyAudio(S.digitalSilence(10)); assert.match(soundLine(q, decideAsr(q)), /silence — high confidence \(measured level\)/);
  assert.match(r.caveat, /synthetic|not validated/i);
});

test('very short / empty audio: no classification is invented, recogniser is NOT skipped', () => {
  for (const x of [new Float32Array(0), S.white(0.5, 1, -30)]) { const r = classifyAudio(x); assert.equal(r.overall, 'unclear'); assert.equal(r.confidence, 'low'); assert.equal(decideAsr(r).runAsr, true); }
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
