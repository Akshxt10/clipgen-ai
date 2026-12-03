// Speech gate (speech-gate.js): the split "[MUSIC PLAYING]" bug, stock phrases over non-speech sound, and the guarantees around them.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from './synth.mjs';
import { classifyAudio } from '../audio-class.js';
import { filterTranscript, findTags, tagKind, isStock, noSpeechResult } from '../speech-gate.js';
import { normalizeWords } from '../../phase0-speech/captions.js';

const ch = (text, s, e) => ({ text, timestamp: [s, e] });
// what Whisper base.en/tiny.en returns with WORD timestamps for a clip of ambient sound (the reported case, IMG_4563.mov): the tag split in two
const SPLIT = [ch(' [MUSIC', 0, 1.2), ch(' PLAYING]', 1.2, 2.4)];

test('ROOT CAUSE reproduced: the existing phase0-speech filter lets a split tag through as 2 words (phase0-speech is left untouched)', () => {
  const w = normalizeWords(SPLIT, 22.46);
  assert.equal(w.length, 2, 'the old filter keeps "[MUSIC" and "PLAYING]"');
  assert.deepEqual(w.map((x) => x.w), ['[MUSIC', 'PLAYING]']);
  // …whereas a tag that arrives in ONE chunk is dropped by the old filter
  assert.equal(normalizeWords([ch(' [MUSIC PLAYING]', 0, 2.4)], 22.46).length, 0);
});

test('the gate removes the tag whether it arrives whole, split in two, or split in four', () => {
  for (const chunks of [[ch(' [MUSIC PLAYING]', 0, 2.4)], SPLIT, [ch(' [', 0, 0.3), ch('MUSIC', 0.3, 1.2), ch(' PLAYING', 1.2, 2), ch(']', 2, 2.4)], [ch(' (upbeat', 0, 1), ch(' music)', 1, 2)], [ch(' [BLANK_AUDIO]', 0, 3)], [ch(' *laughs*', 0, 1)], [ch(' ♪', 0, 1)], [ch(' [Applause', 0, 1), ch(']', 1, 1.2)]]) {
    const g = filterTranscript(chunks, null);
    assert.equal(g.chunks.length, 0, JSON.stringify(chunks.map((c) => c.text)));
    assert.equal(normalizeWords(g.chunks, 22.46).length, 0, 'nothing reaches the words');
    assert.equal(g.removed.tags.length, 1);
  }
});

test('tags are recorded as the recogniser\'s CLAIMS, never as proof (a music tag does not prove music)', () => {
  const g = filterTranscript(SPLIT, null);
  assert.equal(g.claims.musicTags, 1);
  assert.equal(g.removed.tags[0].kind, 'music');
  assert.ok(g.lines.some((l) => /guesses, not evidence/i.test(l)));
  assert.equal(tagKind('[BLANK_AUDIO]'), 'blank'); assert.equal(tagKind('(dog barks)'), 'sound'); assert.equal(tagKind('[MUSIC PLAYING]'), 'music');
});

test('real speech around a tag is untouched; ordinary brackets that close are only removed when they are tags (up to 8 chunks)', () => {
  const chunks = [ch(' So', 0, .3), ch(' then', .3, .6), ch(' [MUSIC', .6, 1.2), ch(' PLAYING]', 1.2, 1.8), ch(' he', 2, 2.3), ch(' walks.', 2.3, 2.8)];
  const g = filterTranscript(chunks, null);
  assert.deepEqual(g.chunks.map((c) => c.text.trim()), ['So', 'then', 'he', 'walks.']);
  // an opener that never closes and is not tag-like is kept
  const k = filterTranscript([ch(' (maybe', 0, .5), ch(' we', .5, .8), ch(' go', .8, 1)], null);
  assert.equal(k.chunks.length, 3);
});

