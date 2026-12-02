// "Best coherent segments": the fallback tier shown when nothing is a strong highlight.
// The REAL transcript text from the iPhone report (IMG_4714.mov, 83 words by the page's count, 82 by ours) is the regression fixture.
// Word TIMES are generated (slow narration with pauses, ~45 s) — the real device timings were not saved — and nothing below hardcodes expected timestamps:
// every assertion is a property of the result (what it contains, what it never contains, how it is labelled).
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeVideo, normalizeSettings } from '../analyze.js';
import { loudnessFromPcm } from '../loudness.js';
import { checkClips } from '../checks.js';

const RATE = 16000;
const REAL_TEXT = "Today I am going to start this chapter on the face of it. So let's start. Mr. Lam's garden, there is the occasional sound of bird song, ad -op, tree, living, wrestling. There is footsteps are heard as he walks slowly and tentatively through the long grass. He pauses then walks. So, again he comes around a screen of bushes so that Mr. Lam speaks to him. He is close and can end their history. That's all for today. Thank you. Bye.";

// slow narration: per-word time grows with word length, a pause after each sentence; scaled to fill `total` seconds
function narrate(text, { total = 44.8, pause = 1.5, start = 0.5 } = {}) {
  let t = start; const ws = [];
  for (const x of text.split(/\s+/)) { const d = 0.28 + 0.03 * x.length; ws.push({ w: x, s: t, e: t + d }); t += d + 0.08; if (/[.!?]$/.test(x) && !/^(Mr|Dr)\.$/.test(x)) t += pause; }
  const k = (total - start) / (ws[ws.length - 1].e - start);
  return ws.map((o) => ({ w: o.w, s: +(start + (o.s - start) * k).toFixed(2), e: +(start + (o.e - start) * k).toFixed(2) }));
}
function pcmFor(words, dur, amp = 0.2, shape = () => 1) {          // steady-level speech over the word spans, room tone elsewhere
  const pcm = new Float32Array(Math.round(dur * RATE));
  for (let i = 0; i < pcm.length; i++) pcm[i] = 0.002 * Math.sin(i * 0.05);
  for (const w of words) for (let i = Math.round(w.s * RATE); i < Math.min(pcm.length, Math.round(w.e * RATE)); i++) pcm[i] += amp * shape(w.s) * Math.sin(i * 0.3);
  return pcm;
}
const settings = (dur, o) => normalizeSettings(Object.assign({ numClips: 3, minDuration: 10, maxDuration: 30, intensity: 'balanced' }, o), dur);
const run = (words, dur, o = {}, amp, shape, asr) => analyzeVideo({ words, loudness: loudnessFromPcm(pcmFor(words, dur, amp, shape), RATE), scenes: [], duration: dur, settings: settings(dur, o), asr });
const DUR = 45.7;
const realWords = narrate(REAL_TEXT);
const textOf = (c) => c.transcript.replace(/\s+/g, ' ');

test('fixture sanity: the real transcript, ~45 s of slow narration, no strong highlight', () => {
  assert.equal(realWords.length, 82);
  const r = run(realWords, DUR);
  assert.equal(r.clips.length, 0, 'no strong highlight (the delivery is flat and the wording has no cues)');
  assert.ok(r.stats.why.length >= 2);
});

