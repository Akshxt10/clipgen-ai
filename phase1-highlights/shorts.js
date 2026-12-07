/*
  ClipGen AI · Phase 1 · MAKE SHORTS (pure logic, no browser APIs).

  "Make Shorts" is a one-tap layer over what the page already does: analyse the video → rank the moments → export the chosen ones as
  9:16 MP4s with burned-in captions. This file holds only the decisions the layer adds, so they can be tested without a browser:

    pickShorts        which of the found moments are made into Shorts automatically
    analysisLength    how much of the video one tap analyses
    overallProgress   one progress number across "analyse" and "make the videos"

  RULES (the product rules, not tuning):
    • Only moments the analyser itself accepted are used. Strong highlights first; if there are none, the vetted "best coherent
      segments" (already labelled "not highlights"). Weaker candidates and loudness-only guesses are NEVER made automatically.
    • Nothing is padded: asked for 5, 2 found → 2 Shorts and the page says so.
    • A moment whose automatic check failed (outside the range, a cut inside a spoken word, text not matching) is skipped.
    • No usable transcript → no Shorts (captions would be empty and nothing is invented).
*/
export const MAKE = { counts: [3, 5], defaultCount: 3, spans: [60, 180, 300, 600], defaultSpan: 180, maxWindow: 600, minWindow: 5, analysisShare: 0.6 };

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

/** ids of clips whose own automatic check failed (problems are written "<id>: …"; overlap messages are handled separately) */
export function badClipIds(check) {
  const bad = new Set();
  for (const p of (check && Array.isArray(check.problems) ? check.problems : [])) { const m = /^([A-Za-z0-9_-]+): /.exec(String(p)); if (m) bad.add(m[1]); }
  return bad;
}

/**
 * { mode, clips, coherent, check, want } → { picked, source: 'strong'|'coherent'|'none', skipped: [{id, why}], notes: [text] }
 *   mode      analysis mode ('transcript' means a usable transcript exists)
 *   clips     the strong highlights (ranked best first)      coherent  the best coherent segments (only exist when there is no strong highlight)
 *   check     checkClips() result                            want      3 or 5 (any 1–10 is accepted)
 */
export function pickShorts(o) {
  const want = clamp(Math.round(Number(o && o.want)) || MAKE.defaultCount, 1, 10);
  const notes = [], skipped = [];
  if (!o || o.mode !== 'transcript') return { picked: [], source: 'none', skipped, notes: ['No Shorts were made: there is no usable transcript, so there are no captions to burn in and nothing is known about what is said. Nothing is invented.'], want };
  const strong = Array.isArray(o.clips) ? o.clips : [], coh = Array.isArray(o.coherent) ? o.coherent : [];
  const source = strong.length ? 'strong' : coh.length ? 'coherent' : 'none';
  if (source === 'none') return { picked: [], source, skipped, notes: ['No Shorts were made: no moment passed the quality checks, and weaker candidates are never made automatically.'], want };
  const bad = badClipIds(o.check), picked = [];
  for (const c of source === 'strong' ? strong : coh) {
    if (picked.length >= want) break;
    if (bad.has(c.id)) { skipped.push({ id: c.id, why: 'its automatic check failed' }); continue; }
    if (picked.some((p) => Math.min(p.end, c.end) > Math.max(p.start, c.start) + 1e-6)) { skipped.push({ id: c.id, why: 'it overlaps a better moment' }); continue; }
    picked.push(c);
  }
  if (skipped.length) notes.push(skipped.length + ' moment(s) skipped: ' + skipped.map((s) => s.id + ' (' + s.why + ')').join(', ') + '.');
  if (picked.length < want) notes.push('You asked for ' + want + '; only ' + picked.length + ' met the quality bar, so only ' + picked.length + ' will be made. The list is never padded with weaker moments.');
  if (source === 'coherent') notes.push('No strong highlight was found, so these are the best COHERENT segments: complete, self-contained passages from the transcript. They are not unusually emotional or surprising, and their confidence is only low or medium. Check the words and the finished video before posting.');
  return { picked, source, skipped, notes, want };
}

/**
 * How many seconds one tap analyses.
 * A length the user typed (or that crash recovery restored: resume needs identical settings) wins; otherwise the chosen span, but never past the
 * end of the video, never more than the page's 10-minute window, never under 5 s.
 */
export function analysisLength(o) {
  const lo = MAKE.minWindow, hi = MAKE.maxWindow;
  if (o && o.lenTouched && Number.isFinite(o.typedLen)) return clamp(Math.floor(o.typedLen), lo, hi);
  const span = Number.isFinite(o && o.spanSec) ? o.spanSec : MAKE.defaultSpan;
  const start = Number.isFinite(o && o.start) ? Math.max(0, o.start) : 0;
  const avail = Number.isFinite(o && o.duration) && o.duration > 0 ? Math.floor(o.duration - start) : Infinity;
  return clamp(Math.min(span, avail), lo, hi);
}

/**
 * One progress value 0..1.
 *   phase 'analysis': analysisFrac (0..1) fills the first 60 %        phase 'export': 60 % + the mean of the Shorts' own fractions (0..1) × 40 %
 *   phase 'done': 1
 */
export function overallProgress(o) {
  const share = MAKE.analysisShare, ph = o && o.phase;
  if (ph === 'done') return 1;
  if (ph === 'export') {
    const f = (Array.isArray(o.fracs) ? o.fracs : []).map((x) => clamp(Number(x) || 0, 0, 1));
    return share + (1 - share) * (f.length ? f.reduce((a, b) => a + b, 0) / f.length : 0);
  }
  return share * clamp(Number(o && o.analysisFrac) || 0, 0, 1);
}
