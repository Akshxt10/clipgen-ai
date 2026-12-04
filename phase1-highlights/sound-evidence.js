/*
  ClipGen AI · Phase 1 · sound evidence from YAMNet scores (pure JS, no browser APIs).

  YAMNet's scores are EVIDENCE, not truth: one sigmoid per AudioSet class per 0.96 s patch (a new patch every 0.48 s). This module
    1. turns them into per-window group scores (speech / music / other voice / animal / environment / movement / silence),
    2. decides whether there is CREDIBLE speech, using only the speech group, and only when the evidence is strong AND consistent,
    3. reports animal / environment / movement / music labels SEPARATELY, so they are never mistaken for speech or used to start the
       speech recogniser,
    4. merges all that with the plain level measurement of audio-class.js into the `sound` object the page already uses.

  SPEECH VERDICT (hand-chosen thresholds, NOT validated on real recordings — see SE and the report caveat)
    A window is "speech evidence" when its speech score ≥ 0.5 and is not beaten by the music score (singing is not dialogue).
    A single missing window between two evidence windows is bridged if its speech score is still ≥ 0.3.
    A run of at least 4 windows (≈ 2.4 s of audio) counts. Credible speech needs ≥ 3 s inside such runs, at least 10 % of the clip
    (or ≥ 10 s), and a mean speech score ≥ 0.55 inside the runs.
    Some evidence but not enough → "uncertain". Anything uncertain SKIPS speech recognition by default.
*/
import { YF, patchCentre } from './yamnet-frontend.js';
import { groupLabels } from './yamnet-labels.js';

export const SE = {
  windowScore: 0.5, bridgeScore: 0.3, runMinWindows: 4, credibleMinSeconds: 3, credibleMinShare: 0.10, credibleLongSeconds: 10, runMeanMin: 0.55,
  presentScore: 0.3,           // a label counts as "present" in a window from this score on (reporting only)
  noneMaxScore: 0.3            // "none" needs the best smoothed speech score below this
};
const round = (x, d = 2) => { const p = Math.pow(10, d); return Math.round(x * p) / p; };
const GROUPS = ['speech', 'music', 'otherVoice', 'animal', 'environment', 'movement', 'silence'];

