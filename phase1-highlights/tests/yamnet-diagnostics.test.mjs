// Diagnostics for the sound model (yamnet-diagnostics.js).
// The score matrices are HAND-MADE STAND-INS (tests/yamnet-fakes.mjs), the audio is a synthetic sine. These tests check that the diagnostic OUTPUT
// is correct and READ-ONLY. They say nothing about what the real YAMNet returns for real recordings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDiagnostics, diagSummaryLines, diagDetailText, topK, rmsDbfs, checksumF32, statsOf, FOCUS, DIAG } from '../yamnet-diagnostics.js';
import { analyseScores, mergeSound } from '../sound-evidence.js';
import { classifyAudio } from '../audio-class.js';
import { logMel, patchCount, YF } from '../yamnet-frontend.js';
import { standInLabels, scoresFor } from './yamnet-fakes.mjs';

const labels = standInLabels(), C = labels.length, RATE = 16000;
const sine = (sec, amp = 0.5, hz = 300) => { const p = new Float32Array(Math.round(sec * RATE)); for (let i = 0; i < p.length; i++) p[i] = amp * Math.sin(2 * Math.PI * hz * i / RATE); return p; };
const idxOf = (name) => labels.indexOf(name);
function setup(sec, f) {
  const pcm = sine(sec), { mel, frames } = logMel(pcm), n = patchCount(frames), scores = scoresFor(labels, n, f);
  return { pcm, mel, frames, n, scores };
}

test('topK: best first, ties go to the lower index, non-finite values skipped, never more than k', () => {
  const s = new Float32Array([0.1, 0.9, 0.9, NaN, 0.5, Infinity, -Infinity, 0.7, 0.2, 0.3, 0.4, 0.6]);
  assert.deepEqual(topK(s, 0, 12, 3).map((x) => x[0]), [1, 2, 7]);
  assert.equal(topK(s, 0, 12, 10).length, 9, '12 values, 3 of them not finite → 9 predictions, never more than k');
  assert.equal(topK(s, 0, 12, 2).length, 2);
  assert.deepEqual(topK(new Float32Array([NaN, NaN]), 0, 2, 10), [], 'all invalid → empty, no crash');
  assert.deepEqual(topK(new Float32Array([0.2, 0.8, 0.5, 0.6]), 2, 2, 5).map((x) => x[0]), [1, 0], 'offset: columns counted from the window start');
});
test('rmsDbfs: a 0.5-amplitude sine is -9.0 dBFS, silence is the floor, non-finite samples are skipped', () => {
  const p = sine(1, 0.5); assert.ok(Math.abs(rmsDbfs(p, 0, p.length) - (-9.0)) < 0.1, String(rmsDbfs(p, 0, p.length)));
  assert.equal(rmsDbfs(new Float32Array(1000), 0, 1000), DIAG.floorDb);
  const q = new Float32Array([0.5, NaN, 0.5, Infinity]); assert.ok(Math.abs(rmsDbfs(q, 0, 4) - (-6.0)) < 0.1);
  assert.equal(rmsDbfs(new Float32Array(10), 20, 30), DIAG.floorDb, 'window outside the audio → floor, no crash');
});
test('checksum is stable, changes with one bit of difference, and stats ignore non-finite values but count them', () => {
  const a = new Float32Array([1, 2, 3, 4]), b = new Float32Array([1, 2, 3, 4]), c = new Float32Array([1, 2, 3, 4.0000005]);
  assert.equal(checksumF32(a), checksumF32(b)); assert.notEqual(checksumF32(a), checksumF32(c)); assert.match(checksumF32(a), /^[0-9a-f]{8}$/);
  assert.equal(checksumF32(a.subarray(1, 3)), checksumF32(new Float32Array([2, 3])), 'a view is hashed by its own bytes, not the whole buffer');
  assert.deepEqual(statsOf(new Float32Array([1, 3, NaN, Infinity])), { count: 4, min: 1, max: 3, mean: 2, nonFinite: 2 });
});

