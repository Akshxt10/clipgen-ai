// MAKE SHORTS decision logic (shorts.js). Pure functions; the page flow is tested in makeshorts.page.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAKE, pickShorts, badClipIds, analysisLength, overallProgress } from '../shorts.js';

const C = (id, rank, start, end, tier = 'strong') => ({ id, rank, start, end, tier, transcript: 'x.' });

test('pickShorts: the top N strong highlights in rank order; default 3', () => {
  const clips = [C('c1', 1, 10, 30), C('c2', 2, 40, 60), C('c3', 3, 70, 90), C('c4', 4, 100, 120), C('c5', 5, 130, 150)];
  assert.deepEqual(pickShorts({ mode: 'transcript', clips, coherent: [], check: { problems: [] }, want: 3 }).picked.map((c) => c.id), ['c1', 'c2', 'c3']);
  assert.deepEqual(pickShorts({ mode: 'transcript', clips, coherent: [], check: { problems: [] }, want: 5 }).picked.map((c) => c.id), ['c1', 'c2', 'c3', 'c4', 'c5']);
  assert.equal(pickShorts({ mode: 'transcript', clips, coherent: [], check: null }).picked.length, MAKE.defaultCount, 'want missing → 3');
  assert.equal(pickShorts({ mode: 'transcript', clips, coherent: [], check: null, want: 99 }).picked.length, 5, 'want is capped at 10; only 5 exist');
});
test('pickShorts: never padded — fewer good moments than asked means fewer Shorts, and it says so', () => {
  const r = pickShorts({ mode: 'transcript', clips: [C('c1', 1, 10, 30), C('c2', 2, 40, 60)], coherent: [C('g1', 1, 100, 120, 'coherent')], check: { problems: [] }, want: 5 });
  assert.deepEqual(r.picked.map((c) => c.id), ['c1', 'c2'], 'coherent segments are not mixed in when strong highlights exist');
  assert.match(r.notes.join(' '), /asked for 5; only 2 met the quality bar/); assert.equal(r.source, 'strong');
});
test('pickShorts: with no strong highlight, the vetted coherent segments are used and clearly labelled; weaker candidates are not an input at all', () => {
  const r = pickShorts({ mode: 'transcript', clips: [], coherent: [C('g1', 1, 10, 40, 'coherent'), C('g2', 2, 60, 90, 'coherent')], check: { problems: [] }, want: 3, weak: [C('w1', 1, 100, 120, 'weak')] });
  assert.deepEqual(r.picked.map((c) => c.id), ['g1', 'g2']); assert.equal(r.source, 'coherent'); assert.match(r.notes.join(' '), /COHERENT segments.*not unusually emotional/s);
  const none = pickShorts({ mode: 'transcript', clips: [], coherent: [], check: null, want: 3, weak: [C('w1', 1, 1, 20, 'weak')] });
  assert.deepEqual(none.picked, []); assert.equal(none.source, 'none'); assert.match(none.notes[0], /weaker candidates are never made automatically/);
});
test('pickShorts: no usable transcript (loudness-only guesses, no-speech, anything but transcript mode) → nothing', () => {
  for (const mode of ['loudness', 'no-speech', undefined, 'whatever']) { const r = pickShorts({ mode, clips: [C('c1', 1, 10, 30, 'loudness-only')], coherent: [], check: null, want: 3 }); assert.deepEqual(r.picked, []); assert.match(r.notes[0], /no usable transcript/); }
  assert.deepEqual(pickShorts(null).picked, []); assert.deepEqual(pickShorts({}).picked, []);
});
test('pickShorts: a moment whose own automatic check failed is skipped, the next one takes its place; overlapping moments are not both made', () => {
  const clips = [C('c1', 1, 10, 30), C('c2', 2, 40, 60), C('c3', 3, 70, 90), C('c4', 4, 80, 100), C('c5', 5, 120, 140)];
  const check = { problems: ['c2: cut starts or ends inside a spoken word', 'c1 and c9 overlap'] };
  const r = pickShorts({ mode: 'transcript', clips, coherent: [], check, want: 3 });
  assert.deepEqual(r.picked.map((c) => c.id), ['c1', 'c3', 'c5'], 'c2 skipped (failed check), c4 skipped (overlaps c3)');
  assert.deepEqual(r.skipped.map((s) => s.id), ['c2', 'c4']); assert.match(r.notes.join(' '), /2 moment\(s\) skipped/);
  assert.deepEqual([...badClipIds(check)], ['c2'], 'an overlap message is not a failed check of one clip'); assert.equal(badClipIds(null).size, 0);
});
test('analysisLength: the chosen span, never past the video, 10-minute window, or under 5 s; a typed/recovered length wins', () => {
  assert.equal(analysisLength({ spanSec: 180, duration: 1200, start: 0 }), 180);
  assert.equal(analysisLength({ spanSec: 600, duration: 1200, start: 0 }), 600);
  assert.equal(analysisLength({ spanSec: 180, duration: 100.7, start: 0 }), 100, 'a short video is analysed whole');
  assert.equal(analysisLength({ spanSec: 180, duration: 100, start: 60 }), 40, 'counted from the start time');
  assert.equal(analysisLength({ spanSec: 180, duration: null, start: 0 }), 180, 'unknown length → the span');
  assert.equal(analysisLength({ spanSec: 180, duration: 2, start: 0 }), MAKE.minWindow);
  assert.equal(analysisLength({ spanSec: 9999, duration: 99999, start: 0 }), MAKE.maxWindow);
  assert.equal(analysisLength({ spanSec: 180, duration: 1000, start: 0, lenTouched: true, typedLen: 90 }), 90, 'typed or recovered length wins (a resume needs identical settings)');
  assert.equal(analysisLength({ spanSec: 180, duration: 1000, start: 0, lenTouched: true, typedLen: 5000 }), MAKE.maxWindow);
  assert.equal(analysisLength({}), MAKE.defaultSpan);
});
test('overallProgress: 0..1, analysis fills the first 60 %, making the videos the rest, and it never goes backwards as work completes', () => {
  assert.equal(overallProgress({ phase: 'analysis', analysisFrac: 0 }), 0); assert.ok(Math.abs(overallProgress({ phase: 'analysis', analysisFrac: 1 }) - 0.6) < 1e-9);
  assert.ok(Math.abs(overallProgress({ phase: 'export', fracs: [0, 0, 0] }) - 0.6) < 1e-9); assert.equal(overallProgress({ phase: 'export', fracs: [1, 1, 1] }), 1); assert.equal(overallProgress({ phase: 'done' }), 1);
  assert.ok(Math.abs(overallProgress({ phase: 'export', fracs: [1, 0.5, 0] }) - (0.6 + 0.4 * 0.5)) < 1e-9);
  let prev = -1; for (let a = 0; a <= 10; a++) { const v = overallProgress({ phase: 'analysis', analysisFrac: a / 10 }); assert.ok(v >= prev); prev = v; }
  for (let f = 0; f <= 10; f++) { const v = overallProgress({ phase: 'export', fracs: [1, f / 10] }); assert.ok(v >= prev - 1e-9 || f === 0); prev = Math.max(prev, v); }
  assert.equal(overallProgress({ phase: 'analysis', analysisFrac: -3 }), 0); assert.ok(overallProgress({ phase: 'export', fracs: [9, NaN, -1] }) <= 1); assert.equal(overallProgress(null), 0);
});