/** scores: Float32Array(n × C) in class-map order. Returns per-window group scores, the speech verdict and per-group label reports. */
export function analyseScores({ scores, n, labels, duration }) {
  const C = labels.length, gi = groupLabels(labels), hop = YF.patchHopSec;
  const windows = [];
  for (let i = 0; i < n; i++) {
    const w = { t: round(patchCentre(i), 2) };
    for (const g of GROUPS) { let m = 0; for (const idx of gi.groups[g]) { const v = scores[i * C + idx]; if (v > m) m = v; } w[g] = round(m, 3); }
    windows.push(w);
  }
  // ---- speech verdict ----
  const ev = windows.map((w) => w.speech >= SE.windowScore && w.speech >= w.music);
  const bridged = ev.slice();
  for (let i = 1; i < n - 1; i++) if (!ev[i] && ev[i - 1] && ev[i + 1] && windows[i].speech >= SE.bridgeScore) bridged[i] = true;
  const runs = [];
  for (let i = 0; i < n;) {
    if (!bridged[i]) { i++; continue; }
    let j = i; while (j + 1 < n && bridged[j + 1]) j++;
    if (j - i + 1 >= SE.runMinWindows) { const s = Math.max(0, windows[i].t - YF.patchSec / 2), e = Math.min(duration || Infinity, windows[j].t + YF.patchSec / 2); let sum = 0; for (let k = i; k <= j; k++) sum += windows[k].speech; runs.push({ s: round(s, 2), e: round(e, 2), windows: j - i + 1, mean: round(sum / (j - i + 1), 2) }); }
    i = j + 1;
  }
  const credibleSeconds = round(runs.reduce((a, r) => a + (r.e - r.s), 0), 1);
  const nInRuns = runs.reduce((a, r) => a + r.windows, 0), meanInRuns = nInRuns ? runs.reduce((a, r) => a + r.mean * r.windows, 0) / nInRuns : 0;
  const sp = windows.map((w) => w.speech);       // smoothed over the neighbouring windows, so one isolated blip cannot set the maximum
  const sm = sp.map((_, i) => { let s = 0, c = 0; for (let k = i - 1; k <= i + 1; k++) if (k >= 0 && k < n) { s += sp[k]; c++; } return s / c; });
  const maxSmoothed = n ? Math.max(...sm) : 0;
  const dur = duration || (n ? windows[n - 1].t + YF.patchSec / 2 : 0);
  const share = dur ? credibleSeconds / dur : 0;
  const speechWindowSeconds = round(ev.filter(Boolean).length * hop, 1);
  let verdict, reason;
  if (!n) { verdict = 'uncertain'; reason = 'The audio was too short for the sound model (it needs at least ' + YF.patchSec + ' s).'; }
  else if (credibleSeconds >= SE.credibleMinSeconds && (share >= SE.credibleMinShare || credibleSeconds >= SE.credibleLongSeconds) && meanInRuns >= SE.runMeanMin) { verdict = 'credible'; reason = 'The sound model found speech in ' + runs.length + ' stretch(es) totalling ' + credibleSeconds + ' s (' + Math.round(share * 100) + '% of the audio), average speech score ' + round(meanInRuns, 2) + '.'; }
  else if (speechWindowSeconds > 0 || maxSmoothed >= SE.noneMaxScore) { verdict = 'uncertain'; reason = 'Some speech-like evidence (' + speechWindowSeconds + ' s with a speech score ≥ ' + SE.windowScore + ', best smoothed score ' + round(maxSmoothed, 2) + ') but not enough, or not consistent enough, to call it speech (needs ≥ ' + SE.credibleMinSeconds + ' s in runs of ≥ ' + SE.runMinWindows + ' windows, ' + Math.round(SE.credibleMinShare * 100) + '% of the clip, mean ≥ ' + SE.runMeanMin + '; found ' + credibleSeconds + ' s' + (credibleSeconds ? ', mean ' + round(meanInRuns, 2) : '') + ').'; }
  else { verdict = 'none'; reason = 'The sound model found no speech (best smoothed speech score ' + round(maxSmoothed, 2) + ', below ' + SE.noneMaxScore + ').'; }
  // ---- per-group label reports (never used as speech evidence) ----
  const report = {};
  for (const g of GROUPS) {
    const rows = gi.groups[g].map((idx) => { let mx = 0, sum = 0, cnt = 0; for (let i = 0; i < n; i++) { const v = scores[i * C + idx]; sum += v; if (v > mx) mx = v; if (v >= SE.presentScore) cnt++; } return { label: labels[idx], mean: n ? sum / n : 0, max: mx, seconds: cnt * hop }; })
      .filter((r) => r.max >= SE.presentScore).sort((a, b) => b.seconds - a.seconds || b.max - a.max).slice(0, 5).map((r) => ({ label: r.label, mean: round(r.mean, 2), max: round(r.max, 2), seconds: round(r.seconds, 1) }));
    const wins = windows.filter((w) => w[g] >= SE.presentScore).length;
    report[g] = { seconds: round(wins * hop, 1), share: n ? round(wins / n, 2) : 0, top: rows };
  }
  return { n, windows, speech: { method: 'yamnet', verdict, credibleSeconds, speechWindowSeconds, runs, meanInRuns: round(meanInRuns, 2), maxScore: round(maxSmoothed, 2), reason }, report, groupCounts: gi.counts, labelProblems: gi.problems };
}