test('buildDiagnostics: exact sample count, window count, top-10 with index + official name + raw score, per window', () => {
  const { pcm, mel, frames, n, scores } = setup(10, (i) => ({ Speech: 0.9, Conversation: 0.55, Growling: i === 3 ? 0.8 : 0.1, Music: 0.05 }));
  const ev = analyseScores({ scores, n, labels, duration: pcm.length / RATE });
  const d = buildDiagnostics({ scores, n, labels, pcm, rate: RATE, mel, frames, groupWindows: ev.windows });
  assert.ok(d.ok, JSON.stringify(d.problems)); assert.deepEqual(d.problems, []);
  assert.equal(d.input.sampleCount, 160000); assert.equal(d.input.seconds, 10); assert.equal(d.input.windows, n); assert.equal(d.input.expectedWindows, n); assert.equal(d.windows.length, n);
  assert.equal(d.input.mel.frames, frames); assert.equal(d.input.mel.values, frames * 64);
  const w = d.windows[0]; assert.equal(w.top.length, 10);
  assert.deepEqual(w.top.slice(0, 3).map((x) => [x.index, x.name, x.score]), [[idxOf('Speech'), 'Speech', 0.9], [idxOf('Conversation'), 'Conversation', 0.55], [idxOf('Growling'), 'Growling', 0.1]]);
  for (const x of w.top) assert.equal(x.name, labels[x.index], 'the name printed is the class-map name at that index');
  assert.equal(d.windows[3].top[0].name, 'Speech'); assert.equal(d.windows[3].top[1].name, 'Growling'); assert.equal(d.windows[3].top[1].score, 0.8);
  assert.ok(d.windows.every((x, k) => x.i === k && x.rmsDbfs !== null && x.rmsDbfs > -12 && x.rmsDbfs < -6), 'a 0.5 sine is about -9 dBFS in every window');
  assert.equal(d.windows[0].gate.speech, 0.9, 'the group score the gate used is shown next to it');
});
test('buildDiagnostics: individual speech classes and the animal / growl / roar / other-voice / body classes appear with their real index', () => {
  const { pcm, mel, frames, n, scores } = setup(8, () => ({ Speech: 0.88, 'Child speech, kid speaking': 0.2, 'Narration, monologue': 0.4, Growling: 0.3, 'Roaring cats (lions, tigers)': 0.15, Shout: 0.25, Breathing: 0.12, 'Chewing, mastication': 0.07, Wind: 0.35, Silence: 0.01 }));
  const d = buildDiagnostics({ scores, n, labels, pcm, rate: RATE, mel, frames });
  const col = (name) => d.focus.findIndex((f) => f.name === name), v = (name) => d.windows[1].focus[col(name)];
  assert.equal(v('Speech'), 0.88); assert.equal(v('Child speech, kid speaking'), 0.2); assert.equal(v('Narration, monologue'), 0.4);
  assert.equal(v('Growling'), 0.3); assert.equal(v('Roaring cats (lions, tigers)'), 0.15); assert.equal(v('Shout'), 0.25); assert.equal(v('Breathing'), 0.12); assert.equal(v('Chewing, mastication'), 0.07); assert.equal(v('Wind'), 0.35);
  for (const f of d.focus) assert.equal(f.name, labels[f.index]);
  const sp = d.summary.speechClasses.find((x) => x.name === 'Speech'); assert.equal(sp.mean, 0.88); assert.equal(sp.max, 0.88); assert.equal(sp.windowsAtLeast05, n);
  assert.deepEqual(d.summary.top1.slice(0, 1).map((x) => x.name), ['Speech']); assert.equal(d.summary.top1[0].windows, n);
  assert.ok(d.summary.focusNotFound.includes('Female speech') === false, 'stand-in labels contain Female speech');
  assert.ok(d.summary.focusNotFound.includes('Sniff'), 'names absent from the class list are listed, not invented');
  assert.ok(d.summary.highestMean[0].name === 'Speech' && d.summary.highestMean[0].mean === 0.88);
});
test('loudness of the windows the gate counted as speech is reported separately from the others', () => {
  const pcm = new Float32Array(10 * RATE); pcm.set(sine(5, 0.5), 0); pcm.set(sine(5, 0.005), 5 * RATE);       // loud first half, very quiet second half
  const { mel, frames } = logMel(pcm), n = patchCount(frames), scores = scoresFor(labels, n, (i) => (i < 8 ? { Speech: 0.9 } : { Speech: 0.9 }));
  const ev = analyseScores({ scores, n, labels, duration: 10 }); const d = buildDiagnostics({ scores, n, labels, pcm, rate: RATE, mel, frames, groupWindows: ev.windows });
  assert.ok(d.summary.rms.max > -12 && d.summary.rms.min < -45, JSON.stringify(d.summary.rms));
  assert.equal(d.summary.rms.speechGateWindows.n, n); assert.equal(d.summary.rms.otherWindows.n, 0);
});
test('log-mel stats and checksum equal an independent computation; the first patch is the first 96 frames', () => {
  const { pcm, mel, frames, n, scores } = setup(5, () => ({ Speech: 0.5 }));
  const d = buildDiagnostics({ scores, n, labels, pcm, rate: RATE, mel, frames });
  let mn = Infinity, mx = -Infinity, s = 0; for (const x of mel) { if (x < mn) mn = x; if (x > mx) mx = x; s += x; }
  assert.equal(d.input.mel.min, Math.round(mn * 1e4) / 1e4); assert.equal(d.input.mel.max, Math.round(mx * 1e4) / 1e4); assert.equal(d.input.mel.mean, Math.round(s / mel.length * 1e4) / 1e4);
  assert.equal(d.input.mel.checksum, checksumF32(mel)); assert.equal(d.input.mel.firstPatch.checksum, checksumF32(mel.slice(0, 96 * 64)));
  assert.equal(d.input.mel.lastPatch.checksum, checksumF32(mel.slice((n - 1) * 48 * 64, (n - 1) * 48 * 64 + 96 * 64)));
  const again = buildDiagnostics({ scores, n, labels, pcm, rate: RATE, mel, frames }); assert.equal(again.input.mel.checksum, d.input.mel.checksum, 'same input → same checksum');
});
test('unused tail and expected window count are reported (audio length not a whole number of windows)', () => {
  const pcm = sine(10.3), { mel, frames } = logMel(pcm), n = patchCount(frames), scores = scoresFor(labels, n, () => ({}));
  const d = buildDiagnostics({ scores, n, labels, pcm, rate: RATE, mel, frames });
  assert.equal(d.input.sampleCount, Math.round(10.3 * RATE)); assert.ok(d.input.unusedTailSeconds >= 0 && d.input.unusedTailSeconds < 0.5, String(d.input.unusedTailSeconds));
  assert.ok(Math.abs(d.input.windowsCoverSeconds + d.input.unusedTailSeconds - 10.3) < 0.01);
  const wrong = buildDiagnostics({ scores: scoresFor(labels, n - 2, () => ({})), n: n - 2, labels, pcm, rate: RATE, mel, frames });
  assert.ok(wrong.problems.some((p) => /differs from the \d+ expected/.test(p)), 'a window count that does not fit the audio is flagged');
});