test('stock phrases are removed ONLY over sound that is not speech-like; the same words inside real speech are kept', () => {
  const noise = classifyAudio(S.wind(20, 1, -35)), speech = classifyAudio(S.speechLike(20, { seed: 2 })), silence = classifyAudio(S.digitalSilence(20));
  const thanks = [ch(' Thank', 3, 3.4), ch(' you.', 3.4, 3.9)], bye = [ch(' Bye.', 10, 10.5)], loop = ['you', 'you', 'you', 'you'].map((t, i) => ch(' ' + t, 5 + i * .4, 5.4 + i * .4));
  for (const chunks of [thanks, bye, loop]) {
    for (const sound of [noise, silence]) assert.equal(filterTranscript(chunks, sound).chunks.length, 0, 'removed over ' + sound.overall + ': ' + chunks.map((c) => c.text).join(''));
    assert.equal(filterTranscript(chunks, speech).chunks.length, chunks.length, 'kept over speech: ' + chunks.map((c) => c.text).join(''));
    assert.equal(filterTranscript(chunks, null).chunks.length, chunks.length, 'without a sound check nothing can show it is invented');
  }
  const g = filterTranscript(thanks, noise);
  assert.equal(g.removed.stock.length, 1); assert.ok(g.lines.some((l) => /stock phrase/.test(l)));
});

test('a normal sentence is never removed as a stock phrase, even over non-speech sound', () => {
  const noise = classifyAudio(S.wind(20, 1, -35));
  const sentence = 'Thank you for telling me where the garden is.'.split(' ').map((t, i) => ch(' ' + t, 3 + i * .4, 3.4 + i * .4));
  assert.equal(filterTranscript(sentence, noise).chunks.length, sentence.length);
  assert.ok(isStock('thank you for watching')); assert.ok(isStock('subtitles by the amara org community')); assert.ok(isStock('you you you')); assert.ok(!isStock('thank you for the flowers'));
});

test('hallucination over a SILENT or ambient clip, end to end (the IMG_4563 case): nothing survives into the words', () => {
  const noise = classifyAudio(S.footsteps(22.46, 4));
  const g = filterTranscript(SPLIT.concat([ch(' Thank', 5, 5.4), ch(' you.', 5.4, 6)]), noise);
  assert.equal(normalizeWords(g.chunks, 22.46).length, 0);
  assert.equal(g.before, 4); assert.equal(g.after, 0);
});

test('real narration text keeps its words (nothing real is stripped), including a closing "Thank you. Bye." spoken over speech-like sound', () => {
  const sp = S.speechLike(45, { seed: 5 }), snd = classifyAudio(sp);
  const text = 'Mr. Lam walks slowly through the long grass. He pauses then walks. That is all for today. Thank you. Bye.'.split(' ');
  const chunks = text.map((t, i) => ch(' ' + t, 3 + i * 2.2, 4.8 + i * 2.2));
  const g = filterTranscript(chunks, snd);
  assert.equal(g.chunks.length, chunks.length, 'speech-like audio under all of it: kept (' + snd.overall + ')');
});

test('no-speech result: nothing is listed and the reasons are plain; no loudness-only guesses', () => {
  const sound = classifyAudio(S.wind(20, 1, -35));
  const r = noSpeechResult({ sound, decision: { runAsr: false, reason: 'No credible speech: …' }, scenes: 0, gate: null, asrRan: false });
  assert.deepEqual([r.clips, r.weak, r.coherent, r.pool], [[], [], [], []]); assert.equal(r.mode, 'no-speech');
  assert.ok(r.stats.why.length >= 2 && /not available yet|not treated as proof/i.test(r.stats.why.join(' ')));
});

test('empty / odd input does not throw', () => {
  for (const v of [null, undefined, [], [ch('', 0, 1)], [{ text: ' [', timestamp: [null, null] }], [{ text: ' hello' }]]) assert.doesNotThrow(() => filterTranscript(v, null));
  assert.deepEqual(findTags([]).tags, []);
});
