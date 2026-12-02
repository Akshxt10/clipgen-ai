// Picture activity as extra evidence. FIXTURE words/audio/activity (labelled as such): these prove the combination rules.
// The measurement itself (real browser, known motion) is tested in scenes.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeVideo, normalizeSettings } from '../analyze.js';
import { loudnessFromPcm } from '../loudness.js';

const RATE = 16000;
function pcmOf(seconds, spans) {
  const pcm = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < pcm.length; i++) pcm[i] = 0.002 * Math.sin(i * 0.05);
  for (const [a, b, amp] of spans) for (let i = Math.round(a * RATE); i < Math.min(pcm.length, Math.round(b * RATE)); i++) pcm[i] += amp * Math.sin(i * 0.3) * (0.8 + 0.2 * Math.sin(i * 0.0011));
  return pcm;
}
function say(text, s, per = 0.4) { let t = s; return text.split(' ').map((w) => { const x = { w, s: +t.toFixed(2), e: +(t + per - 0.04).toFixed(2) }; t += per; return x; }); }
// activity series as scenes.js would give it: one point per 0.5 s, a = share of changed pixels
const act = (dur, f, o = {}) => ({ ran: true, status: 'ok', cuts: o.cuts || [], shifts: o.shifts || [], activity: Array.from({ length: Math.round(dur / 0.5) - 1 }, (_, i) => { const t = 0.75 + i * 0.5; return { t, a: f(t, i) }; }) });
const calm = (i) => 0.04 + 0.012 * Math.sin(i * 1.7);
const burst = (a, b, level = 0.22) => (t, i) => (t >= a && t <= b ? level + 0.02 * Math.sin(i) : calm(i));
const S = (dur, o) => normalizeSettings(Object.assign({ numClips: 3, minDuration: 8, maxDuration: 20, intensity: 'balanced' }, o), dur);
const run = (words, spans, dur, visual, o) => analyzeVideo({ words, loudness: loudnessFromPcm(pcmOf(dur, spans), RATE), scenes: [], visual, duration: dur, settings: S(dur, o) });
const all = (r) => r.clips.concat(r.weak);

const FILL = 'We walked to the shop and bought some bread. Then we went home and put the bread away. After that we sat down and read for a while.';
const NARR = 'He walks slowly through the long grass. Suddenly he stops and listens carefully. Then he comes around the screen of bushes and waits.';
// a second, different narrated passage (identical repeated passages are de-duplicated by the analyser)
const NARR2 = 'Suddenly a voice calls out his name, and he stops. He was afraid, but he turned around and walked slowly toward the old gate.';
const narrated = say(FILL, 1).concat(say(NARR, 22), say(FILL, 45));       // narration at 22–32 s, steady loudness everywhere
const DUR = 70, STEADY = [[1, 70, 0.1]];