test('MISSING labels: no labels, too few labels, empty names → still ok, names say "(no name for class N)", a problem is recorded', () => {
  const { pcm, mel, frames, n, scores } = setup(5, () => ({ Speech: 0.9 }));
  const none = buildDiagnostics({ scores, n, labels: undefined, pcm, rate: RATE, mel, frames });
  assert.ok(none.ok); assert.ok(none.problems.some((p) => /no class names/.test(p))); assert.match(none.windows[0].top[0].name, /^\(no name for class \d+\)$/); assert.equal(none.focus.length, 0); assert.ok(none.summary.focusNotFound.length > 10);
  const few = buildDiagnostics({ scores, n, labels: labels.slice(0, 100), pcm, rate: RATE, mel, frames });
  assert.ok(few.ok); assert.ok(few.problems.some((p) => /class-name count 100 does not match the score columns \(521\)/.test(p)));
  const holes = labels.slice(); holes[idxOf('Speech')] = ''; holes[3] = null;
  const h = buildDiagnostics({ scores, n, labels: holes, pcm, rate: RATE, mel, frames });
  assert.ok(h.ok); assert.ok(h.problems.some((p) => /class name\(s\) empty or missing/.test(p))); assert.equal(h.windows[0].top[0].name, '(no name for class ' + idxOf('Speech') + ')');
  assert.ok(h.summary.focusNotFound.includes('Speech'), 'a class whose name is missing cannot be matched, and that is said');
  assert.doesNotThrow(() => { diagSummaryLines(none); diagDetailText(none); diagSummaryLines(h); diagDetailText(few); });
});
test('INVALID values: NaN / Infinity / negative / above 1 scores are counted, skipped in the top-10, and never crash; bad audio and mel are flagged', () => {
  const { pcm, mel, frames, n, scores } = setup(5, () => ({ Speech: 0.9, Conversation: 0.6 }));
  const bad = scores.slice(); bad[0 * C + idxOf('Speech')] = NaN; bad[0 * C + idxOf('Dog')] = Infinity; bad[1 * C + idxOf('Cat')] = -0.5; bad[1 * C + idxOf('Bird')] = 1.7;
  const d = buildDiagnostics({ scores: bad, n, labels, pcm, rate: RATE, mel, frames });
  assert.ok(d.ok); assert.equal(d.input.nonFiniteScores, 2); assert.equal(d.input.scoresOutside01, 2);
  assert.ok(d.problems.some((p) => /2 non-finite score/.test(p)) && d.problems.some((p) => /2 score value\(s\) outside 0\.\.1/.test(p)));
  assert.ok(d.windows[0].top.every((x) => Number.isFinite(x.score)), 'invalid values never appear as predictions'); assert.equal(d.windows[0].top[0].name, 'Conversation');
  assert.equal(d.windows[1].top[0].name, 'Bird', 'a finite value above 1 is shown as it is (and flagged), not clipped');
  const badPcm = pcm.slice(); badPcm[10] = NaN; const badMel = mel.slice(); badMel[5] = Infinity;
  const d2 = buildDiagnostics({ scores, n, labels, pcm: badPcm, rate: RATE, mel: badMel, frames });
  assert.ok(d2.ok); assert.equal(d2.input.nonFiniteSamples, 1); assert.equal(d2.input.mel.nonFinite, 1); assert.ok(d2.problems.some((p) => /non-finite audio sample/.test(p)) && d2.problems.some((p) => /non-finite log-mel/.test(p)));
  assert.ok(diagDetailText(d).includes('non-finite 2') || diagDetailText(d).includes('non-finite ' + 2));
});
test('buildDiagnostics never throws: nonsense input gives { ok:false } and the report functions cope with it', () => {
  for (const arg of [undefined, null, {}, { scores: 'x', n: 3 }, { scores: new Float32Array(10), n: 0 }, { scores: new Float32Array(10), n: 3, labels }, { scores: new Float32Array(521), n: 'abc', labels }, { scores: [0.1, 0.2], n: 1, labels: ['a', 'b'] }]) {
    let d; assert.doesNotThrow(() => { d = buildDiagnostics(arg); }); assert.equal(typeof d.ok, 'boolean');
    if (!d.ok) { assert.ok(d.error); assert.match(diagSummaryLines(d)[0], /FAILED/); assert.match(diagDetailText(d), /FAILED/); }
  }
  assert.match(diagSummaryLines(null)[0], /not available/); assert.equal(diagDetailText(null), '');
  const minimal = buildDiagnostics({ scores: new Float32Array([0.2, 0.9]), n: 1, labels: ['a', 'b'] }); assert.ok(minimal.ok, 'audio, mel and gate data are optional'); assert.ok(minimal.problems.some((p) => /no audio samples/.test(p)));
});

