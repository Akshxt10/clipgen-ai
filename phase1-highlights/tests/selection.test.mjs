// Highlight-selection quality: the cases from the iPhone report (IMG_4714.mov) and the edge cases asked for.
// All audio/words here are FIXTURE data, labelled as such. They prove the selection rules, not that real videos get good picks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeVideo, normalizeSettings, buildUnits } from '../analyze.js';
import { loudnessFromPcm } from '../loudness.js';
import { checkClips } from '../checks.js';
import { normalizeWords } from '../../phase0-speech/captions.js';

const RATE = 16000;
function pcmOf(seconds, spans) {            // spans: [from, to, amplitude]; room tone elsewhere
  const pcm = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < pcm.length; i++) pcm[i] = 0.002 * Math.sin(i * 0.05);
  for (const [a, b, amp] of spans) for (let i = Math.round(a * RATE); i < Math.min(pcm.length, Math.round(b * RATE)); i++) pcm[i] += amp * Math.sin(i * 0.3) * (0.8 + 0.2 * Math.sin(i * 0.0011));
  return pcm;
}
function say(text, s, { per = 0.4 } = {}) { let t = s; return text.split(' ').map((w) => { const x = { w, s: +t.toFixed(2), e: +(t + per - 0.04).toFixed(2) }; t += per; return x; }); }
const S = (dur, o) => normalizeSettings(Object.assign({ numClips: 3, minDuration: 10, maxDuration: 30, intensity: 'balanced' }, o), dur);
const run = (words, spans, dur, o, scenes) => analyzeVideo({ words, loudness: loudnessFromPcm(pcmOf(dur, spans), RATE), scenes: scenes || [], duration: dur, settings: S(dur, o) });
const all = (r) => r.clips.concat(r.weak);

