// Sound evidence from YAMNet-style SCORES (sound-evidence.js, yamnet-labels.js).
// The score matrices here are HAND-MADE STAND-INS for what YAMNet might output (tests/yamnet-fakes.mjs). They test our decision logic
// (thresholds, runs, separation of animal/environment labels). They say nothing about how real YAMNet scores real recordings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyseScores, mergeSound, groupLine, SE } from '../sound-evidence.js';
import { groupLabels, parseClassMap, EXPECTED_CLASSES } from '../yamnet-labels.js';
import { classifyAudio, decideAsr, soundLine } from '../audio-class.js';
import { standInLabels, csvOf, scoresFor } from './yamnet-fakes.mjs';
import * as S from './synth.mjs';

const labels = standInLabels(), HOP = 0.48;
const run = (n, f, dur) => analyseScores({ scores: scoresFor(labels, n, f), n, labels, duration: dur ?? n * HOP + 0.48 });
const windowsOf = (spec) => spec.flatMap(([count, o]) => Array(count).fill(o));       // [[10, {Speech: .9}], [5, {}]]
const asFn = (arr) => (i) => arr[i];

test('label grouping works by NAME: speech excludes shouting/whispering/laughing/synthesizer; animal, environment, movement kept apart', () => {
  const g = groupLabels(labels), name = (grp) => g.groups[grp].map((i) => labels[i]);
  assert.ok(g.ok, g.problems.join('; '));
  for (const n of ['Speech', 'Conversation', 'Narration, monologue', 'Child speech, kid speaking', 'Male speech, man speaking']) assert.ok(name('speech').includes(n), n);
  for (const n of ['Shout', 'Whispering', 'Laughter', 'Babbling', 'Speech synthesizer']) { assert.ok(!name('speech').includes(n), n + ' must not count as speech'); assert.ok(name('otherVoice').includes(n), n); }
  for (const n of ['Growling', 'Bird', 'Dog', 'Roaring cats (lions, tigers)', 'Wild animals']) assert.ok(name('animal').includes(n), n);
  for (const n of ['Wind', 'Rain', 'Thunder', 'Wind noise (microphone)']) assert.ok(name('environment').includes(n), n);
  for (const n of ['Walk, footsteps', 'Chewing, mastication', 'Breathing']) assert.ok(name('movement').includes(n), n);
  assert.ok(name('music').includes('Music') && name('music').includes('Singing')); assert.deepEqual(name('silence'), ['Silence']);
  const flat = Object.values(g.groups).flat(); assert.equal(new Set(flat).size, flat.length, 'no class is in two groups');
});
test('a class list that is not YAMNet\'s is refused: wrong count, no "Speech", too few speech/music names', () => {
  assert.ok(!groupLabels(labels.slice(0, 100)).ok); assert.ok(!groupLabels(labels.map((n, i) => 'Class ' + i)).ok);
  assert.ok(groupLabels(labels.map((n) => (n === 'Speech' ? 'Talking' : n))).problems.some((p) => /Speech/.test(p)));
});
test('class map CSV: parsed in index order, quoted commas kept; a gap or garbage gives an empty list', () => {
  const names = parseClassMap(csvOf(labels)); assert.equal(names.length, EXPECTED_CLASSES); assert.deepEqual(names, labels); assert.ok(names.includes('Male speech, man speaking'));
  assert.deepEqual(parseClassMap('index,mid,display_name\n0,/m/a,Speech\n2,/m/b,Dog\n'), []); assert.deepEqual(parseClassMap('<html>nope</html>'), []);
});