test('baseline: with no picture information the narrated passage is only a weaker candidate, never strong', () => {
  const r = run(narrated, STEADY, DUR, null);
  assert.equal(r.clips.length, 0); assert.ok(r.weak.some((c) => c.start > 20 && c.end < 34), JSON.stringify(r.weak.map((c) => [c.start, c.end])));
  assert.equal(r.stats.evidence.visual.used, false); assert.match(r.stats.evidence.visual.reason, /not available/);
});
test('visually active but steady narration: the same passage becomes strong when the picture is clearly busier than usual at that moment', () => {
  const base = run(narrated, STEADY, DUR, null), r = run(narrated, STEADY, DUR, act(DUR, burst(22, 36)));
  assert.equal(r.clips.length, 1, JSON.stringify(r.clips.map((c) => [c.start, c.end, c.score])));
  const c = r.clips[0]; assert.ok(c.start >= 20 && c.end <= 34 && c.tier === 'strong');
  assert.ok(c.score > base.weak[0].score + 8, 'the picture raised the score: ' + base.weak[0].score + ' → ' + c.score);
  assert.ok(c.categories.includes('Active picture') && !c.categories.includes('Energetic'), 'steady loudness is not called Energetic: ' + c.categories);
  const why = c.reasons.find((x) => /picture changes more than/.test(x));
  assert.ok(why && /pixel changes only/.test(why) && /nothing in the image is recognised/.test(why), 'honest wording: ' + why);
  assert.ok(r.stats.evidence.visual.used);
});
test('conservative: constant busy picture, a single flash, or activity somewhere else do not help', () => {
  const base = run(narrated, STEADY, DUR, null);
  for (const [name, v] of [
    ['uniformly busy (continuous camera movement / busy game)', act(DUR, (t, i) => 0.2 + 0.02 * Math.sin(i))],
    ['one flash inside the passage', act(DUR, (t, i) => (Math.abs(t - 27) < 0.3 ? 0.7 : calm(i)))],
    ['busy only during the first filler talk', act(DUR, burst(2, 18))],
    ['busy only during the last filler talk', act(DUR, burst(46, 62))]
  ]) {
    const r = run(narrated, STEADY, DUR, v);
    assert.equal(r.clips.length, 0, name + ' → ' + JSON.stringify(r.clips.map((c) => [c.start, c.end])));
    const w = r.weak.find((c) => c.start > 20 && c.end < 34); assert.ok(w && Math.abs(w.score - base.weak[0].score) < 2, name + ' must not change the narrated passage: ' + (w && w.score));
  }
});
test('static video with loud but boring speech: no clips, and the picture is reported as not usable (not as "nothing happened")', () => {
  const words = say(FILL + ' ' + FILL, 1);
  const r = run(words, [[1, 28, 0.6]], 30, act(30, () => 0.0005), { minDuration: 8, maxDuration: 20 });
  assert.equal(r.clips.length, 0);
  assert.equal(r.stats.evidence.visual.used, false); assert.match(r.stats.evidence.visual.reason, /almost static/);
  assert.ok(r.stats.why.some((x) => /Picture activity was not used: the picture is almost static/.test(x)), r.stats.why.join(' | '));
});
test('picture activity never creates a clip from boring speech, with or without a transcript match', () => {
  const words = say(FILL + ' ' + FILL, 1);
  const r = run(words, [[1, 28, 0.2]], 30, act(30, burst(10, 18, 0.4)), { minDuration: 8, maxDuration: 20 });
  assert.equal(r.clips.length, 0, 'a busy picture + boring talk is not a highlight');
  assert.ok(r.stats.why.some((x) => /visually busier than usual.*cannot make a strong highlight/.test(x)), r.stats.why.join(' | '));
});
test('no transcript: picture activity can only give a loudness/activity GUESS, tagged as such', () => {
  const r = run([], [[2, 12, 0.3], [30, 40, 0.3]], 45, act(45, burst(30, 40)), { minDuration: 6, maxDuration: 15 });
  assert.ok(r.clips.every((c) => c.tier === 'loudness-only'), JSON.stringify(r.clips.map((c) => c.tier)));
  assert.ok(r.clips.every((c) => c.reasons.some((x) => /no transcript/i.test(x))));
});
test('intro / sign-off lines stay filtered even when the picture is busy during them', () => {
  const words = say('So today I am going to talk about the garden and what happens there.', 2).concat(say(NARR, 22), say('Okay that is all for today. Thank you for watching, bye.', 50));
  const r = run(words, STEADY, 62, act(62, (t, i) => ((t >= 2 && t <= 10) || t >= 49 ? 0.25 : calm(i))), { minDuration: 6, maxDuration: 20 });
  for (const c of all(r)) assert.ok(!/today I am going to|thank you for watching|bye/i.test(c.transcript), 'intro/outro clipped: ' + c.transcript.slice(0, 50));
});
test('connecting-word starts stay out of the strong list even with a busy picture', () => {
  const words = say('And so then he walks slowly through the long grass, and suddenly he stops and listens carefully, then he comes around the screen of bushes and waits.', 4);
  const r = run(words, STEADY, 30, act(30, burst(4, 22)), { minDuration: 6, maxDuration: 20 });
  for (const c of r.clips) assert.ok(!/^(and|so|but|then|because)\b/i.test(c.transcript.trim()), 'strong clip starts with a connecting word: ' + c.transcript.slice(0, 30));
});
test('clip rules still hold with picture evidence: length limits, no overlaps, whole words', () => {
  const words = say(FILL, 1).concat(say(NARR, 22), say(FILL, 40), say(NARR2, 62), say(FILL, 80));
  const r = run(words, [[1, 100, 0.1]], 100, act(100, (t, i) => ((t >= 22 && t <= 36) || (t >= 62 && t <= 76) ? 0.22 : calm(i))), { numClips: 4 });
  assert.equal(r.clips.length, 2);
  for (const c of all(r)) assert.ok(c.duration >= 7.9 && c.duration <= 20.01);
  const s = all(r).sort((a, b) => a.start - b.start); for (let k = 1; k < s.length; k++) assert.ok(s[k].start >= s[k - 1].end - 1e-6, 'overlap');
});
test('picture analysis that did not run (unavailable / failed) changes nothing and says so', () => {
  const base = run(narrated, STEADY, DUR, null);
  for (const v of [{ ran: false, status: 'unavailable', activity: [{ t: 1, a: 0.9 }], cuts: [], shifts: [] }, { ran: false, status: 'failed' }]) {
    const r = run(narrated, STEADY, DUR, v);
    assert.equal(r.clips.length, 0); assert.ok(Math.abs(r.weak[0].score - base.weak[0].score) < 1);
    assert.equal(r.stats.evidence.visual.used, false);
  }
});
test('gradual changes (fades) count as scene evidence, but only for the clip they fall in and never alone', () => {
  const v = act(DUR, (t, i) => calm(i), { shifts: [26] });
  const r = run(narrated, STEADY, DUR, v);
  assert.equal(r.clips.length, 0, 'a fade alone does not make a clip');
  const w = r.weak.find((c) => c.start > 20 && c.end < 34); assert.ok(w);
  assert.ok(w.reasons.some((x) => /gradual change/.test(x)), w.reasons.join(' | '));
});

