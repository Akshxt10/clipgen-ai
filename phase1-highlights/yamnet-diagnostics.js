/*
  ClipGen AI · Phase 1 · YAMNet DIAGNOSTICS (pure JS, no browser APIs).

  PURPOSE: show what the sound model actually returned, so we can see WHY a clip was (or was not) called speech.
  READ-ONLY: this module only READS the model's scores, the audio and the log-mel input. It never changes them, never changes a verdict,
  a threshold, a class grouping, Whisper, or highlight scoring. buildDiagnostics() never throws: a problem becomes { ok:false, error }.

  What it reports
    • input: exact audio sample count, peak, any non-finite samples; log-mel frames, checksum (FNV-1a over the float32 bytes), min / max / mean;
      expected versus actual window count and the unused tail
    • per window (0.48 s steps): RMS loudness in dBFS, the TOP 10 predictions (class index, official class name, raw score),
      the raw scores of the individual "focus" classes (speech classes, other voice sounds, animals, growl/roar, body/breath sounds,
      wind/silence/music) and the group scores the speech gate used
    • a short summary for the on-page report, and a long text for "Copy report" only
  Scores are raw sigmoid outputs, NOT calibrated probabilities.
*/
import { YF, patchCount, patchCentre } from './yamnet-frontend.js';
import { SE } from './sound-evidence.js';

export const DIAG = { topK: 10, maxWindowLines: 1000, floorDb: -120 };

/** Classes we always want to see the raw score of. Matched by NAME against the class list, so the report also tells us the real index. */
export const FOCUS = [
  { key: 'speech', label: 'Speech', re: /^speech$/i },
  { key: 'speech', label: 'Child speech', re: /^child speech\b/i },
  { key: 'speech', label: 'Conversation', re: /^conversation$/i },
  { key: 'speech', label: 'Narration', re: /^narration\b/i },
  { key: 'speech', label: 'Male speech', re: /^male speech\b/i },
  { key: 'speech', label: 'Female speech', re: /^female speech\b/i },
  { key: 'otherVoice', label: 'Babbling', re: /^babbling$/i },
  { key: 'otherVoice', label: 'Shout', re: /^shout$/i },
  { key: 'otherVoice', label: 'Yell', re: /^yell$/i },
  { key: 'otherVoice', label: 'Children shouting', re: /^children shouting$/i },
  { key: 'otherVoice', label: 'Screaming', re: /^screaming$/i },
  { key: 'otherVoice', label: 'Whispering', re: /^whispering$/i },
  { key: 'otherVoice', label: 'Laughter', re: /^laughter$/i },
  { key: 'otherVoice', label: 'Crying', re: /^crying, sobbing$|^crying$/i },
  { key: 'otherVoice', label: 'Baby cry', re: /^baby cry/i },
  { key: 'otherVoice', label: 'Bellow', re: /^bellow$/i },
  { key: 'otherVoice', label: 'Whoop', re: /^whoop$/i },
  { key: 'otherVoice', label: 'Groan', re: /^groan$/i },
  { key: 'otherVoice', label: 'Grunt', re: /^grunt$/i },
  { key: 'otherVoice', label: 'Singing', re: /^singing$/i },
  { key: 'animal', label: 'Animal', re: /^animal$/i },
  { key: 'animal', label: 'Wild animals', re: /^wild animals$/i },
  { key: 'animal', label: 'Growling', re: /^growling$/i },
  { key: 'animal', label: 'Roar', re: /^roar$/i },
  { key: 'animal', label: 'Roaring cats', re: /^roaring cats/i },
  { key: 'animal', label: 'Snort', re: /^snort$/i },
  { key: 'animal', label: 'Howl', re: /^howl$/i },
  { key: 'animal', label: 'Whimper (dog)', re: /^whimper \(dog\)$/i },
  { key: 'animal', label: 'Dog', re: /^dog$/i },
  { key: 'animal', label: 'Bark', re: /^bark$/i },
  { key: 'animal', label: 'Cat', re: /^cat$/i },
  { key: 'body', label: 'Breathing', re: /^breathing$/i },
  { key: 'body', label: 'Gasp', re: /^gasp$/i },
  { key: 'body', label: 'Pant', re: /^pant$/i },
  { key: 'body', label: 'Sniff', re: /^sniff$/i },
  { key: 'body', label: 'Snoring', re: /^snoring$/i },
  { key: 'body', label: 'Cough', re: /^cough$/i },
  { key: 'body', label: 'Chewing', re: /^chewing/i },
  { key: 'body', label: 'Walk, footsteps', re: /^walk, footsteps$/i },
  { key: 'body', label: 'Run', re: /^run$/i },
  { key: 'body', label: 'Rustle', re: /^rustle$/i },
  { key: 'body', label: 'Crunch', re: /^crunch$/i },
  { key: 'body', label: 'Scratch', re: /^scratch/i },
  { key: 'body', label: 'Gurgling', re: /^gurgling$/i },
  { key: 'ambient', label: 'Wind', re: /^wind$/i },
  { key: 'ambient', label: 'Rustling leaves', re: /^rustling leaves$/i },
  { key: 'ambient', label: 'Wind noise', re: /^wind noise/i },
  { key: 'ambient', label: 'Silence', re: /^silence$/i },
  { key: 'ambient', label: 'Music', re: /^music$/i },
  { key: 'ambient', label: 'Noise', re: /^noise$/i }
];
const GATE_GROUPS = ['speech', 'music', 'otherVoice', 'animal', 'environment', 'movement', 'silence'];