test('consistent, strong speech over many windows → CREDIBLE, with the stretch and its seconds reported', () => {
  const r = run(40, () => ({ Speech: 0.9, 'Male speech, man speaking': 0.7 }));
  assert.equal(r.speech.verdict, 'credible'); assert.ok(r.speech.credibleSeconds >= 18 && r.speech.runs.length === 1); assert.ok(r.speech.meanInRuns >= 0.85);
});
test('an isolated blip, or a run shorter than 4 windows, is NOT credible: uncertain (so Whisper is skipped by default)', () => {
  const blip = run(40, asFn(windowsOf([[15, {}], [1, { Speech: 0.95 }], [24, {}]]))); assert.equal(blip.speech.verdict, 'uncertain'); assert.equal(blip.speech.credibleSeconds, 0);
  const short = run(40, asFn(windowsOf([[10, {}], [3, { Speech: 0.95 }], [27, {}]]))); assert.equal(short.speech.verdict, 'uncertain');
});
test('moderate scores never count as speech however long they last (below 0.5): uncertain, never credible', () => { const r = run(60, () => ({ Speech: 0.45 })); assert.equal(r.speech.verdict, 'uncertain'); assert.equal(r.speech.credibleSeconds, 0); });
test('weak mean inside a run (barely over 0.5) is not enough: needs a mean of at least 0.55', () => { const r = run(40, () => ({ Speech: 0.51 })); assert.notEqual(r.speech.verdict, 'credible'); });
test('a single dip between speech windows is bridged; two dips are not', () => {
  const ok = run(40, asFn(windowsOf([[6, { Speech: 0.9 }], [1, { Speech: 0.35 }], [6, { Speech: 0.9 }], [27, {}]]))); assert.equal(ok.speech.verdict, 'credible'); assert.equal(ok.speech.runs.length, 1);
  const bad = run(40, asFn(windowsOf([[3, { Speech: 0.9 }], [2, { Speech: 0.35 }], [3, { Speech: 0.9 }], [32, {}]]))); assert.notEqual(bad.speech.verdict, 'credible');
});
test('share rule: 4 s of speech in a 120 s clip is NOT credible; 12 s in a 200 s clip is (≥ 10 s)', () => {
  assert.notEqual(run(250, asFn(windowsOf([[10, { Speech: 0.9 }], [240, {}]])), 120).speech.verdict, 'credible');
  assert.equal(run(417, asFn(windowsOf([[30, { Speech: 0.9 }], [387, {}]])), 200).speech.verdict, 'credible');
});
test('singing / music with some speech score is not dialogue: speech must not be beaten by music', () => {
  const r = run(40, () => ({ Music: 0.9, Singing: 0.85, Speech: 0.6 })); assert.notEqual(r.speech.verdict, 'credible'); assert.equal(r.speech.speechWindowSeconds, 0);
});
test('ANIMAL + ENVIRONMENT sound (bear-like growl, wind, footsteps, chewing): verdict "none", the labels are reported SEPARATELY and never as speech', () => {
  const r = run(46, () => ({ Growling: 0.7, 'Wild animals': 0.5, Wind: 0.6, 'Walk, footsteps': 0.45, 'Chewing, mastication': 0.35 }), 22);
  assert.equal(r.speech.verdict, 'none'); assert.equal(r.speech.credibleSeconds, 0);
  assert.ok(r.report.animal.top.some((x) => x.label === 'Growling' && x.seconds > 20)); assert.ok(r.report.environment.top.some((x) => x.label === 'Wind')); assert.ok(r.report.movement.top.some((x) => x.label === 'Walk, footsteps'));
  assert.equal(r.report.speech.top.length, 0); assert.match(groupLine('animal', r.report.animal), /Growling \(\d/);
});
test('speech-ish scores that are inconsistent or low across a clip with animal noise stay "uncertain" and are not hidden', () => {
  const r = run(46, asFn(Array.from({ length: 46 }, (_, i) => (i % 9 === 0 ? { Speech: 0.7, Growling: 0.6 } : { Growling: 0.6 })))); assert.equal(r.speech.verdict, 'uncertain'); assert.ok(r.speech.reason.length > 40);
});
test('too little audio for even one patch → uncertain with an explanation', () => { const r = run(0, () => ({}), 0.5); assert.equal(r.speech.verdict, 'uncertain'); assert.match(r.speech.reason, /too short/i); });

test('mergeSound: credible speech → overall speech; Whisper allowed by decideAsr; evidence names the speech verdict', () => {
  const dsp = classifyAudio(S.speechLike(20, { seed: 2 })), ev = run(40, () => ({ Speech: 0.9 }), 20), m = mergeSound(dsp, ev);
  assert.equal(m.overall, 'speech'); assert.equal(m.speech.verdict, 'credible'); assert.equal(decideAsr(m).runAsr, true); assert.match(m.evidence[0], /YAMNet.*credible/); assert.match(m.method, /yamnet/);
  assert.ok(m.speechSeconds >= 18); assert.match(m.caveat, /evidence, not truth/); assert.match(m.caveat, /NOT validated/);
});
test('mergeSound: animal/environment audio → "ambient", Whisper SKIPPED, animal labels shown in the evidence as "not used as speech evidence"', () => {
  const dsp = classifyAudio(S.footsteps(22, 3)), ev = run(46, () => ({ Growling: 0.7, Wind: 0.6 }), 22), m = mergeSound(dsp, ev), d = decideAsr(m);
  assert.equal(m.overall, 'ambient'); assert.equal(d.runAsr, false); assert.equal(d.credibleSpeech, 'no');
  assert.ok(m.evidence.some((e) => /animal sounds: Growling/.test(e) && /not used as speech evidence/.test(e))); assert.match(soundLine(m, d), /skipped/i);
});
test('mergeSound: uncertain speech evidence → "unclear" and Whisper is SKIPPED by default, runs when forced (force keeps working)', () => {
  const dsp = classifyAudio(S.wind(20, 1, -35)), ev = run(40, asFn(windowsOf([[5, { Speech: 0.8 }], [35, {}]])), 20), m = mergeSound(dsp, ev);
  assert.equal(m.overall, 'unclear'); assert.equal(decideAsr(m).runAsr, false); assert.equal(decideAsr(m).credibleSpeech, 'unclear'); const f = decideAsr(m, { force: true }); assert.equal(f.runAsr, true); assert.equal(f.forced, true); assert.match(f.reason, /forced/);
});
test('mergeSound: music → overall "music", skipped; speech with music underneath (credible + lots of music) → "mixed"', () => {
  const dsp = classifyAudio(S.musicLike(20, { seed: 1 }));
  assert.equal(mergeSound(dsp, run(40, () => ({ Music: 0.9, Guitar: 0.7 }), 20)).overall, 'music'); assert.equal(decideAsr(mergeSound(dsp, run(40, () => ({ Music: 0.9 }), 20))).runAsr, false);
  const mixed = mergeSound(dsp, run(40, () => ({ Speech: 0.95, Music: 0.6 }), 20)); assert.equal(mixed.speech.verdict, 'credible'); assert.equal(mixed.overall, 'mixed');
});
test('mergeSound: a practically silent recording is "silence" (direct level measurement, high confidence) whatever the model says', () => {
  const dsp = classifyAudio(S.white(20, 1, -80)), m = mergeSound(dsp, run(40, () => ({ Speech: 0.9 }), 20)); assert.equal(m.overall, 'silence'); assert.equal(m.confidence, 'high');
});
test('mergeSound keeps the plain signal check beside the model result (so the two can be compared) and never reports high confidence for a model verdict', () => {
  const m = mergeSound(classifyAudio(S.footsteps(22, 3)), run(46, () => ({ Wind: 0.6 }), 22)); assert.ok(m.dsp && m.dsp.method === 'dsp-v2' && m.dsp.speech && m.dsp.features); assert.notEqual(m.confidence, 'high');
});
test('class-name problems travel with the result (shown in the caveat)', () => {
  const bad = labels.map((n) => (n === 'Speech' ? 'Talking' : n)), ev = analyseScores({ scores: scoresFor(labels, 10, () => ({})), n: 10, labels: bad, duration: 5 }), m = mergeSound(classifyAudio(S.wind(10, 1, -35)), ev); assert.match(m.caveat, /Class-name problems/);
});
test('the thresholds are the documented ones (changing them is a deliberate act)', () => { assert.deepEqual([SE.windowScore, SE.runMinWindows, SE.credibleMinSeconds, SE.credibleMinShare, SE.credibleLongSeconds, SE.runMeanMin], [0.5, 4, 3, 0.1, 10, 0.55]); });