test('READ-ONLY: the scores, audio, log-mel and labels are byte-identical afterwards, and the gate output does not change', () => {
  const { pcm, mel, frames, n, scores } = setup(12, (i) => ({ Speech: i < 9 ? 0.9 : 0.1, Growling: 0.3 }));
  const before = { s: checksumF32(scores), p: checksumF32(pcm), m: checksumF32(mel), l: JSON.stringify(labels) };
  const evA = analyseScores({ scores, n, labels, duration: 12 }), dsp = classifyAudio(pcm, RATE), mergedA = mergeSound(dsp, evA);
  const gw = JSON.stringify(evA.windows);
  buildDiagnostics({ scores, n, labels, pcm, rate: RATE, mel, frames, groupWindows: evA.windows });
  assert.deepEqual({ s: checksumF32(scores), p: checksumF32(pcm), m: checksumF32(mel), l: JSON.stringify(labels) }, before);
  assert.equal(JSON.stringify(evA.windows), gw, 'the group windows handed in are not modified');
  const evB = analyseScores({ scores, n, labels, duration: 12 }), mergedB = mergeSound(dsp, evB);
  assert.deepEqual(evB, evA, 'verdict, runs and reports are identical with and without diagnostics'); assert.deepEqual(mergedB.speech, mergedA.speech); assert.equal(mergedB.overall, mergedA.overall);
  const plain = Array.from(scores); const dPlain = buildDiagnostics({ scores: plain, n, labels, pcm, rate: RATE, mel, frames }); assert.ok(dPlain.ok, 'a plain array of scores works too'); assert.deepEqual(plain, Array.from(scores));
});