const round = (x, d = 3) => { if (!Number.isFinite(x)) return x; const p = Math.pow(10, d); return Math.round(x * p) / p; };
const isArr = (a) => Array.isArray(a) || ArrayBuffer.isView(a);

/** FNV-1a 32-bit hash of a Float32Array's bytes, 8 hex digits. Same bytes → same text; used only to compare runs. */
export function checksumF32(f32) {
  const u8 = new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength); let h = 0x811c9dc5;
  for (let i = 0; i < u8.length; i++) { h ^= u8[i]; h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
/** { count, min, max, mean, nonFinite } over the finite values */
export function statsOf(a) {
  let min = Infinity, max = -Infinity, sum = 0, ok = 0, bad = 0;
  for (let i = 0; i < a.length; i++) { const v = a[i]; if (!Number.isFinite(v)) { bad++; continue; } if (v < min) min = v; if (v > max) max = v; sum += v; ok++; }
  return { count: a.length, min: ok ? round(min, 4) : null, max: ok ? round(max, 4) : null, mean: ok ? round(sum / ok, 4) : null, nonFinite: bad };
}
/** RMS of pcm[a, b) in dBFS (full scale = 1.0); silence → floorDb; non-finite samples are skipped */
export function rmsDbfs(pcm, a, b) {
  let s = 0, c = 0; const e = Math.min(b, pcm.length);
  for (let i = Math.max(0, a); i < e; i++) { const v = pcm[i]; if (!Number.isFinite(v)) continue; s += v * v; c++; }
  if (!c) return DIAG.floorDb;
  const r = Math.sqrt(s / c); return r > 0 ? Math.max(DIAG.floorDb, round(20 * Math.log10(r), 1)) : DIAG.floorDb;
}
/** the k highest finite scores of scores[off, off + C): [[classIndex, score], …], best first; ties → lower index first */
export function topK(scores, off, C, k = DIAG.topK) {
  const best = [];
  for (let j = 0; j < C; j++) {
    const v = scores[off + j]; if (!Number.isFinite(v)) continue;
    if (best.length === k && v <= best[k - 1][1]) continue;
    let p = best.length; while (p > 0 && best[p - 1][1] < v) p--;
    best.splice(p, 0, [j, v]); if (best.length > k) best.pop();
  }
  return best;
}
const median = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return round(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2, 1); };
const nameOf = (labels, j) => (labels && typeof labels[j] === 'string' && labels[j].trim() ? labels[j].trim() : '(no name for class ' + j + ')');

/**
 * buildDiagnostics({ scores, n, labels, pcm, rate, mel, frames, groupWindows }) → { ok, problems[], input, windows[], focus, summary }
 *   scores  Float32Array(n × C) as returned by the model (NOT modified)
 *   labels  class names in class-map order (may be missing or wrong length: reported, never fatal)
 *   pcm     the 16 kHz mono samples the model's input was made from
 *   mel     the log-mel Float32Array(frames × 64) that was turned into patches
 *   groupWindows  optional: the per-window group scores the speech gate used (analyseScores().windows)
 */