/** Plain-words line for one group of the report ("animal sounds: Growling (4.5 s, max 0.62), …"). */
export function groupLine(name, g) {
  const nice = { speech: 'speech', music: 'music', otherVoice: 'other human voice sounds', animal: 'animal sounds', environment: 'environment sounds', movement: 'movement / body sounds', silence: 'silence' }[name] || name;
  return nice + ': ' + (g && g.top && g.top.length ? g.top.map((r) => r.label + ' (' + r.seconds + ' s, max ' + r.max + ')').join(', ') : 'none above ' + SE.presentScore);
}

/**
 * mergeSound(dsp, ev) → the `sound` object the page uses (same fields as audio-class.classifyAudio) with the YAMNet evidence added.
 *   • the speech verdict, credible-speech seconds and windows come from YAMNet;
 *   • silence stays a direct level measurement from the DSP check (YAMNet is not asked about levels);
 *   • the DSP result is kept in `dsp` so both can be compared in the report.
 */
export function mergeSound(dsp, ev) {
  const sp = ev.speech, n = ev.windows.length;
  const dspAt = (t) => { const w = dsp.windows; if (!w.length) return null; let best = w[0], d = Math.abs(w[0].t - t); for (const x of w) { const e = Math.abs(x.t - t); if (e < d) { d = e; best = x; } } return best; };
  const windows = ev.windows.map((w) => {
    const d = dspAt(w.t), silent = d && d.cls === 'silence';
    const cls = silent ? 'silence' : w.speech >= SE.windowScore && w.speech >= w.music ? 'speech' : w.music >= SE.windowScore ? 'music' : w.speech >= SE.presentScore ? 'unclear' : 'ambient';
    return { t: w.t, cls, speech: w.speech, music: w.music };
  });
  const share = (c) => (n ? windows.filter((w) => w.cls === c).length / n : 0);
  const shares = { silence: round(share('silence')), ambient: round(share('ambient')), music: round(share('music')), speech: round(share('speech')), unclear: round(share('unclear')) };
  let overall;
  if (dsp.overall === 'silence') overall = 'silence';
  else if (sp.verdict === 'credible') overall = Math.max(shares.music, ev.report.music.share) >= 0.3 ? 'mixed' : 'speech';
  else if (shares.music >= 0.5) overall = 'music';
  else if (sp.verdict === 'uncertain') overall = 'unclear';
  else overall = 'ambient';
  const strong = (sp.verdict === 'credible' && sp.meanInRuns >= 0.7 && sp.credibleSeconds >= 10) || (sp.verdict === 'none' && sp.maxScore < 0.15);
  const confidence = overall === 'silence' ? dsp.confidence : strong ? 'medium' : 'low';
  const ex = ev.report;
  const evidence = [];
  evidence.push('Sound model (YAMNet) speech verdict: ' + sp.verdict + '. ' + sp.reason);
  for (const g of ['animal', 'environment', 'movement', 'music', 'otherVoice']) if (ex[g].top.length) evidence.push(groupLine(g, ex[g]) + ' — reported separately, not used as speech evidence.');
  evidence.push(...dsp.evidence.slice(0, 1));
  const labelWarn = ev.labelProblems && ev.labelProblems.length ? ' Class-name problems: ' + ev.labelProblems.join('; ') + '.' : '';
  return Object.assign({}, dsp, {
    method: 'yamnet-v1 + dsp level', windows, shares, overall, confidence, confidenceValue: strong ? 0.7 : 0.4,
    speechSeconds: sp.credibleSeconds, maxSpeechScore: sp.maxScore, speech: sp, evidence,
    caveat: 'YAMNet scores are evidence, not truth, and the thresholds that turn them into a verdict were chosen by hand and NOT validated on real recordings.' + labelWarn,
    groups: ex, groupCounts: ev.groupCounts,
    dsp: { method: dsp.method, overall: dsp.overall, shares: dsp.shares, speechLikeSeconds: dsp.speechLikeSeconds, speech: dsp.speech, features: dsp.features }
  });
}