test('real transcript: the intro, the sign-off and the whole video are never offered', () => {
  for (const o of [{}, { minDuration: 20, maxDuration: 45.7 }, { minDuration: 15, maxDuration: 60 }, { minDuration: 5, maxDuration: 12 }, { intensity: 'aggressive' }, { intensity: 'conservative' }, { numClips: 8 }]) {
    const r = run(realWords, DUR, o);
    for (const c of r.coherent) {
      const t = textOf(c), tag = JSON.stringify(o) + ' ' + t.slice(0, 40);
      assert.ok(!/Today I am going to/i.test(t), 'opening: ' + tag);
      assert.ok(!/let's start/i.test(t), 'intro line: ' + tag);
      assert.ok(!/thank you|bye|that's all for today/i.test(t), 'sign-off: ' + tag);
      assert.ok(c.duration < 0.7 * DUR + 0.5, 'never nearly the whole video: ' + c.duration);
      assert.ok(!(c.start < 3 && c.end > DUR - 5), 'never spans the video');
      assert.ok(!/^(so|and|but|then|because|which|or|also)\b/i.test(t), 'never starts on a connecting word: ' + tag);
      assert.ok(!/^(he|she|they|it|him|her|them|this|that)\b/i.test(t), 'never starts on a pronoun that points back: ' + tag);
      assert.match(t, /[.!?]$/, 'ends on a full stop: ' + tag);
    }
  }
});

test('real transcript: a complete middle passage is offered, as a LOW-confidence coherent segment (small speech model, garbled neighbour)', () => {
  const r = run(realWords, DUR, {}, 0.2, undefined, { model: 'tiny.en' });
  assert.equal(r.clips.length, 0);
  assert.ok(r.coherent.length >= 1, 'a coherent segment exists: ' + JSON.stringify(r.stats.coherentWhy));
  const c = r.coherent[0];
  assert.equal(c.tier, 'coherent');
  assert.equal(c.confidence, 'low', 'tiny.en → low confidence');
  assert.ok(c.caveats.some((x) => /smaller, faster speech model/i.test(x)), JSON.stringify(c.caveats));
  assert.ok(c.caveats.some((x) => /not a highlight/i.test(x)), 'honest label');
  assert.ok(/footsteps|walks|grass|bushes|speaks/.test(c.transcript), 'it is the narrated middle: ' + c.transcript.slice(0, 60));
  assert.ok(c.reasons.length >= 2 && c.reasons.every((x) => typeof x === 'string' && x.length > 12));
  assert.ok(c.categories.length >= 1);
  assert.deepEqual(checkClips(r.coherent, realWords, DUR).problems, []);
});

test('confidence is never "high", and a clean transcript with no small-model flag can reach only "medium"', () => {
  const r = run(realWords, DUR);
  for (const c of r.coherent) assert.ok(['low', 'medium'].includes(c.confidence), c.confidence);
});

test('a garbled sentence inside a segment is disclosed and lowers confidence; a garbled sentence is never at either edge', () => {
  const r = run(realWords, DUR, { minDuration: 20, maxDuration: 45.7 });
  for (const c of r.coherent) {
    assert.ok(!/^Mr\. Lam's garden/.test(textOf(c)), 'does not open on the garbled sentence');
    if (/ad -op/.test(c.transcript)) { assert.equal(c.confidence, 'low'); assert.ok(c.caveats.some((x) => /garbled/i.test(x))); }
  }
});

test('steady loudness is not evidence: identical text and timing give identical segments whatever the audio does', () => {
  const key = (r) => JSON.stringify(r.coherent.map((c) => [c.start, c.end, c.confidence]));
  const flat = run(realWords, DUR, {}, 0.2), loud = run(realWords, DUR, {}, 0.6), swell = run(realWords, DUR, {}, 0.3, (t) => 1 + 0.9 * Math.sin(t / 3));
  assert.equal(key(flat), key(loud)); assert.equal(key(flat), key(swell));
  assert.equal(flat.clips.length + loud.clips.length + swell.clips.length, 0, 'loudness never promotes a strong highlight here');
});

test('timing variants of the same text: the properties hold, nothing depends on particular timestamps', () => {
  for (const [total, pause, start] of [[40, 1.2, 0.3], [44.8, 1.5, 0.5], [52, 2.0, 1.0], [48, 0.9, 2.0]]) {
    const w = narrate(REAL_TEXT, { total, pause, start }), dur = total + 1;
    const r = run(w, dur, { minDuration: 8, maxDuration: 30 });
    assert.equal(r.clips.length, 0);
    for (const c of r.coherent) {
      assert.ok(!/Today I am going|thank you|bye|that's all for today|let's start/i.test(c.transcript));
      assert.ok(!/^(so|he|she|they|it)\b/i.test(c.transcript));
      assert.ok(c.duration < 0.7 * dur + 0.5);
    }
  }
});

test('strong highlights and coherent segments stay separate: coherent segments exist only when no strong highlight does', () => {
  const hook = 'Wait, what is the biggest mistake everyone makes with money? The secret is simple, and I could not believe how crazy it was!';
  const w = narrate(hook, { total: 14, pause: 0.4, start: 2 });
  const r = run(w, 20, { minDuration: 8, maxDuration: 16 }, 0.3);
  assert.ok(r.clips.length >= 1 && r.clips.every((c) => c.tier === 'strong'), 'a strong clip is found');
  assert.deepEqual(r.coherent, [], 'no coherent section next to strong highlights');
  assert.equal(r.stats.coherent.skipped, 'strong highlights were found');
  const none = run(realWords, DUR);
  assert.ok(none.clips.every((c) => c.tier === 'strong') && none.coherent.every((c) => c.tier === 'coherent') && none.weak.every((c) => c.tier === 'weak'));
  const ids = [].concat(none.clips, none.weak, none.coherent).map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique across tiers');
});

test('a transcript that is mostly garbled gets no coherent segment, and says why', () => {
  const junk = 'ad -op, tree, living, wrestling. mm -ap, stone, ground, shifting. ro -ke, blue, under, falling. ti -ng, water, over, running. da -re, grass, heavy, sinking. ';
  const w = narrate(junk.repeat(2).trim(), { total: 40, pause: 0.8, start: 1 });
  const r = run(w, 42);
  assert.equal(r.coherent.length, 0);
  assert.ok(r.stats.coherentWhy.length >= 1 && /garbled|rejected|No stretch/i.test(r.stats.coherentWhy.join(' ')), JSON.stringify(r.stats.coherentWhy));
});

test('filler, intro and sign-off only: no coherent segment is forced, the no-results message stays', () => {
  const t = 'Hi everyone, welcome back. Today I am going to talk about something. Um, yeah. Okay so. Well, yeah. Uh, right. Okay. That is all for today. Thank you for watching. Bye.';
  const w = narrate(t, { total: 30, pause: 1.0, start: 0.5 });
  const r = run(w, 32, { minDuration: 6, maxDuration: 20 });
  assert.equal(r.clips.length, 0); assert.equal(r.coherent.length, 0);
  assert.ok(r.stats.why.length >= 1 && r.stats.coherentWhy.length >= 1);
});

test('information passages and question-and-answer passages qualify on what they contain, not on how they sound', () => {
  const t = 'To make the dough you need three things. First, mix two cups of flour with one cup of water. Then add a teaspoon of salt and stir for five minutes. After that, cover the bowl and let it rest for one hour.';
  const w = narrate(t, { total: 24, pause: 0.6, start: 1 });
  const r = run(w, 26, { minDuration: 10, maxDuration: 25 });
  assert.equal(r.clips.length, 0);
  assert.ok(r.coherent.length >= 1, JSON.stringify(r.stats.coherentWhy));
  assert.ok(r.coherent[0].categories.some((x) => /information|progression/i.test(x)), JSON.stringify(r.coherent[0].categories));
});

test('a very long unbroken talk is never returned whole, and passages are bounded by the maximum length', () => {
  const para = 'The river wound slowly through the valley and the old bridge stood quietly above it. Then a boy came down the path and stopped at the water. He looked across and saw a light in the window of the mill. ';
  const w = narrate(para.repeat(6).trim(), { total: 120, pause: 0.6, start: 1 });
  const r = run(w, 125, { minDuration: 10, maxDuration: 30, numClips: 4 });
  assert.ok(r.coherent.length >= 1);
  for (const c of r.coherent) { assert.ok(c.duration <= 30.02, 'within max: ' + c.duration); assert.ok(c.duration < 0.7 * 125); }
  const sorted = [...r.coherent].sort((a, b) => a.start - b.start);
  sorted.forEach((c, i) => { if (i) assert.ok(c.start >= sorted[i - 1].end, 'no overlap'); });
});

test('segments shorter than the requested minimum say so', () => {
  const r = run(realWords, DUR, { minDuration: 40, maxDuration: 45.7 });
  for (const c of r.coherent) { assert.ok(c.duration < 40); assert.ok(c.caveats.some((x) => /shorter than your minimum/i.test(x))); assert.equal(c.confidence, 'low'); }
});

test('no transcript: no coherent segments are ever made from loudness alone', () => {
  const dur = 30, pcm = pcmFor([{ s: 2, e: 25 }], dur, 0.4);
  const r = analyzeVideo({ words: [], loudness: loudnessFromPcm(pcm, RATE), scenes: [], duration: dur, settings: settings(dur, {}) });
  assert.deepEqual(r.coherent, []);
});

test('deterministic: the same input gives the same segments', () => {
  assert.deepEqual(run(realWords, DUR).coherent, run(realWords, DUR).coherent);
});