export function buildDiagnostics(arg) {
  try {
    let { scores, n, labels, pcm, rate = YF.rate, mel, frames, groupWindows } = arg && typeof arg === 'object' ? arg : {};
    const problems = [];
    if (!isArr(scores)) return { ok: false, error: 'no score array was given', problems: ['no score array'] };
    n = Number.isInteger(n) && n >= 0 ? n : 0;
    if (!n) return { ok: false, error: 'no windows', problems: ['the sound model returned no windows'] };
    let C;
    if (isArr(labels) && labels.length && scores.length === n * labels.length) C = labels.length;
    else {
      C = scores.length % n === 0 ? scores.length / n : 0;
      if (!C) return { ok: false, error: 'score count ' + scores.length + ' is not a multiple of the window count ' + n, problems: ['score array does not fit ' + n + ' windows'] };
      problems.push(isArr(labels) && labels.length ? 'class-name count ' + labels.length + ' does not match the score columns (' + C + ')' : 'no class names were available');
    }
    const named = isArr(labels) ? Array.from({ length: C }, (_, j) => (typeof labels[j] === 'string' && labels[j].trim() ? labels[j].trim() : null)) : Array(C).fill(null);
    const missingNames = named.filter((x) => x === null).length; if (missingNames && isArr(labels) && labels.length === C) problems.push(missingNames + ' class name(s) empty or missing');
    const nm = (j) => named[j] || '(no name for class ' + j + ')';

    // ---- input ----
    const input = { rate, windows: n, classes: C };
    if (isArr(pcm)) {
      const ps = statsOf(pcm); let peak = 0; for (let i = 0; i < pcm.length; i++) { const v = Math.abs(pcm[i]); if (Number.isFinite(v) && v > peak) peak = v; }
      input.sampleCount = pcm.length; input.seconds = round(pcm.length / rate, 3); input.peak = round(peak, 4); input.nonFiniteSamples = ps.nonFinite;
      input.overallRmsDbfs = rmsDbfs(pcm, 0, pcm.length);
      const expFrames = pcm.length >= YF.win ? 1 + Math.floor((pcm.length - YF.win) / YF.hop) : 0;
      input.expectedFrames = expFrames; input.expectedWindows = patchCount(expFrames);
      const usedSamples = (n - 1) * YF.patchHop * YF.hop + (YF.patchFrames - 1) * YF.hop + YF.win;
      input.windowsCoverSeconds = round(Math.min(usedSamples, pcm.length) / rate, 3); input.unusedTailSeconds = round(Math.max(0, pcm.length - usedSamples) / rate, 3);
      if (input.expectedWindows !== n) problems.push('window count ' + n + ' differs from the ' + input.expectedWindows + ' expected for ' + pcm.length + ' samples');
      if (ps.nonFinite) problems.push(ps.nonFinite + ' non-finite audio sample(s)');
    } else problems.push('no audio samples were given');
    if (isArr(mel)) {
      const ms = statsOf(mel), P = YF.patchFrames * YF.bands, f = Number.isInteger(frames) ? frames : Math.floor(mel.length / YF.bands);
      input.mel = { frames: f, bands: YF.bands, values: mel.length, checksum: mel instanceof Float32Array ? checksumF32(mel) : 'n/a (not a Float32Array)', min: ms.min, max: ms.max, mean: ms.mean, nonFinite: ms.nonFinite };
      if (mel.length !== f * YF.bands) problems.push('log-mel length ' + mel.length + ' is not frames × ' + YF.bands);
      if (mel instanceof Float32Array && mel.length >= P) {
        const first = mel.subarray(0, P), last = mel.subarray(Math.max(0, (n - 1) * YF.patchHop * YF.bands), Math.max(0, (n - 1) * YF.patchHop * YF.bands) + P);
        input.mel.firstPatch = Object.assign({ checksum: checksumF32(first) }, statsOf(first)); input.mel.lastPatch = last.length === P ? Object.assign({ checksum: checksumF32(last) }, statsOf(last)) : null;
      }
      if (ms.nonFinite) problems.push(ms.nonFinite + ' non-finite log-mel value(s)');
    } else problems.push('no log-mel input was given');

    // ---- scores: validity ----
    let nonFinite = 0, outOfRange = 0;
    for (let i = 0; i < n * C; i++) { const v = scores[i]; if (!Number.isFinite(v)) nonFinite++; else if (v < 0 || v > 1) outOfRange++; }
    input.scoreCount = n * C; input.nonFiniteScores = nonFinite; input.scoresOutside01 = outOfRange;
    if (nonFinite) problems.push(nonFinite + ' non-finite score value(s) (ignored in the top-10 lists)');
    if (outOfRange) problems.push(outOfRange + ' score value(s) outside 0..1 (the model should give sigmoid outputs)');

    // ---- focus classes ----
    const focus = [], notFound = [];
    for (const f of FOCUS) { const idxs = []; for (let j = 0; j < C; j++) if (named[j] && f.re.test(named[j])) idxs.push(j); if (idxs.length) for (const j of idxs) focus.push({ key: f.key, label: f.label, index: j, name: nm(j) }); else notFound.push(f.label); }
    const focusCols = focus.slice();

    // ---- per window ----
    const windows = [], hopSamples = YF.patchHop * YF.hop, spanSamples = (YF.patchFrames - 1) * YF.hop + YF.win;
    const top1 = new Map(), sums = new Float64Array(C), maxs = new Float64Array(C), atLeast = new Int32Array(C);
    for (let i = 0; i < n; i++) {
      const off = i * C, tp = topK(scores, off, C, DIAG.topK), w = { i, t: round(patchCentre(i), 2) };
      w.rmsDbfs = isArr(pcm) ? rmsDbfs(pcm, i * hopSamples, i * hopSamples + spanSamples) : null;
      w.top = tp.map(([j, v]) => ({ index: j, name: nm(j), score: round(v, 4) }));
      w.focus = focusCols.map((f) => { const v = scores[off + f.index]; return Number.isFinite(v) ? round(v, 4) : null; });
      if (isArr(groupWindows) && groupWindows[i]) { w.gate = {}; for (const g of GATE_GROUPS) if (Number.isFinite(groupWindows[i][g])) w.gate[g] = groupWindows[i][g]; }
      if (tp.length) { const k = tp[0][0], e = top1.get(k) || { index: k, name: nm(k), count: 0 }; e.count++; top1.set(k, e); }
      for (let j = 0; j < C; j++) { const v = scores[off + j]; if (!Number.isFinite(v)) continue; sums[j] += v; if (v > maxs[j]) maxs[j] = v; if (v >= SE.windowScore) atLeast[j]++; }
      windows.push(w);
    }
    // ---- summary ----
    const hop = YF.patchHopSec;
    const top1List = [...top1.values()].sort((a, b) => b.count - a.count || a.index - b.index).slice(0, 6).map((e) => ({ index: e.index, name: e.name, windows: e.count, seconds: round(e.count * hop, 1) }));
    const byMean = Array.from({ length: C }, (_, j) => j).sort((a, b) => sums[b] - sums[a] || a - b).slice(0, 8).map((j) => ({ index: j, name: nm(j), mean: round(sums[j] / n, 3), max: round(maxs[j], 3), windowsAtLeast05: atLeast[j] }));
    const speechCols = focus.filter((f) => f.key === 'speech').map((f) => ({ index: f.index, name: f.name, mean: round(sums[f.index] / n, 3), max: round(maxs[f.index], 3), windowsAtLeast05: atLeast[f.index] }));
    const gateOn = windows.filter((w) => w.gate && w.gate.speech >= SE.windowScore && w.rmsDbfs !== null).map((w) => w.rmsDbfs), gateOff = windows.filter((w) => w.gate && !(w.gate.speech >= SE.windowScore) && w.rmsDbfs !== null).map((w) => w.rmsDbfs);
    const rmsAll = windows.map((w) => w.rmsDbfs).filter((x) => x !== null);
    const summary = { windows: n, top1: top1List, highestMean: byMean, speechClasses: speechCols,
      rms: { min: rmsAll.length ? Math.min(...rmsAll) : null, max: rmsAll.length ? Math.max(...rmsAll) : null, median: median(rmsAll),
        speechGateWindows: { n: gateOn.length, median: median(gateOn), min: gateOn.length ? Math.min(...gateOn) : null, max: gateOn.length ? Math.max(...gateOn) : null },
        otherWindows: { n: gateOff.length, median: median(gateOff), min: gateOff.length ? Math.min(...gateOff) : null, max: gateOff.length ? Math.max(...gateOff) : null } },
      focusNotFound: notFound };
    return { ok: true, problems, input, focus, windows, summary, labelsGiven: isArr(labels) ? labels.length : 0 };
  } catch (e) { return { ok: false, error: String(e && e.message ? e.message : e), problems: ['diagnostics failed: ' + String(e && e.message ? e.message : e)] }; }
}