/* ---- the exact 82-word transcript from the real iPhone test (text exact, times approximated) ---- */
const REAL_TEXT = "Today I am going to start this chapter on the face of it. So let's start. Mr. Lam's garden, there is the occasional sound of bird song, ad -op, tree, living, wrestling. There is footsteps are heard as he walks slowly and tentatively through the long grass. He pauses then walks. So, again he comes around a screen of bushes so that Mr. Lam speaks to him. He is close and can end their history. That's all for today. Thank you. Bye.";
const realWords = (() => { let t = 0.4; const w = REAL_TEXT.split(/\s+/).map((x) => { const d = 0.17 + 0.012 * x.length; const o = { w: x, s: t, e: t + d }; t += d + 0.03 + (/[.!?]$/.test(x) ? 0.25 : 0); return o; }); const k = 17.4 / w[w.length - 1].e; return w.map((o) => ({ w: o.w, s: +(o.s * k).toFixed(2), e: +(o.e * k).toFixed(2) })); })();
test('the exact 82-word transcript: 90 frames, 0 cuts, steady narration → still "no strong highlights", with the picture reason stated', () => {
  assert.equal(realWords.length, 82);
  const real = (f, o) => ({ ran: true, status: 'ok', cuts: [], shifts: [], activity: Array.from({ length: 89 }, (_, i) => ({ t: 0.25 + i * 0.5, a: f(0.25 + i * 0.5, i) })) });
  const flatLoud = [[0.3, 45.5, 0.2]];
  for (const [name, v] of [['no picture data', null], ['steady gameplay-like motion', real((t, i) => 0.12 + 0.02 * Math.sin(i * 0.9))], ['static picture', real(() => 0.002)], ['random flashes', real((t, i) => (i % 17 === 5 ? 0.5 : 0.1 + 0.01 * Math.sin(i)))]]) {
    const r = run(realWords, flatLoud, 45.7, v, { minDuration: 10, maxDuration: 30 });
    assert.equal(r.clips.length, 0, name + ': ' + JSON.stringify(r.clips.map((c) => [c.start, c.end])));
    assert.ok(r.stats.why.length >= 3, name);
    for (const c of r.weak) assert.ok(c.duration < 22 && !c.categories.includes('Energetic'), name);
    if (v) assert.ok(r.stats.why.some((x) => /[Pp]icture/.test(x)), name + ': ' + r.stats.why.join(' | '));
  }
});
test('the exact 82-word transcript with one clearly busy passage in the middle: intro/sign-off and the garbled start are never clipped', () => {
  const v = act(45.7, burst(12, 30, 0.25));
  const r = run(realWords, [[0.3, 45.5, 0.2]], 45.7, v, { minDuration: 8, maxDuration: 30 });
  console.log('REAL + busy middle:', JSON.stringify(all(r).map((c) => [c.tier, c.start, c.end, c.score, c.categories])));
  for (const c of all(r)) {
    assert.ok(!/today I am going|thank you|bye|that's all/i.test(c.transcript), 'intro/outro clipped: ' + c.transcript.slice(0, 60));
    assert.ok(c.duration <= 30.01 && c.duration < 0.6 * 45.7);
    if (c.tier === 'strong') assert.ok(c.categories.some((k) => ['Story', 'Hook', 'Question', 'Surprising', 'Emotional', 'Funny', 'Informative'].includes(k)), 'strong needs speech evidence: ' + c.categories);
  }
});