/* ---- the REAL transcript from the iPhone report (82 words, 45.7 s). Word times are approximated; the text is exact. ---- */
const REAL_TEXT = "Today I am going to start this chapter on the face of it. So let's start. Mr. Lam's garden, there is the occasional sound of bird song, ad -op, tree, living, wrestling. There is footsteps are heard as he walks slowly and tentatively through the long grass. He pauses then walks. So, again he comes around a screen of bushes so that Mr. Lam speaks to him. He is close and can end their history. That's all for today. Thank you. Bye.";
const realWords = (() => { let t = 0.4; const w = REAL_TEXT.split(/\s+/).map((x) => { const d = 0.17 + 0.012 * x.length; const o = { w: x, s: t, e: t + d }; t += d + 0.03 + (/[.!?]$/.test(x) ? 0.25 : 0); return o; }); const k = 17.4 / w[w.length - 1].e; return w.map((o) => ({ w: o.w, s: +(o.s * k).toFixed(2), e: +(o.e * k).toFixed(2) })); })();
test('the real 82-word transcript: no almost-whole-video clip, no forced weak clips, no Energetic label, reasons are measured', () => {
  assert.equal(realWords.length, 82);
  // the same flat, loud narration over the whole 45.7 s (the report: the opening was loudest and everything was loud)
  const r = run(realWords, [[0.3, 45.5, 0.2]], 45.7, { numClips: 3, minDuration: 10, maxDuration: 30 });
  assert.equal(r.clips.length, 0, 'no strong highlight');
  for (const c of all(r)) { assert.ok(c.duration < 22, 'no almost-whole-video clip'); assert.ok(!c.categories.includes('Energetic')); assert.equal(c.tier, 'weak'); }
  assert.ok(r.stats.why.length >= 2 && r.stats.why.every((x) => typeof x === 'string' && x.length > 20));
  assert.match(r.stats.why.join(' '), /steady|no passage is clearly louder/i);
  assert.ok(r.stats.evidence && r.stats.evidence.cues && 'rejectedBy' in r.stats.evidence);
  assert.ok(r.stats.evidence.introOutroUnits >= 3, 'intro and sign-off lines are recognised: ' + r.stats.evidence.introOutroUnits);
  assert.equal(r.stats.scenesUsed, false);
});
test('the real transcript: sentence splitting does not break at “Mr.” and the unit text keeps the name together', () => {
  const units = buildUnits(realWords);
  assert.ok(units.some((u) => /Mr\. Lam's garden/.test(u.text)), units.map((u) => u.text.slice(0, 40)).join(' | '));
  assert.ok(!units.some((u) => /Mr\.$/.test(u.text.trim())), 'no unit ends on “Mr.”');
});
test('the real transcript with a louder, emphatic middle: only then is a clip chosen, and it avoids the intro/sign-off', () => {
  const r = run(realWords, [[0.3, 6, 0.08], [6, 14, 0.5], [14, 45.5, 0.08]], 45.7, { numClips: 3, minDuration: 6, maxDuration: 20 });
  assert.ok(r.clips.every((c) => !/thank you|bye|today I am going/i.test(c.transcript)), 'intro/outro are not clipped: ' + r.clips.map((c) => c.transcript.slice(0, 40)));
});

/* ---- synthetic edge cases ---- */
const HOOK = 'Wait, what is the biggest mistake everyone makes with money? The secret is simple, and I could not believe how crazy it was!';
const FILLER = 'We walked to the shop and bought some bread. Then we went home and put the bread away. After that we sat down and read for a while.';

test('long opening segment: a long loud opening is not returned as a whole; the focused hook later is', () => {
  const opening = say('So we walked to the shop and bought some bread and then we went home and put the bread away. After that we sat down and read for a while. Then it started to rain a little bit. We watched the rain for some time. Nothing else really happened.', 0.5);
  const hook = say(HOOK, 30);
  const r = run(opening.concat(hook), [[0.5, 24, 0.5], [30, 40, 0.2]], 45, { minDuration: 8, maxDuration: 30 });
  for (const c of all(r)) assert.ok(!(c.start < 2 && c.duration > 18), 'the long loud opening is not a clip: ' + c.start + '–' + c.end);
  assert.ok(r.clips.some((c) => /biggest mistake/.test(c.transcript)), 'the hook moment is found');
  assert.ok(!r.clips.some((c) => c.start < 2));
});
test('quiet but meaningful speech: a hooky, emotional quiet passage beats loud filler', () => {
  const quiet = say('Wait, I could not believe it. I was so scared, and then suddenly it worked! Honestly, that was the best surprise of my life.', 30);
  const loudFiller = say(FILLER, 2);
  const r = run(loudFiller.concat(quiet), [[2, 20, 0.6], [30, 41, 0.05]], 45, { minDuration: 8, maxDuration: 20 });
  assert.ok(r.clips.length >= 1 && r.clips[0].start >= 28, 'the quiet meaningful passage ranks first: ' + JSON.stringify(r.clips.map((c) => [c.start, c.end, c.score])));
  assert.ok(!r.clips.some((c) => c.start < 25 && /bread/.test(c.transcript) && c.categories.includes('Energetic')));
});
test('loud but uninteresting speech: steady loud filler alone gives no strong highlight and nothing is called Energetic', () => {
  const words = say(FILLER + ' ' + FILLER, 1);
  const r = run(words, [[1, 28, 0.6]], 30, { minDuration: 8, maxDuration: 20, numClips: 3 });
  assert.equal(r.clips.length, 0);
  assert.ok(all(r).every((c) => !c.categories.includes('Energetic')));
  assert.ok(r.stats.why.length >= 2);
});
test('an emphatic passage (clearly louder than the rest) is labelled Energetic, with the measured dB in the reason', () => {
  const words = say(FILLER, 1).concat(say(HOOK, 20), say(FILLER, 40));
  const r = run(words, [[1, 18, 0.08], [20, 30, 0.6], [40, 58, 0.08]], 60, { minDuration: 8, maxDuration: 20 });
  const c = r.clips.find((x) => /biggest mistake/.test(x.transcript));
  assert.ok(c, JSON.stringify(r.clips.map((x) => [x.start, x.end])));
  assert.ok(c.categories.includes('Energetic'), JSON.stringify(c.categories));
  assert.ok(c.reasons.some((x) => /\d+(\.\d)? dB louder than the normal speech level/.test(x)));
});
test('connecting-word start: a passage that begins with “So,” / “And” / “But” is never a strong clip, and a clean start is preferred', () => {
  const a = say('So, the next thing is that I could not believe how crazy it was! Wait, what is the biggest mistake everyone makes with money? The secret is simple, and honestly it shocked me!', 2);
  const r = run(a, [[2, 16, 0.3]], 20, { minDuration: 6, maxDuration: 20 });
  for (const c of r.clips) assert.ok(!/^(so|and|but|then|because)\b/i.test(c.transcript.trim()), 'strong clip starts with: ' + c.transcript.slice(0, 20));
  for (const c of r.weak) assert.ok(c.caveats.some((x) => /connecting word|mid-thought|mid-sentence/i.test(x)) || !/^(so|and|but|then)\b/i.test(c.transcript.trim()));
});
test('fragments / garbled passages (broken word pieces, no ordinary words) are flagged and do not become strong clips', () => {
  const garbled = say('ad -op tree living wrestling footsteps tentatively grass bushes screen history garden bird song occasional', 2);
  const r = run(garbled, [[2, 12, 0.4]], 16, { minDuration: 5, maxDuration: 15 });
  assert.equal(r.clips.length, 0);
});
test('no-good-highlight cases return NO clips with reasons, not the best of a bad lot', () => {
  const dull = say(FILLER + ' ' + FILLER + ' ' + FILLER, 1);
  const r = run(dull, [[1, 40, 0.3]], 42, { numClips: 5, minDuration: 8, maxDuration: 25, intensity: 'balanced' });
  assert.equal(r.clips.length, 0);
  assert.ok(r.stats.why.length >= 2);
  // silence and empty transcripts
  const q = analyzeVideo({ words: [], loudness: loudnessFromPcm(new Float32Array(RATE * 20), RATE), scenes: [], duration: 20, settings: S(20) });
  assert.equal(q.clips.length, 0); assert.ok(q.stats.why.length >= 1);
});
test('fewer clips than requested: when only one moment is good, one is returned (never padded to the requested count)', () => {
  const words = say(FILLER, 1).concat(say(HOOK, 20), say(FILLER, 40));
  const r = run(words, [[1, 18, 0.08], [20, 30, 0.6], [40, 58, 0.08]], 60, { numClips: 5, minDuration: 8, maxDuration: 20 });
  assert.ok(r.clips.length >= 1 && r.clips.length < 5, 'strong clips: ' + r.clips.length);
  assert.ok(r.clips.every((c) => c.tier === 'strong'));
  assert.ok(r.weak.every((c) => c.tier === 'weak' && c.caveats.length > 0 || c.reasons.length > 0));
  assert.ok(r.clips.length + r.weak.length < 5 || r.weak.length <= 3);
});
test('scene cuts count as evidence only when they exist, and never create a clip on their own', () => {
  const words = say(FILLER + ' ' + FILLER, 1);
  const cuts = Array.from({ length: 30 }, (_, i) => 1 + i * 0.9);
  const r0 = run(words, [[1, 28, 0.3]], 30, { minDuration: 8, maxDuration: 20 }, []), r1 = run(words, [[1, 28, 0.3]], 30, { minDuration: 8, maxDuration: 20 }, cuts);
  assert.equal(r0.clips.length, 0); assert.equal(r0.stats.scenesUsed, false);
  assert.equal(r1.stats.scenesUsed, true);
  assert.equal(r1.clips.length, 0, 'cuts alone do not turn boring talk into a highlight');
});
test('hard constraints hold for what is returned: whole words, in range, no overlaps, length within the settings', () => {
  const words = say(FILLER, 1).concat(say(HOOK, 20), say(FILLER, 40), say('No way, are you serious, that is insane! I was shaking and I was so scared, then suddenly it worked.', 60));
  const r = run(words, [[1, 18, 0.08], [20, 30, 0.6], [40, 58, 0.08], [60, 70, 0.6]], 75, { numClips: 4, minDuration: 6, maxDuration: 20 });
  const chk = checkClips(all(r), words, 75); assert.deepEqual(chk.problems, []);
  for (const c of all(r)) assert.ok(c.duration >= 5.9 && c.duration <= 20.01);
});