const f3 = (x) => (x === null || x === undefined || !Number.isFinite(x) ? 'n/a' : (Math.round(x * 1000) / 1000).toFixed(3));
const rmsTxt = (r) => (r.n ? 'median ' + r.median + ' dBFS (' + r.min + ' to ' + r.max + ', ' + r.n + ' windows)' : 'none');

/** SHORT lines for the on-page report (a few lines; the big tables are only in diagDetailText) */
export function diagSummaryLines(d) {
  if (!d) return ['SOUND DIAGNOSTICS: not available (the sound model was not used).'];
  if (!d.ok) return ['SOUND DIAGNOSTICS: FAILED — ' + d.error + ' (no decision depended on this).'];
  const i = d.input, s = d.summary, L = [];
  L.push('SOUND DIAGNOSTICS (read-only — nothing below was used for any decision): ' + s.windows + ' windows · audio ' + (i.sampleCount === undefined ? 'n/a' : i.sampleCount + ' samples = ' + i.seconds + ' s (peak ' + i.peak + ', ' + i.overallRmsDbfs + ' dBFS), windows cover ' + i.windowsCoverSeconds + ' s, unused tail ' + i.unusedTailSeconds + ' s')
    + (i.mel ? ' · log-mel ' + i.mel.frames + '×' + i.mel.bands + ' checksum ' + i.mel.checksum + ' min ' + i.mel.min + ' max ' + i.mel.max + ' mean ' + i.mel.mean : ' · log-mel n/a')
    + ' · invalid scores ' + i.nonFiniteScores + ' non-finite, ' + i.scoresOutside01 + ' outside 0..1' + (d.problems.length ? ' · PROBLEMS: ' + d.problems.join('; ') : ''));
  L.push('DIAG TOP-1 CLASS PER WINDOW: ' + s.top1.map((e) => '#' + e.index + ' ' + e.name + ' ×' + e.windows).join(' · '));
  L.push('DIAG HIGHEST AVERAGE SCORES: ' + s.highestMean.map((e) => '#' + e.index + ' ' + e.name + ' mean ' + f3(e.mean) + ' max ' + f3(e.max)).join(' · '));
  L.push('DIAG SPEECH CLASSES (raw score; windows ≥ ' + SE.windowScore + '): ' + (s.speechClasses.length ? s.speechClasses.map((e) => '#' + e.index + ' ' + e.name + ' mean ' + f3(e.mean) + ' max ' + f3(e.max) + ' n≥' + SE.windowScore + ' ' + e.windowsAtLeast05).join(' · ') : 'no speech class names found in the class list'));
  L.push('DIAG LOUDNESS: all windows ' + (s.rms.median === null ? 'n/a' : 'median ' + s.rms.median + ' dBFS (' + s.rms.min + ' to ' + s.rms.max + ')') + ' · windows the speech gate counted as speech: ' + rmsTxt(s.rms.speechGateWindows) + ' · other windows: ' + rmsTxt(s.rms.otherWindows));
  if (s.focusNotFound.length) L.push('DIAG CLASS NAMES NOT FOUND in the class list: ' + s.focusNotFound.join(', '));
  L.push('DIAG FULL TABLES (top-10 predictions for every window, raw scores of the speech / animal / growl / roar / other-voice / body-sound classes, input checksums): not shown on this page — tap Copy report and they are added to the copied text.');
  return L;
}