test('report: the on-page summary is short and has no per-window lists; the detail text has every window and the focus table', () => {
  const { pcm, mel, frames, n, scores } = setup(22, (i) => ({ Speech: 0.88, 'Narration, monologue': 0.3, Growling: 0.2 }));
  const ev = analyseScores({ scores, n, labels, duration: 22 }), d = buildDiagnostics({ scores, n, labels, pcm, rate: RATE, mel, frames, groupWindows: ev.windows });
  const sum = diagSummaryLines(d); assert.ok(sum.length >= 5 && sum.length <= 8, 'a handful of lines: ' + sum.length);
  assert.ok(sum.join('\n').length < 3500, 'short enough for a phone: ' + sum.join('\n').length + ' chars'); assert.ok(!/w000|TOP 10 PER WINDOW/.test(sum.join('\n')), 'no per-window list on the page');
  assert.match(sum[0], /SOUND DIAGNOSTICS \(read-only/); assert.match(sum[0], /352000 samples = 22 s/); assert.match(sum[0], /log-mel \d+×64 checksum [0-9a-f]{8}/);
  assert.match(sum.join('\n'), /DIAG TOP-1 CLASS PER WINDOW: #\d+ Speech ×\d+/); assert.match(sum.join('\n'), /DIAG SPEECH CLASSES/); assert.match(sum.join('\n'), /DIAG LOUDNESS/); assert.match(sum.join('\n'), /Copy report/);
  const det = diagDetailText(d), lines = det.split('\n');
  assert.equal(lines.filter((l) => /^w\d{3} t=/.test(l)).length, n, 'one top-10 line per window');
  assert.ok(lines.some((l) => /^w000 t=0\.48 rms=-?[\d.]+ dBFS \| #\d+ Speech 0\.880 ;/.test(l)), lines.find((l) => /^w000/.test(l)));
  const top = lines.find((l) => /^w000/.test(l)); assert.equal(top.split(' ; ').length, 10, 'ten predictions per window');
  assert.ok(lines.some((l) => /^FOCUS TABLE \(CSV\) columns: window,t,rmsDbfs,gate_speech/.test(l)));
  assert.equal(lines.filter((l) => /^\d+,\d+\.\d\d,/.test(l)).length, n, 'one CSV row per window'); assert.ok(lines.some((l) => /^LOG-MEL INPUT: frames \d+ × 64 bands/.test(l)) && lines.some((l) => /^INPUT: audio samples 352000/.test(l)));
  assert.match(det, /NOT calibrated probabilities/); assert.match(det, /END OF SOUND MODEL DIAGNOSTICS/);
  const cols = lines.find((l) => /^FOCUS TABLE/.test(l)).split('columns: ')[1].split('  (')[0].split(',').length, row = lines.find((l) => /^0,0\.48,/.test(l)).split(',').length; assert.equal(cols, row, 'CSV header and rows have the same number of columns');
});
test('report: a very long clip is capped in the detail text (and says so) but the summary still covers every window', () => {
  const n = DIAG.maxWindowLines + 50, scores = scoresFor(labels, n, () => ({ Speech: 0.7 }));
  const d = buildDiagnostics({ scores, n, labels, pcm: undefined, mel: undefined }); assert.ok(d.ok); assert.equal(d.summary.windows, n);
  const det = diagDetailText(d); assert.equal(det.split('\n').filter((l) => /^w\d{3,4} t=/.test(l)).length, DIAG.maxWindowLines); assert.match(det, new RegExp('first ' + DIAG.maxWindowLines + ' of ' + n + ' windows'));
});
test('every focus entry has a key, label and name pattern; the speech-class entries cover the classes the gate groups as speech', () => {
  for (const f of FOCUS) { assert.ok(f.key && f.label && f.re instanceof RegExp, f.label); }
  const keys = new Set(FOCUS.map((f) => f.key)); for (const k of ['speech', 'otherVoice', 'animal', 'body', 'ambient']) assert.ok(keys.has(k), k);
  for (const must of ['Speech', 'Child speech', 'Conversation', 'Narration', 'Growling', 'Roar', 'Roaring cats', 'Breathing', 'Chewing']) assert.ok(FOCUS.some((f) => f.label === must), must);
  assert.ok(YF.patchHopSec === 0.48);
});