/** LONG text, appended to the copied report only */
export function diagDetailText(d) {
  if (!d) return '';
  const L = ['===== SOUND MODEL DIAGNOSTICS (appended by Copy report; read-only, no decision used any of this) ====='];
  if (!d.ok) { L.push('FAILED: ' + d.error); return L.join('\n'); }
  const i = d.input;
  L.push('Scores are raw sigmoid outputs of the model, NOT calibrated probabilities. Window w covers 0.96 s; a new window starts every 0.48 s; t = window centre in seconds.');
  L.push('INPUT: audio samples ' + (i.sampleCount === undefined ? 'n/a' : i.sampleCount + ' (' + i.seconds + ' s at ' + i.rate + ' Hz) · peak ' + i.peak + ' · overall ' + i.overallRmsDbfs + ' dBFS · non-finite samples ' + i.nonFiniteSamples + ' · expected frames ' + i.expectedFrames + ', expected windows ' + i.expectedWindows + ' · actual windows ' + i.windows + ' · windows cover ' + i.windowsCoverSeconds + ' s, unused tail ' + i.unusedTailSeconds + ' s'));
  if (i.mel) {
    L.push('LOG-MEL INPUT: frames ' + i.mel.frames + ' × ' + i.mel.bands + ' bands = ' + i.mel.values + ' values · FNV-1a checksum ' + i.mel.checksum + ' · min ' + i.mel.min + ' · max ' + i.mel.max + ' · mean ' + i.mel.mean + ' · non-finite ' + i.mel.nonFinite);
    if (i.mel.firstPatch) L.push('  first patch: checksum ' + i.mel.firstPatch.checksum + ' min ' + i.mel.firstPatch.min + ' max ' + i.mel.firstPatch.max + ' mean ' + i.mel.firstPatch.mean);
    if (i.mel.lastPatch) L.push('  last patch: checksum ' + i.mel.lastPatch.checksum + ' min ' + i.mel.lastPatch.min + ' max ' + i.mel.lastPatch.max + ' mean ' + i.mel.lastPatch.mean);
  }
  L.push('MODEL OUTPUT: ' + i.windows + ' windows × ' + i.classes + ' classes = ' + i.scoreCount + ' scores · non-finite ' + i.nonFiniteScores + ' · outside 0..1 ' + i.scoresOutside01 + ' · class names given ' + d.labelsGiven);
  if (d.problems.length) L.push('PROBLEMS: ' + d.problems.join(' | '));
  L.push('FOCUS CLASSES (matched by name; index = position in the class list): ' + d.focus.map((f, k) => 'c' + (k + 1) + '=#' + f.index + ' ' + f.name + ' [' + f.key + ']').join(' · '));
  if (d.summary.focusNotFound.length) L.push('FOCUS CLASS NAMES NOT FOUND in the class list: ' + d.summary.focusNotFound.join(', '));
  const shown = d.windows.slice(0, DIAG.maxWindowLines);
  L.push('TOP 10 PER WINDOW (class index, official name, raw score)' + (d.windows.length > shown.length ? ' — first ' + shown.length + ' of ' + d.windows.length + ' windows' : '') + ':');
  for (const w of shown) L.push('w' + String(w.i).padStart(3, '0') + ' t=' + w.t.toFixed(2) + ' rms=' + (w.rmsDbfs === null ? 'n/a' : w.rmsDbfs.toFixed(1)) + ' dBFS | ' + (w.top.length ? w.top.map((x) => '#' + x.index + ' ' + x.name + ' ' + f3(x.score)).join(' ; ') : 'no valid scores'));
  L.push('FOCUS TABLE (CSV) columns: window,t,rmsDbfs,' + GATE_GROUPS.map((g) => 'gate_' + g).join(',') + (d.focus.length ? ',' + d.focus.map((_, k) => 'c' + (k + 1)).join(',') : '') + '  (gate_* = the group scores the speech gate used, the maximum over each group’s classes)');
  for (const w of shown) L.push([w.i, w.t.toFixed(2), w.rmsDbfs === null ? '' : w.rmsDbfs.toFixed(1)].concat(GATE_GROUPS.map((g) => (w.gate && w.gate[g] !== undefined ? f3(w.gate[g]) : ''))).concat(w.focus.map((v) => (v === null ? '' : f3(v)))).join(','));
  L.push('===== END OF SOUND MODEL DIAGNOSTICS =====');
  return L.join('\n');
}
