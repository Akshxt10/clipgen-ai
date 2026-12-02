/*
  ClipGen AI backend · moment analysis and clip selection.

  Inputs are REAL signals measured from the video: the transcript words with timestamps, the loudness curve of the
  actual audio, and (only when a scene detector actually ran and found cuts) the scene cuts of the picture.
  Nothing is random; the same input gives the same output.

  1. sentences   words → speech units (sentence ends, long pauses; "Mr." does not end a sentence)
  2. candidates  every run of whole units whose length is within [min, max]
  3. evidence    what, MEASURED, makes a passage worth clipping — and only that:
                   content : opening hook, question (+answer), emotion / surprise / humour wording, information, story cues
                   audio   : delivery louder than this video's OWN normal speech level, in dB (not a rank: a video whose
                             every second is equally loud has no emphatic moment), and unusually varied delivery
                   picture : scene cuts, only if a scene detector actually ran
                 Structure (clean start/end, length, pace) is NOT evidence. It can only scale a score down.
  4. score       evidence × quality multipliers (clean boundaries, focus, intro/outro talk, transcript trust, length, pace)
  5. selection   STRONG clips need real evidence, content evidence (loudness alone never qualifies when there is a transcript),
                 a start that is not a connecting word and an end on a finished sentence. WEAKER clips have some evidence but
                 miss a strong gate. If nothing qualifies, nothing is returned — fewer clips (or none) is the honest answer.
  6. boundaries  cut at pauses, never inside a word, small lead-in / tail
  Without a transcript it falls back to audio (+ scene) signals only; those picks are labelled "loudness-only".

  Transcript reliability: a speech recognizer cannot tell us which of its words are wrong, so this is only an INDIRECT
  check. If the words carry a confidence "p" (0–1) it is used. Otherwise measurable red flags are used: words timed over
  near-silent audio, implausible word durations, runaway repetition, broken word fragments ("ad-"), and passages with almost
  no ordinary function words. Text evidence from a passage that trips them counts for less. It will not catch an ordinary
  mis-hearing ("soil" for "so").
*/
import { HOOK_STARTS, HOOK_WORDS, EMOTION, SURPRISE, SURPRISE_PHRASES, FUNNY, LAUGH_MARKERS, INFO, STORY, STORY_PHRASES, NUMBER, CONTINUATION_START, STOPWORDS, DANGLING_END, META_INTRO, META_OUTRO, ABBREVIATIONS, INITIAL, PROGRESS, ARRIVAL, ARRIVAL_PHRASES, DESCRIBE, LY_NOT_ADVERB, FILLER_WORDS, BACKREF_START, normWord } from './lexicon.js';
import { clamp, round } from './util-lite.js';

export const PLATFORM_PRESETS = {
  shorts: { label: 'YouTube Shorts', min: 20, max: 58, aspect: '9:16' },
  tiktok: { label: 'TikTok', min: 15, max: 60, aspect: '9:16' },
  reels: { label: 'Instagram Reels', min: 15, max: 60, aspect: '9:16' },
  youtube: { label: 'YouTube (landscape)', min: 45, max: 180, aspect: '16:9' },
  square: { label: 'Square post', min: 15, max: 60, aspect: '1:1' },
  custom: { label: 'Custom', min: 15, max: 60, aspect: '9:16' }
};

// minScore: score gate. minEv: total evidence gate. minContent: content evidence gate (only with a transcript).
export const INTENSITY = {
  conservative: { minScore: 50, minEv: 0.42, minContent: 0.2, gap: 4, overlap: 0, sim: 0.45 },
  balanced: { minScore: 34, minEv: 0.28, minContent: 0.12, gap: 2, overlap: 0, sim: 0.55 },
  aggressive: { minScore: 20, minEv: 0.15, minContent: 0.06, gap: 1, overlap: 0, sim: 0.7 }
};

export function normalizeSettings(raw, duration) {
  const s = raw || {};
  const platform = PLATFORM_PRESETS[s.platform] ? s.platform : 'shorts';
  const pre = PLATFORM_PRESETS[platform];
  const num = (v, d, a, b) => { const n = Number(v); return Number.isFinite(n) ? clamp(n, a, b) : d; };
  let min = num(s.minDuration, pre.min, 5, 600), max = num(s.maxDuration, pre.max, 5, 900);
  if (max < min) { const t = min; min = max; max = t; }
  if (max - min < 3) max = min + 3;
  if (duration && duration < max) { max = Math.max(3, duration); if (min > max) min = Math.max(1, max - 1); }
  return {
    numClips: Math.round(num(s.numClips, 5, 1, 20)),
    minDuration: round(min, 1), maxDuration: round(max, 1),
    platform,
    aspect: ['9:16', '16:9', '1:1'].includes(s.aspect) ? s.aspect : pre.aspect,
    captionStyle: typeof s.captionStyle === 'string' ? s.captionStyle.slice(0, 24) : 'pop',
    captions: s.captions !== false,
    hook: ['balanced', 'strong', 'question', 'off'].includes(s.hook) ? s.hook : 'balanced',
    language: /^(auto|[a-z]{2,3})$/.test(s.language || '') ? s.language : 'auto',
    intensity: INTENSITY[s.intensity] ? s.intensity : 'balanced',
    reframe: ['smart', 'center', 'blur'].includes(s.reframe) ? s.reframe : 'smart',
    keywords: (Array.isArray(s.keywords) ? s.keywords : String(s.keywords || '').split(',')).map((k) => String(k).trim().slice(0, 40)).filter(Boolean).slice(0, 40)
  };
}

/* ---------- 1. sentences ---------- */
const SENT_END = /[.!?…。！？]["')\]]*$/;
const lastTokenOf = (t) => String(t).trim().split(/\s+/).pop();
const isSentEnd = (w) => { const x = String(w).replace(/["')\]]+$/, ''); return SENT_END.test(w) && !ABBREVIATIONS.test(x) && !INITIAL.test(x); };
const endsDangling = (w) => /[-–—,;:]["')\]]*$/.test(w) || DANGLING_END.has(normWord(w));
export function buildUnits(words) {
  const units = [];
  let first = -1;
  const close = (last, forced) => {
    if (first < 0) return;
    const ws = words.slice(first, last + 1);
    const text = ws.map((x) => x.w).join(' ');
    const terminal = isSentEnd(lastTokenOf(text));
    units.push({ i0: first, i1: last, s: ws[0].s, e: ws[ws.length - 1].e, n: ws.length, text, question: /\?["')\]]*$/.test(text), exclaim: /!["')\]]*$/.test(text), terminal,
      forced: !!forced && !terminal, dangling: !terminal && endsDangling(ws[ws.length - 1].w) });
    first = -1;
  };
  for (let i = 0; i < words.length; i++) {
    if (first >= 0) {
      const gap = words[i].s - words[i - 1].e, n = i - first;
      if (gap >= 0.8) close(i - 1, false);
      else if ((n >= 28 && gap >= 0.3) || (words[i].e - words[first].s > 14 && gap >= 0.25)) close(i - 1, true);   // length-forced: usually mid-sentence
    }
    if (first < 0) first = i;
    if (isSentEnd(words[i].w)) close(i);
  }
  close(words.length - 1);
  return units;
}

/* units from audio activity only (fallback when there is no transcript) */
export function buildAudioUnits(loud, duration) {
  const { windowSec, rmsDb } = loud;
  if (!rmsDb.length) return [];
  const sorted = [...rmsDb].sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length * 0.2)];
  const noSilence = sorted[Math.floor(sorted.length * 0.9)] - floor < 8;     // continuous sound, no pauses to separate
  const thr = Math.max(noSilence ? floor - 0.5 : floor + 8, -55);
  const units = [];
  let start = null, quiet = 0;
  const minQuiet = Math.ceil(0.7 / windowSec);
  for (let i = 0; i <= rmsDb.length; i++) {
    const active = i < rmsDb.length && rmsDb[i] > thr;
    if (active) { if (start === null) start = i; quiet = 0; }
    else if (start !== null) { quiet++; if (quiet >= minQuiet || i === rmsDb.length) { const end = i - quiet + 1; if ((end - start) * windowSec >= 1) units.push({ i0: -1, i1: -1, s: start * windowSec, e: Math.min(duration, end * windowSec), n: 0, text: '', question: false, exclaim: false, terminal: true }); start = null; quiet = 0; } }
  }
  return units;
}

/* ---------- helpers ---------- */
const sortedCopy = (a) => Float64Array.from(a).sort();
function rankIn(sorted, x) {   // fraction of values <= x
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] <= x) lo = m + 1; else hi = m; }
  return sorted.length ? lo / sorted.length : 0;
}
function countIn(sortedTimes, a, b) {
  let lo = 0, hi = sortedTimes.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (sortedTimes[m] < a) lo = m + 1; else hi = m; }
  let c = 0; for (let i = lo; i < sortedTimes.length && sortedTimes[i] < b; i++) c++;
  return c;
}
const cleanTok = (s) => normWord(s);

function unitCues(u, words) {
  const ws = u.i0 >= 0 ? words.slice(u.i0, u.i1 + 1) : [];
  let emotion = 0, surprise = 0, funny = 0, info = 0, story = 0, num = 0, hookw = 0;
  for (const w of ws) {
    const t = cleanTok(w.w);
    if (EMOTION.has(t)) emotion++;
    if (SURPRISE.has(t)) surprise++;
    if (FUNNY.has(t)) funny++;
    if (INFO.has(t)) info++;
    if (STORY.has(t)) story++;
    if (HOOK_WORDS.has(t)) hookw++;
    if (/\d/.test(w.w)) num++;
  }
  const text = u.text;
  for (const re of SURPRISE_PHRASES) if (re.test(text)) surprise += 2;
  for (const re of STORY_PHRASES) if (re.test(text)) story += 2;
  if (LAUGH_MARKERS.test(text)) funny += 3;
  if (NUMBER.test(text)) num = Math.max(num, 1);
  const ex = (text.match(/!/g) || []).length;
  return { emotion: emotion + ex * 0.7, surprise, funny, info: info + num, story, ex, hookw, num };
}

/* how hook-like is the opening unit (0..1) */
function hookStrength(u, cues) {
  if (!u.text) return 0;
  let h = 0;
  if (HOOK_STARTS.some((re) => re.test(u.text.trim()))) h += 0.55;
  if (u.question) h += 0.3;
  if (cues.hookw) h += Math.min(0.25, cues.hookw * 0.15);
  if (cues.num) h += 0.1;
  if (cues.surprise) h += 0.15;
  if (u.exclaim) h += 0.1;
  if (h > 0 && u.n >= 3 && u.n <= 14) h += 0.15;        // short, punchy first line — only on top of a real hook cue, never on its own
  if (CONTINUATION_START.test(u.text.trim())) h -= 0.3;   // starts mid-thought
  return clamp(h, 0, 1);
}

/* ---------- transcript reliability (indirect; see header) ---------- */
const pctile = (sorted, q) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] : 0;
const isFragment = (w) => /(^[-–—]\w)|(\w[-–—]$)/.test(String(w).trim());          // "ad-", "-op": the recognizer lost the thread of the word
export function unitReliability(units, words, loudness) {
  const { windowSec, rmsDb } = loudness;
  const sorted = sortedCopy(rmsDb);
  const floor = pctile(sorted, 0.1);
  const canTell = pctile(sorted, 0.9) - floor >= 6;          // a flat signal cannot tell speech from silence
  const toks = words.map((w) => cleanTok(w.w));
  const loop = new Uint8Array(words.length);
  for (let k = 0; k < words.length; k++) {
    let r = 1; while (k + r < words.length && toks[k + r] && toks[k + r] === toks[k]) r++;
    if (r >= 4) for (let q = 0; q < r; q++) loop[k + q] = 1;
    if (k + 5 < words.length && toks[k] && toks[k + 1] && toks[k] === toks[k + 2] && toks[k] === toks[k + 4] && toks[k + 1] === toks[k + 3] && toks[k + 1] === toks[k + 5]) for (let q = 0; q < 6; q++) loop[k + q] = 1;
  }
  const per = words.map((w, k) => {
    let silent = false;
    if (canTell && rmsDb.length) {
      const a = Math.max(0, Math.floor(w.s / windowSec)), b = Math.min(rmsDb.length, Math.max(a + 1, Math.ceil(w.e / windowSec)));
      let m = -200; for (let i = a; i < b; i++) if (rmsDb[i] > m) m = rmsDb[i];
      silent = m < floor + 3;
    }
    const odd = w.e - w.s > 2.5;
    const hasP = typeof w.p === 'number' && Number.isFinite(w.p);
    const low = hasP && w.p < 0.5;
    let r = hasP ? clamp((w.p - 0.15) / 0.7, 0, 1) : 1;
    if (silent) r *= 0.3; if (odd) r *= 0.6; if (loop[k]) r *= 0.2;
    return { r, silent, odd, loop: !!loop[k], low, frag: isFragment(w.w) };
  });
  return units.map((u) => {
    const o = { sum: 0, silent: 0, odd: 0, loop: 0, low: 0, frag: 0, lowFn: 0, fragExample: '' };
    if (u.i0 >= 0) {
      // a broken fragment, or a long stretch with almost no ordinary function words (real speech is ~40% of them), means the
      // recognizer probably lost the sentence: the whole unit is trusted less. (Heuristic — a hint, not proof.)
      let fn = 0, nFrag = 0;
      for (let k = u.i0; k <= u.i1; k++) { if (STOPWORDS.has(toks[k])) fn++; if (per[k].frag) { nFrag++; if (!o.fragExample) o.fragExample = words[k].w; } }
      const n = u.i1 - u.i0 + 1, sparse = n >= 8 && fn / n < 0.18;
      const unitMult = (nFrag ? 0.6 : 1) * (sparse ? 0.65 : 1);
      for (let k = u.i0; k <= u.i1; k++) { const x = per[k]; o.sum += x.r * unitMult; if (x.silent) o.silent++; if (x.odd) o.odd++; if (x.loop) o.loop++; if (x.low) o.low++; }
      if (nFrag) o.frag = n; if (sparse) o.lowFn = n;
    }
    return o;
  });
}

/* ---------- what is "normal" in THIS video ---------- */
export function audioBaseline(loudness) {
  const { windowSec, rmsDb } = loudness, n = rmsDb.length;
  const sortedDb = sortedCopy(rmsDb), floor = pctile(sortedDb, 0.1);
  // above this a window counts as speech / activity. When there is no real silence (the loud and quiet ends are within 8 dB: continuous
  // narration) there is nothing to separate speech from, so nearly everything above the −55 dB floor counts.
  const noSilence = pctile(sortedDb, 0.9) - floor < 8;
  const thr = Math.max(noSilence ? floor - 0.5 : floor + 8, -55);
  const act = []; for (let i = 0; i < n; i++) if (rmsDb[i] > thr) act.push(rmsDb[i]);
  const out = { windowSec, thr, floor, n, active: act.length, base: null, p10: null, p90: null, spread: 0, sd: 0 };
  if (act.length < 8) return out;
  act.sort((x, y) => x - y);
  out.base = act[Math.floor(act.length * 0.5)]; out.p10 = act[Math.floor(act.length * 0.1)]; out.p90 = act[Math.min(act.length - 1, Math.floor(act.length * 0.9))];
  out.spread = out.p90 - out.p10;
  const mean = act.reduce((x, y) => x + y, 0) / act.length;
  out.sd = Math.sqrt(act.reduce((x, y) => x + (y - mean) * (y - mean), 0) / act.length);
  return out;
}


/* ---------- picture activity (pixel change only) ----------
   visual = { ran, status, cuts, shifts, activity: [{ t, a }] } from scenes.js: a = share of tiny-frame pixels that changed between neighbouring samples.
   It is PIXEL CHANGE ONLY (no recognition of people, objects or action) and is judged only against the rest of the SAME video:
   constant movement (a pan, a busy game) is level and counts for nothing; a nearly static picture gives no signal at all.
   It can raise a clip's evidence, but it can never make a clip strong without speech evidence (the content gate) and never by a single spike. */
function visualModel(visual, cuts) {
  const none = (reason) => ({ usable: false, pts: [], shifts: [], summary: { used: false, reason } });
  if (!visual || !visual.ran) return none(visual && visual.status ? 'picture analysis did not run (' + visual.status + ')' : 'picture analysis was not available');
  const shifts = sortedCopy(visual.shifts || []);
  const pts = (visual.activity || []).filter((p) => !cuts.some((c) => Math.abs(c - p.t) < 0.6)).sort((a, b) => a.t - b.t);   // hard cuts are counted as cuts, not as activity
  if (pts.length < 8) return Object.assign(none('too few pictures were read (' + pts.length + ')'), { shifts });
  const v = pts.map((p) => p.a).sort((a, b) => a - b), med = v[Math.floor(v.length * 0.5)], p90 = v[Math.floor(v.length * 0.9)], max = v[v.length - 1];
  if (p90 < 0.01) return Object.assign(none('the picture is almost static (the busiest 10% of moments change under 1% of the pixels), so there is no picture activity to compare'), { shifts, summary: { used: false, reason: 'the picture is almost static (the busiest 10% of moments change under 1% of the pixels), so there is no picture activity to compare', median: round(med, 3), p90: round(p90, 3), max: round(max, 3) } });
  const dev = v.map((x) => Math.abs(x - med)).sort((a, b) => a - b), scale = Math.max(1.4826 * dev[Math.floor(dev.length * 0.5)], 0.01);
  return { usable: true, med, scale, pts, sortedA: v, shifts, summary: { used: true, median: round(med, 3), p90: round(p90, 3), max: round(max, 3), n: pts.length } };
}
function visOf(vm, s, e) {
  const out = { f: 0, n: 0, z: 0, share: 0, pctl: 0, shifts: vm.shifts.length ? countIn(vm.shifts, s, e) : 0 };
  if (!vm.usable) return out;
  let n = 0, sum = 0, hi = 0;
  for (const p of vm.pts) { if (p.t < s) continue; if (p.t > e) break; n++; sum += p.a; if (p.a > vm.med + 2 * vm.scale) hi++; }
  out.n = n;
  if (n < 3) return out;
  const mean = sum / n; out.z = (mean - vm.med) / vm.scale; out.share = hi / n;
  let below = 0; for (const x of vm.sortedA) if (x < mean) below++; out.pctl = below / vm.sortedA.length;
  // sustained and clearly above this video's normal: busier than 60% of it, at least a quarter of its moments above normal, so one spike or flash is ignored
  if (out.pctl >= 0.6 && out.share >= 0.25) out.f = clamp((out.z - 0.8) / 2.2, 0, 1) * clamp(out.share / 0.5, 0, 1) * (n >= 4 ? 1 : 0.5);
  return out;
}

/* ---------- 2–4. candidates + evidence + scoring ---------- */
export function scoreCandidates({ units, words, loudness, scenes, visual, duration, settings }) {
  const hasText = words && words.length > 0;
  const { windowSec, rmsDb } = loudness;
  const nW = rmsDb.length;
  const bl = audioBaseline(loudness);
  // prefix sums over the loudness windows: every window, and "speech-active" windows only
  const pa = new Float64Array(nW + 1), pc = new Float64Array(nW + 1), ps = new Float64Array(nW + 1), pq = new Float64Array(nW + 1);
  for (let i = 0; i < nW; i++) { const v = rmsDb[i], act = v > bl.thr; pa[i + 1] = pa[i] + v; pc[i + 1] = pc[i] + (act ? 1 : 0); ps[i + 1] = ps[i] + (act ? v : 0); pq[i + 1] = pq[i] + (act ? v * v : 0); }
  // Delivery measured against the video's own normal speech level (median of its speech windows), in dB. Not a rank:
  // if every second is equally loud there is no emphatic moment, however loud it is.
  const audioOf = (s, e) => {
    const a = clamp(Math.floor(s / windowSec), 0, nW), b = clamp(Math.ceil(e / windowSec), 0, nW), all = b - a, cnt = pc[b] - pc[a];
    const meanAll = all > 0 ? (pa[b] - pa[a]) / all : -120;
    if (cnt < 4 || bl.base === null) return { meanAll, lift: 0, emph: 0, dyn: 0, cnt, all };
    const mean = (ps[b] - ps[a]) / cnt, sd = Math.sqrt(Math.max(0, (pq[b] - pq[a]) / cnt - mean * mean)), lift = mean - bl.base;
    return { meanAll, lift, emph: clamp((lift - 1.5) / 5, 0, 1), dyn: clamp((sd - bl.sd) / 3, 0, 1), cnt, all };
  };
  const cues = units.map((u) => unitCues(u, words || []));
  const uAud = units.map((u) => audioOf(u.s, u.e));
  const sceneSorted = sortedCopy(scenes || []);
  const vm = visualModel(visual, Array.from(sceneSorted));
  const sceneRan = sceneSorted.length > 0 || vm.shifts.length > 0;   // scene features exist only if cuts / gradual changes were actually detected
  const unitRel = hasText ? unitReliability(units, words, loudness) : null;
  const metaIn = units.map((u) => !!hasText && META_INTRO.some((re) => re.test(u.text.trim())));
  const metaOut = units.map((u) => !!hasText && u.n <= 9 && META_OUTRO.some((re) => re.test(u.text.trim())));
  const hasEv = units.map((u, k) => hasText
    ? (cues[k].emotion > 0 || cues[k].surprise > 0 || cues[k].funny > 0 || cues[k].info >= 1 || cues[k].story >= 2 || u.question || HOOK_STARTS.some((re) => re.test(u.text.trim())) || uAud[k].lift >= 3)
    : uAud[k].lift >= 3);
  const min = settings.minDuration, max = settings.maxDuration, ideal = min + 0.35 * (max - min);
  const raw = [];

  for (let i = 0; i < units.length; i++) {
    let words_n = 0, emo = 0, sur = 0, fun = 0, inf = 0, sto = 0, ex = 0, question = false, answered = false;
    let relSum = 0, nSilent = 0, nOdd = 0, nLoop = 0, nLow = 0, nFrag = 0, nSparse = 0, fragExample = '';
    let nU = 0, nEv = 0, metaMid = 0, outro = 0, gapMax = 0;
    for (let j = i; j < units.length; j++) {
      const u = units[j];
      const dur = u.e - units[i].s;
      if (dur > max) break;
      if (j > i && u.s - units[j - 1].e > 6) break;      // more than 6 s of silence is never inside one moment
      if (unitRel) { const q = unitRel[j]; relSum += q.sum; nSilent += q.silent; nOdd += q.odd; nLoop += q.loop; nLow += q.low; nFrag += q.frag; nSparse += q.lowFn; if (q.fragExample && !fragExample) fragExample = q.fragExample; }
      words_n += u.n; emo += cues[j].emotion; sur += cues[j].surprise; fun += cues[j].funny; inf += cues[j].info; sto += cues[j].story; ex += cues[j].ex;
      if (j === i && u.question) question = true;
      if (question && j > i) answered = true;
      nU++; if (hasEv[j]) nEv++;
      if (j > i) gapMax = Math.max(gapMax, u.s - units[j - 1].e);
      if (j > i && metaIn[j]) metaMid++;
      if (metaOut[j]) outro++;
      if (dur < min) continue;
      const next = units[j + 1];
      const tail = next ? next.s - u.e : 1.5;
      const cutCount = countIn(sceneSorted, units[i].s, u.e), vis = visOf(vm, units[i].s, u.e);
      raw.push({
        i, j, s: units[i].s, e: u.e, dur, au: audioOf(units[i].s, u.e),
        wps: hasText ? words_n / Math.max(1, dur) : 0,
        emo, sur, fun, inf, sto, ex, words_n, question, answered, scenesPerMin: (cutCount + 0.5 * vis.shifts) / Math.max(1, dur) * 60, vis,
        complete: (u.terminal ? 0.6 : 0.25) + (tail >= 0.5 ? 0.4 : tail >= 0.25 ? 0.2 : 0), contStart: hasText && CONTINUATION_START.test(units[i].text.trim()),
        cuts: cutCount, sceneRan, gapMax,
        endQ: !hasText ? 1 : u.terminal ? 1 : (u.forced || u.dangling) ? 0 : 0.55,
        startQ: !hasText ? 1 : (i > 0 && units[i - 1].forced) ? 0 : CONTINUATION_START.test(units[i].text.trim()) ? 0.35 : 1,
        sustain: nEv / nU, units: nU, metaFirst: metaIn[i], metaMid, outro, outroLast: metaOut[j],
        rel: hasText && words_n ? { value: clamp(relSum / words_n, 0, 1), n: words_n, silent: nSilent / words_n, odd: nOdd / words_n, loop: nLoop / words_n, low: nLow / words_n, frag: nFrag / words_n, lowFn: nSparse / words_n, fragExample } : null
      });
    }
  }
  raw.diag = { visual: vm.summary, baseline: bl, hasText, nUnits: units.length, cues: cueTotals(units, cues), metaUnits: metaIn.filter(Boolean).length + metaOut.filter(Boolean).length };
  if (!raw.length) return raw;

  const hookW = settings.hook === 'off' ? 0 : settings.hook === 'strong' ? 0.42 : 0.34;
  const qW = settings.hook === 'question' ? 0.26 : 0.14;

  for (const r of raw) {
    const per10 = (x) => (r.words_n ? x / (r.words_n / 10) : 0);
    const f = {
      energy: r.au.emph, variation: r.au.dyn,
      rate: clamp(r.wps / 4, 0, 1), density: r.au.all ? r.au.cnt / r.au.all : 0,
      hook: hasText ? hookStrength(units[r.i], cues[r.i]) : 0,
      question: r.question ? (r.answered ? 1 : 0.6) : 0,
      emotion: clamp(per10(r.emo) / 1.2, 0, 1), surprise: clamp(per10(r.sur) / 0.8, 0, 1), funny: clamp(per10(r.fun) / 0.6, 0, 1),
      info: clamp(per10(r.inf) / 2.2, 0, 1), story: clamp(per10(r.sto) / 1.6, 0, 1),
      scene: sceneRan ? clamp(r.scenesPerMin / 8, 0, 1) : 0, visual: r.vis.f, complete: clamp(r.complete - (r.contStart ? 0.35 : 0), 0, 1),
      fit: clamp(1 - Math.abs(r.dur - ideal) / Math.max(1, (max - min)), 0, 1)
    };
    f.cue = Math.max(f.emotion, f.surprise, f.funny);
    f.liftDb = r.au.lift;
    const relV = r.rel ? r.rel.value : 1;
    const textTrust = 0.35 + 0.65 * relV;                                   // text evidence from a suspect transcript counts for less
    const activity = clamp((r.au.meanAll - bl.floor - 12) / 25, 0, 1);       // loudness-only mode: is anything happening in the audio at all?
    r.content = hasText ? clamp(hookW * f.hook + qW * f.question + 0.34 * f.cue + 0.22 * f.info + 0.10 * f.story, 0, 1) * textTrust : 0;
    const audioEv = hasText ? 0.28 * f.energy + 0.08 * f.variation : 0.45 * activity + 0.35 * f.energy + 0.10 * f.variation;
    const sceneEv = sceneRan ? (hasText ? 0.12 : 0.2) * f.scene : 0;
    const visEv = (hasText ? 0.14 : 0.30) * f.visual;
    r.evidence = clamp(r.content + audioEv + sceneEv + visEv, 0, 1);
    // STRUCTURE only scales down: whole sentences in and out, a focused passage, no intro/outro chatter, a plausible transcript
    const boundary = hasText ? 0.6 * r.endQ + 0.4 * r.startQ : 1;
    let meta = 1;
    if (r.metaFirst && f.hook < 0.55) meta *= 0.45;
    if (r.outro) meta *= r.outroLast ? 0.4 : 0.75;
    if (r.metaMid) meta *= 0.85;
    const sprawl = hasText && (r.dur > 0.6 * max || (duration > 2 * min && r.dur > 0.55 * duration));   // a long clip must be interesting all the way through (needs a transcript to judge)
    const focus = sprawl ? 0.55 + 0.45 * clamp(r.sustain / 0.6, 0, 1) : 1;
    const pace = hasText && r.wps < 1.1 ? 0.85 : 1;                                      // dead air
    const cohere = r.gapMax >= 2 ? 0.55 : r.gapMax >= 1.2 ? 0.85 : 1;                    // a long silence inside usually joins two separate moments
    const mult = (hasText ? 0.3 + 0.7 * boundary : 1) * (0.6 + 0.4 * relV) * meta * focus * (0.85 + 0.15 * f.fit) * pace * cohere;
    f.boundary = boundary; f.focus = focus; f.evidence = r.evidence; f.contentEv = r.content; f.sustain = r.sustain;
    if (r.rel) f.reliability = relV;
    r.f = f; r.score = round(clamp(Math.pow(r.evidence, 0.9) * mult, 0, 1) * 100, 1);
  }
  return raw;
}

/* totals of the cue words actually present in the transcript (used to explain an empty result) */
function cueTotals(units, cues) {
  const t = { hookLines: 0, questions: 0, emotion: 0, surprise: 0, humour: 0, info: 0, story: 0 };
  units.forEach((u, k) => {
    if (HOOK_STARTS.some((re) => re.test(u.text.trim()))) t.hookLines++;
    if (u.question) t.questions++;
    t.emotion += cues[k].emotion; t.surprise += cues[k].surprise; t.humour += cues[k].funny; t.info += cues[k].info; t.story += cues[k].story;
  });
  for (const k of Object.keys(t)) t[k] = Math.round(t[k]);
  return t;
}

/* the actual cue words found inside a clip (so a label can show its evidence) */
function cueExamples(words, a, b) {
  const out = { emotion: [], surprise: [], funny: [], info: [], story: [] }, add = (arr, t) => { if (!arr.includes(t) && arr.length < 4) arr.push(t); };
  for (let k = a; k <= b && k < words.length; k++) {
    const t = cleanTok(words[k].w);
    if (EMOTION.has(t)) add(out.emotion, t); if (SURPRISE.has(t)) add(out.surprise, t); if (FUNNY.has(t)) add(out.funny, t); if (INFO.has(t)) add(out.info, t); if (STORY.has(t)) add(out.story, t);
  }
  return out;
}

/* labels + human-readable reasons derived from the measured evidence. A label appears only when its evidence is present. */
export function explain(c, units, words, hasText) {
  const f = c.f, cats = [], reasons = [];
  const ex = hasText ? cueExamples(words, units[c.i].i0, units[c.j].i1) : null;
  const q = (arr) => ' (' + arr.map((x) => '“' + x + '”').join(', ') + ')';
  if (hasText && f.hook >= 0.4) { cats.push('Hook'); reasons.push('Opens with a hook line: “' + units[c.i].text.slice(0, 90) + (units[c.i].text.length > 90 ? '…' : '') + '”'); }
  if (hasText && f.question >= 0.6) { cats.push('Question'); reasons.push(f.question === 1 ? 'Poses a question and answers it within the clip' : 'Opens with a question'); }
  if (hasText && f.funny >= 0.3 && ex.funny.length) { cats.push('Funny'); reasons.push('Humour wording' + q(ex.funny)); }
  if (hasText && f.surprise >= 0.3) { cats.push('Surprising'); reasons.push('Surprise / disbelief wording' + (ex.surprise.length ? q(ex.surprise) : '')); }
  if (hasText && f.emotion >= 0.3 && ex.emotion.length) { cats.push('Emotional'); reasons.push('Emotionally charged wording' + q(ex.emotion)); }
  if (hasText && f.info >= 0.35) { cats.push('Informative'); reasons.push('Explanations, steps or figures' + (ex.info.length ? q(ex.info) : '')); }
  if (hasText && f.story >= 0.35) { cats.push('Story'); reasons.push('Narrative wording' + (ex.story.length ? q(ex.story) : '')); }
  if (c.au.emph >= 0.6) { cats.push('Energetic'); reasons.push('Delivered about ' + c.au.lift.toFixed(1) + ' dB louder than the normal speech level of this video'); }
  else if (c.au.dyn >= 0.6) reasons.push('More varied delivery than the rest of this video');
  if (c.vis && f.visual >= 0.4) { cats.push('Active picture'); reasons.push('The picture changes more than in ' + Math.round(c.vis.pctl * 100) + '% of this video (measured from pixel changes only; nothing in the image is recognised)'); }
  if (c.vis && c.vis.shifts > 0 && f.scene >= 0.3 && !(c.cuts > 0)) { cats.push('Visual'); reasons.push(c.vis.shifts + ' gradual change' + (c.vis.shifts === 1 ? '' : 's') + ' in the look of the picture (fade or change of place)'); }
  else if (c.sceneRan && c.cuts > 0 && f.scene >= 0.3) { cats.push('Visual'); reasons.push(c.cuts + ' scene cut' + (c.cuts === 1 ? '' : 's') + ' detected in the picture'); }
  if (hasText && c.endQ === 1 && c.startQ === 1) reasons.push('Starts and ends cleanly on a sentence and a pause');
  if (!hasText) reasons.push('Picked from sound activity only: there is no transcript, so what is said is unknown');
  if (!cats.length) cats.push(hasText ? 'Candidate' : 'Active moment');
  if (!reasons.length) reasons.push('Some evidence, but no strong cue');
  return { categories: pickLabels([...new Set(cats)]), reasons: reasons.slice(0, 6), caveats: caveatsFor(c, units, words, hasText) };
}

/* at most 5 labels; the delivery/picture labels (Energetic, Visual) are measured evidence and are never the ones dropped */
function pickLabels(cats) {
  const D = (c) => c === 'Energetic' || c === 'Visual' || c === 'Active picture';
  const delivery = cats.filter(D), content = cats.filter((c) => !D(c));
  return content.slice(0, 5 - delivery.length).concat(delivery);
}

/* honest warnings shown next to a clip: only things that were measured */
function caveatsFor(c, units, words, hasText) {
  const out = [];
  if (!hasText) { out.push('No transcript: loudness-only pick.'); return out; }
  const last = units[c.j], first = units[c.i];
  if (c.endQ === 0) out.push('May end mid-sentence (the last word is “' + last.text.trim().split(/\s+/).pop() + '”).');
  else if (c.endQ < 1) out.push('Ends at a pause rather than a full stop.');
  if (c.startQ === 0) out.push('May start mid-sentence.');
  else if (c.startQ < 1) out.push('Starts with a connecting word (“' + first.text.trim().split(/\s+/)[0] + '”), so it may begin mid-thought.');
  if (c.metaFirst) out.push('Opens with intro talk (“' + first.text.slice(0, 40) + '…”).');
  if (c.outro) out.push('Contains a sign-off (“thank you”, “bye”, “that’s all”).');
  const r = c.rel;
  if (r && r.value < 0.75) {
    const pct = (x) => Math.round(x * 100) + '%', parts = [];
    if (r.silent >= 0.2) parts.push(pct(r.silent) + ' of the words are timed over near-silent audio');
    if (r.loop >= 0.2) parts.push('repeated words (a common recognizer failure)');
    if (r.low >= 0.2) parts.push('the recognizer was unsure about ' + pct(r.low) + ' of the words');
    if (r.odd >= 0.2) parts.push('words with implausible lengths');
    if (r.frag > 0) parts.push('broken word fragments (“' + (r.fragExample || '') + '”)');
    if (r.lowFn > 0) parts.push('a passage with almost no ordinary function words, typical of garbled text');
    out.push('Transcript may be unreliable here' + (parts.length ? ': ' + parts.join('; ') : ' (several weak signals)') + '.');
  }
  return out;
}

/* ---------- 5–6. selection + cutting points ---------- */
const jaccard = (a, b) => { if (!a.size || !b.size) return 0; let i = 0; for (const x of a) if (b.has(x)) i++; return i / (a.size + b.size - i); };
function tokenSet(text) { return new Set(String(text).toLowerCase().split(/[^\p{L}\p{N}']+/u).filter((t) => t.length > 2 && !STOPWORDS.has(t))); }

export function refineBounds(c, units, words, duration, maxLen) {
  let s = units[c.i].s, e = units[c.j].e;
  if (words && words.length) {
    const a = units[c.i].i0, b = units[c.j].i1;
    const prevEnd = a > 0 ? words[a - 1].e : 0, nextStart = b + 1 < words.length ? words[b + 1].s : duration;
    s = Math.max(prevEnd + Math.min(0.15, (words[a].s - prevEnd) / 2), words[a].s - 0.3, 0);
    e = Math.min(nextStart - Math.min(0.1, (nextStart - words[b].e) / 2), words[b].e + 0.45, duration);
    if (e < words[b].e) e = words[b].e;
  } else { s = Math.max(0, s - 0.2); e = Math.min(duration, e + 0.3); }
  if (maxLen && e - s > maxLen) {          // the lead-in / tail padding must never push a clip past the requested maximum
    let over = e - s - maxLen;
    const cutTail = Math.min(Math.max(0, e - units[c.j].e), over); e -= cutTail; over -= cutTail;
    if (over > 0) s += Math.min(Math.max(0, units[c.i].s - s), over);
  }
  let rs = round(s, 2), re = round(e, 2);
  if (maxLen && re - rs > maxLen) re = round(re - 0.01, 2);
  return { start: rs, end: re };
}

/* Why a candidate does not qualify (first failing gate), or null if it does. tier: 'strong' | 'weak' */
function failReason(c, p, hasText, tier) {
  if (c.evidence < p.minEv) return 'evidence';
  if (c.score < p.minScore) return 'score';
  if (hasText) {
    if (c.content < p.minContent) return 'content';                       // loudness (or structure) alone is never enough when there is a transcript
    if (c.startQ < 1 || c.metaFirst) return 'start';                      // starts on a connecting word, mid-sentence, or intro talk
    if (tier === 'strong' ? c.endQ < 1 : c.endQ < 0.55) return 'end';     // strong clips end on a finished sentence
    if (tier === 'weak' && c.rel && c.rel.value < 0.5) return 'reliability';
  }
  return null;
}

export function selectClips(cands, { units, words, duration, settings }) {
  const hasText = words && words.length > 0;
  const prof = INTENSITY[settings.intensity], loose = INTENSITY.aggressive;
  const ordered = [...cands].sort((a, b) => b.score - a.score || a.s - b.s);
  const chosen = [], rest = [], weakPicks = [];
  const taken = [];
  const maxPool = settings.numClips + 24;
  const clashes = (c, toks, p) => {
    for (const t of taken) {
      const ov = Math.min(c.e, t.e) - Math.max(c.s, t.s);
      const shorter = Math.min(c.e - c.s, t.e - t.s);
      if (ov > p.overlap * shorter) return true;
      if (Math.max(0, Math.max(c.s, t.s) - Math.min(c.e, t.e)) < p.gap && ov > -p.gap) return true;
      if (hasText && jaccard(toks, t.toks) > p.sim) return true;
    }
    return false;
  };
  const textOf = (c) => (hasText ? units.slice(c.i, c.j + 1).map((u) => u.text).join(' ') : '');
  // 1. STRONG: real evidence, whole sentences, no connecting-word start
  for (const c of ordered) {
    if (chosen.length + rest.length >= maxPool) break;
    if (failReason(c, prof, hasText, 'strong')) continue;
    const toks = tokenSet(textOf(c));
    if (clashes(c, toks, prof)) continue;
    taken.push({ s: c.s, e: c.e, toks });
    (chosen.length < settings.numClips ? chosen : rest).push(c);
  }
  // 2. WEAKER (kept apart, labelled): some evidence and a clean start, but a strong gate is missed. Never padded to reach the requested count.
  const room = Math.max(0, Math.min(settings.numClips - chosen.length, 3));
  if (hasText) for (const c of ordered) {
    if (weakPicks.length >= room) break;
    if (!failReason(c, prof, hasText, 'strong')) continue;               // already a strong candidate (just not chosen)
    if (failReason(c, loose, hasText, 'weak')) continue;
    const toks = tokenSet(textOf(c));
    if (clashes(c, toks, loose)) continue;
    taken.push({ s: c.s, e: c.e, toks });
    weakPicks.push(c);
  }
  const build = (c, idx, tier, id) => {
    const b = refineBounds(c, units, words, duration, settings.maxDuration);
    const ex = explain(c, units, words, hasText);
    const text = textOf(c);
    return {
      id, rank: idx + 1, tier, start: b.start, end: b.end, duration: round(b.end - b.start, 2), score: c.score, evidence: round(c.evidence, 2),
      categories: ex.categories, reasons: ex.reasons, caveats: ex.caveats,
      title: hasText ? titleFrom(units[c.i].text) : 'Moment at ' + clock(b.start),
      transcript: text, hook: hasText ? units[c.i].text : '',
      signals: Object.fromEntries(Object.entries(c.f).map(([k, v]) => [k, round(v, 2)])), seed: { i: c.i, j: c.j }
    };
  };
  // final guard: whatever the padding did, no two returned clips may overlap (strong first, best-scored wins, ranks renumbered)
  const tierName = hasText ? 'strong' : 'loudness-only';
  const all = chosen.concat(rest).map((c, k) => build(c, k, tierName, 'c' + (k + 1)));
  const kept = [], spill = [];
  for (const c of all) (kept.length < settings.numClips && !kept.some((o) => Math.min(o.end, c.end) > Math.max(o.start, c.start)) ? kept : spill).push(c);
  const renum = (arr, off) => arr.map((c, k) => Object.assign(c, { id: 'c' + (off + k + 1), rank: off + k + 1 }));
  const weak = [];
  weakPicks.map((c, k) => build(c, kept.length + k, 'weak', 'w' + (k + 1))).forEach((c) => { if (![...kept, ...weak].some((o) => Math.min(o.end, c.end) > Math.max(o.start, c.start))) weak.push(c); });
  weak.forEach((c, k) => { c.id = 'w' + (k + 1); c.rank = kept.length + k + 1; });
  return { clips: renum(kept, 0), pool: renum(spill, kept.length), weak };
}
const clock = (s) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
function titleFrom(text) {
  const t = String(text).replace(/\s+/g, ' ').trim();
  const cut = t.length > 64 ? t.slice(0, 64).replace(/\s+\S*$/, '') + '…' : t;
  return cut.charAt(0).toUpperCase() + cut.slice(1);
}


/* ---------- 7. best coherent segments (the fallback tier) ----------
   Used only when NO strong highlight exists. It does not look for excitement. It looks for passages that would stand on their own if posted:
   whole sentences, one subject carried through, something actually happening or being described or explained, no intro / sign-off / filler,
   and a transcript that is not obviously garbled. Loudness and picture activity are NOT used (a steady voice or a busy picture proves nothing
   about whether a passage is worth posting). Every segment is labelled "coherent segment" with a confidence of "low" or "medium" — never "high",
   because nothing here is evidence that viewers will care — and carries the measured reasons and caveats.
   The recognizer gives no per-word confidence, so transcript trust comes only from the indirect checks in unitReliability(). */
const stemOf = (t) => (t.length > 5 ? t.replace(/(ing|ed|es|ly|s)$/, '') : t.replace(/s$/, ''));
function unitFacts(u, words, rel) {
  const ws = u.i0 >= 0 ? words.slice(u.i0, u.i1 + 1) : [];
  const toks = ws.map((w) => cleanTok(w.w)).filter(Boolean);
  const content = toks.filter((t) => !STOPWORDS.has(t) && !FILLER_WORDS.has(t) && t.length > 2);
  let progress = 0, arrival = 0, describe = 0, info = 0;
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (PROGRESS.has(t)) progress++;
    if (ARRIVAL.has(t)) arrival++;
    if (DESCRIBE.has(t) || (t.length > 4 && t.endsWith('ly') && !LY_NOT_ADVERB.has(t))) describe++;
    if (INFO.has(t)) info++;
  }
  if (NUMBER.test(u.text)) info++;
  for (const re of STORY_PHRASES) if (re.test(u.text)) progress++;
  for (const re of ARRIVAL_PHRASES) if (re.test(u.text)) arrival++;
  const fillerShare = toks.length ? toks.filter((t) => FILLER_WORDS.has(t)).length / toks.length : 1;
  const filler = u.n <= 3 || content.length < 2 || fillerShare >= 0.34;
  const garbled = !!rel && (rel.frag > 0 || rel.lowFn > 0 || rel.loop > 0 || (u.n && rel.silent / u.n >= 0.3) || (u.n && rel.sum / u.n < 0.5));
  const meta = META_INTRO.some((re) => re.test(u.text.trim())) || (u.n <= 9 && META_OUTRO.some((re) => re.test(u.text.trim())));
  return { n: u.n, toks, content, stems: new Set(content.map(stemOf)), progress, arrival, describe, info, filler, garbled, meta, backref: BACKREF_START.test(u.text.trim()), cont: CONTINUATION_START.test(u.text.trim()), words: ws };
}

const COHERENT_MIN = { conservative: 42, balanced: 34, aggressive: 28 };
export function coherentSegments({ units, words, loudness, duration, settings, taken, asr }) {
  const out = { segments: [], considered: 0, rejectedBy: {}, why: [], transcript: null };
  const rej = (k) => { out.rejectedBy[k] = (out.rejectedBy[k] || 0) + 1; };
  if (!words || words.length < 5 || !units.length) { out.why.push('There is no transcript to build a coherent segment from.'); return out; }
  const rel = unitReliability(units, words, loudness);
  const F = units.map((u, k) => unitFacts(u, words, rel[k]));
  const nWords = F.reduce((a, f) => a + f.n, 0) || 1;
  const garbledWords = F.reduce((a, f) => a + (f.garbled ? f.n : 0), 0);
  out.transcript = { garbledShare: round(garbledWords / nWords, 2), garbledUnits: F.filter((f) => f.garbled).length, smallModel: !!(asr && /tiny/i.test(String(asr.model || asr.id || ''))) };
  const minScore = COHERENT_MIN[settings.intensity] || COHERENT_MIN.balanced;
  const floor = Math.max(6, 0.5 * settings.minDuration), max = settings.maxDuration;
  const cap = duration > 0 ? 0.7 * duration : Infinity;                      // never (nearly) the whole video
  const ideal = clamp(settings.minDuration + 0.35 * (max - settings.minDuration), floor, max);
  const list = [];
  for (let i = 0; i < units.length; i++) {
    const a = F[i];
    for (let j = i; j < units.length; j++) {
      const dur = units[j].e - units[i].s;
      if (dur > max || dur > cap) break;
      if (j > i && units[j].s - units[j - 1].e > 3.5) break;                // a long silence ends a passage
      if (dur < floor) continue;
      out.considered++;
      const b = F[j], seg = F.slice(i, j + 1);
      // ---- hard gates: things that make a clip unpostable no matter how rich it is ----
      if (seg.some((f) => f.meta)) { rej('intro-or-sign-off'); continue; }
      if (i > 0 && units[i - 1].forced) { rej('starts-mid-sentence'); continue; }
      if (a.cont || a.backref) { rej('starts-mid-thought'); continue; }
      if (!units[j].terminal) { rej('ends-mid-sentence'); continue; }
      if (a.filler || b.filler) { rej('filler-edge'); continue; }
      if (a.garbled || b.garbled) { rej('garbled-edge'); continue; }
      const nW = seg.reduce((x, f) => x + f.n, 0), gW = seg.reduce((x, f) => x + (f.garbled ? f.n : 0), 0), fW = seg.reduce((x, f) => x + (f.filler ? f.n : 0), 0);
      if (gW / nW > 0.3) { rej('garbled'); continue; }
      if (fW / nW > 0.3) { rej('mostly-filler'); continue; }
      const speech = units.slice(i, j + 1).reduce((x, u) => x + (u.e - u.s), 0);
      if (speech / dur < 0.4) { rej('mostly-silence'); continue; }
      if (taken.some((t) => Math.min(t.e, units[j].e) > Math.max(t.s, units[i].s))) { rej('overlaps-other-clip'); continue; }
      if (seg.length < 2 && !(b.n >= 12)) { rej('too-short'); continue; }
      // ---- what the passage is made of (counted, never guessed) ----
      const sum = (k) => seg.reduce((x, f) => x + f[k], 0), per10 = (x) => x / (nW / 10);
      const kinds = [];
      const prog = sum('progress'), arr = sum('arrival'), des = sum('describe'), inf = sum('info');
      const qa = units[i].question && seg.length >= 2;
      if (prog >= 2) kinds.push({ k: 'Story progression', v: clamp(per10(prog) / 1.2, 0, 1) });
      if (arr >= 1 && (prog >= 1 || seg.length >= 3)) kinds.push({ k: 'Arrival or reveal', v: clamp(0.5 + 0.25 * arr, 0, 1) });
      if (des >= 2) kinds.push({ k: 'Descriptive passage', v: clamp(per10(des) / 1.5, 0, 1) });
      if (inf >= 2) kinds.push({ k: 'Useful information', v: clamp(per10(inf) / 1.2, 0, 1) });
      if (qa) kinds.push({ k: 'Question and answer', v: 0.8 });
      if (!kinds.length) { rej('nothing-in-it'); continue; }
      kinds.sort((x, y) => y.v - x.v);
      const richness = clamp(kinds[0].v + 0.25 * (kinds[1] ? kinds[1].v : 0), 0, 1);
      // one subject carried through: neighbouring sentences share a content word, or the next one picks up with a pronoun
      let links = 0;
      for (let k = 1; k < seg.length; k++) { let shared = false; for (const st of seg[k].stems) if (seg[k - 1].stems.has(st)) { shared = true; break; } if (shared || seg[k].backref || seg[k].cont) links++; }
      const cohesion = seg.length > 1 ? links / (seg.length - 1) : 0.6;
      if (cohesion < 0.5) { rej('no-common-thread'); continue; }
      const gapMax = j > i ? Math.max(...units.slice(i + 1, j + 1).map((u, q) => u.s - units[i + q].e)) : 0;
      const tail = units[j + 1] ? units[j + 1].s - units[j].e : 1.5;
      const unitQ = seg.reduce((x, f) => x + clamp(f.content.length / Math.max(1, f.n) / 0.5, 0, 1), 0) / seg.length;   // content words per word (ordinary speech is ~50%)
      const complete = 0.6 + 0.2 * (tail >= 0.5 ? 1 : tail >= 0.25 ? 0.5 : 0) + 0.2 * (gapMax <= 2 ? 1 : 0.4);
      const fit = clamp(1 - Math.abs(dur - ideal) / Math.max(1, max - floor), 0, 1);
      const relSum = seg.reduce((x, f, q) => x + rel[i + q].sum, 0), relV = clamp(relSum / nW, 0, 1);
      const score = round(100 * clamp((0.32 * richness + 0.24 * cohesion + 0.16 * complete + 0.16 * unitQ + 0.12 * fit) * (0.5 + 0.5 * relV), 0, 1), 1);
      if (score < minScore) { rej('score'); continue; }
      list.push({ i, j, s: units[i].s, e: units[j].e, dur, score, kinds, richness, cohesion, links, relV, gW, nW, gapMax, nUnits: seg.length, cues: { prog, arr, des, inf } });
    }
  }
  list.sort((x, y) => y.score - x.score || x.s - y.s);
  const picked = [], limit = Math.min(settings.numClips, 5), pickedToks = [];
  for (const c of list) {
    if (picked.length >= limit) break;
    const toks = tokenSet(units.slice(c.i, c.j + 1).map((u) => u.text).join(' '));
    if (picked.some((p) => Math.min(p.e, c.e) > Math.max(p.s, c.s) - 1 || jaccard(toks, pickedToks[picked.indexOf(p)]) > 0.5)) continue;
    picked.push(c); pickedToks.push(toks);
  }
  out.segments = picked.map((c, k) => {
    const b = refineBounds({ i: c.i, j: c.j }, units, words, duration, settings.maxDuration);
    const text = units.slice(c.i, c.j + 1).map((u) => u.text).join(' ');
    const first = units[c.i], last = units[c.j];
    const cw = (arr) => [...new Set(arr)].slice(0, 4);
    const seen = (set) => cw(words.slice(first.i0, last.i1 + 1).map((w) => cleanTok(w.w)).filter((t) => set.has(t)));
    const q = (arr) => ' (' + arr.map((x) => '“' + x + '”').join(', ') + ')';
    const reasons = [], caveats = [];
    const kind = (name) => c.kinds.find((x) => x.k === name);
    if (kind('Story progression')) reasons.push('Events move forward in sequence' + q(seen(new Set([...PROGRESS, ...STORY]))));
    if (kind('Arrival or reveal')) reasons.push('Someone or something arrives, appears or is revealed' + q(seen(ARRIVAL)));
    if (kind('Descriptive passage')) reasons.push('Describes the scene or how things look and sound' + q(seen(new Set([...DESCRIBE, ...words.slice(first.i0, last.i1 + 1).map((w) => cleanTok(w.w)).filter((t) => t.length > 4 && t.endsWith('ly') && !LY_NOT_ADVERB.has(t))]))));
    if (kind('Useful information')) reasons.push('Explanations, steps or figures' + q(seen(INFO)));
    if (kind('Question and answer')) reasons.push('Opens with a question and answers it');
    reasons.push(c.nUnits + ' complete sentence' + (c.nUnits === 1 ? '' : 's') + (c.nUnits > 1 ? ', ' + c.links + ' of ' + (c.nUnits - 1) + ' links stay on the same subject' : '') + '; starts on a fresh sentence and ends on a full stop');
    const introUnit = units.find((u, q2) => F[q2].meta && u.e <= first.s);
    if (introUnit) reasons.push('Starts after the intro talk (“' + introUnit.text.slice(0, 30) + '…”) and stops before any sign-off');
    const rawDur = round(b.end - b.start, 2);
    if (rawDur < settings.minDuration - 0.05) caveats.push('Shorter than your minimum length (' + round(rawDur, 1) + ' s, minimum ' + settings.minDuration + ' s): the only whole-sentence passages here are short.');
    let low = false;
    const gUnits = F.slice(c.i, c.j + 1).map((f, q2) => (f.garbled ? units[c.i + q2].text : null)).filter(Boolean);
    if (gUnits.length) { low = true; caveats.push('One sentence inside looks garbled by the recognizer (“' + gUnits[0].slice(0, 60) + (gUnits[0].length > 60 ? '…' : '') + '”), so the words may not be what was said.'); }
    if (c.relV < 0.9) { low = true; if (!gUnits.length) caveats.push('Transcript may be unreliable here (several weak signals).'); }
    if (out.transcript.smallModel) { low = true; caveats.push('The smaller, faster speech model was used, which makes more mistakes; check the words before posting.'); }
    if (c.gapMax >= 2) caveats.push('Contains a pause of ' + round(c.gapMax, 1) + ' s.');
    const strongKinds = c.kinds.filter((x) => x.v >= 0.5).length;
    const level = !low && c.relV >= 0.9 && strongKinds >= 2 && c.cohesion >= 0.75 && c.score >= 55 && rawDur >= settings.minDuration - 0.05 ? 'medium' : 'low';
    const why = [];
    if (level === 'low') {
      if (low) why.push('the transcript has signs of recognition problems');
      if (strongKinds < 2) why.push('only one clear kind of content');
      if (c.cohesion < 0.75) why.push('the sentences are only loosely linked');
      if (c.score < 55) why.push('a modest overall score');
      if (rawDur < settings.minDuration - 0.05) why.push('shorter than your minimum');
    } else why.push('clean sentences, a steady thread and no transcript warnings');
    caveats.push('A coherent segment, not a highlight: nothing here is unusually emotional, surprising or emphatic, and delivery and picture were not used as evidence.');
    return {
      id: 'g' + (k + 1), rank: k + 1, tier: 'coherent', start: b.start, end: b.end, duration: rawDur, score: c.score, evidence: 0,
      confidence: level, confidenceWhy: why, categories: c.kinds.map((x) => x.k).slice(0, 4), reasons: reasons.slice(0, 6), caveats,
      title: titleFrom(first.text), transcript: text, hook: first.text,
      signals: { richness: round(c.richness, 2), cohesion: round(c.cohesion, 2), reliability: round(c.relV, 2) }, seed: { i: c.i, j: c.j }
    };
  });
  if (!out.segments.length) {
    const rb = out.rejectedBy, W = [];
    if (out.transcript.garbledShare >= 0.3) W.push('The transcript looks too garbled to trust (' + Math.round(out.transcript.garbledShare * 100) + '% of the words sit in sentences with broken fragments or implausible wording), so no passage was offered as coherent.');
    if (!out.considered) W.push('No stretch of whole sentences fits between ' + round(floor, 1) + ' s and ' + round(Math.min(max, cap), 1) + ' s here (pauses of more than 3.5 s, or a very short video, end a passage).');
    else {
      const top = Object.entries(rb).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([k]) => k);
      const T = { 'intro-or-sign-off': 'they contain intro or sign-off talk', 'starts-mid-thought': 'they start on a connecting word or a pronoun that points back at something unseen', 'starts-mid-sentence': 'they start mid-sentence', 'ends-mid-sentence': 'they end mid-sentence', 'filler-edge': 'they open or close on filler', 'garbled-edge': 'they open or close on garbled speech', 'garbled': 'they are largely garbled', 'mostly-filler': 'they are mostly filler', 'mostly-silence': 'they are mostly silence', 'nothing-in-it': 'they contain no story, description, information or answer', 'no-common-thread': 'the sentences do not stay on one subject', 'score': 'they scored too low', 'too-short': 'they are a single short sentence', 'overlaps-other-clip': 'they overlap a clip already listed' };
      W.push('Every candidate passage was rejected: ' + top.map((k) => T[k] || k).join('; ') + '.');
    }
    out.why = W;
  }
  return out;
}

/*
  analyzeVideo → { mode, clips, weak, coherent, pool, stats }
  mode "transcript" (words available) or "audio-visual" (no transcript)
  clips : STRONG highlights (tier "strong"), or — without a transcript — loudness-only picks (tier "loudness-only"). May be empty.
  weak  : weaker candidates (tier "weak"): some evidence, a strong gate missed. Never used to pad the list.
  coherent : "best coherent segments" (tier "coherent"): only when there is a transcript and NO strong clip. Complete, self-contained passages
             (no intro / sign-off / mid-thought start / filler), each with a low or medium confidence and its reasons. Not highlights.
  stats.why : plain-language reasons, from measured numbers, when no strong clip was found.
*/
export function analyzeVideo({ words, loudness, scenes, visual, duration, settings, asr }) {
  if (!Array.isArray(scenes)) scenes = visual && visual.ran && Array.isArray(visual.cuts) ? visual.cuts : [];
  const hasText = Array.isArray(words) && words.length >= 5;
  const units = hasText ? buildUnits(words) : buildAudioUnits(loudness, duration);
  const mode = hasText ? 'transcript' : 'audio-visual';
  if (!units.length) return { mode, clips: [], weak: [], coherent: [], pool: [], stats: { units: 0, candidates: 0, note: 'No speech or sound activity was found in this video.', why: ['No speech or sound activity was found in this video.'] } };
  const cands = scoreCandidates({ units, words: hasText ? words : [], loudness, scenes, visual, duration, settings });
  const { clips, pool, weak } = selectClips(cands, { units, words: hasText ? words : [], duration, settings });
  const stats = { units: units.length, candidates: cands.length, words: hasText ? words.length : 0, scenes: (scenes || []).length, scenesUsed: Array.isArray(scenes) && scenes.length > 0, shiftsUsed: !!(visual && visual.ran && (visual.shifts || []).length), windows: loudness.rmsDb.length };
  const d = cands.diag;
  if (d) {
    const prof = INTENSITY[settings.intensity], tally = { evidence: 0, score: 0, content: 0, start: 0, end: 0 };
    let bestLift = null, bestEv = 0, bestVis = 0, bestVisPctl = 0;
    for (const c of cands) { const fr = failReason(c, prof, hasText, 'strong'); if (fr && tally[fr] !== undefined) tally[fr]++; if (bestLift === null || c.au.lift > bestLift) bestLift = c.au.lift; if (c.evidence > bestEv) bestEv = c.evidence; if (c.vis && c.vis.f > bestVis) bestVis = c.vis.f; if (c.vis && c.vis.pctl > bestVisPctl) bestVisPctl = c.vis.pctl; }
    stats.evidence = { baselineDb: d.baseline.base === null ? null : round(d.baseline.base, 1), spreadDb: round(d.baseline.spread, 1), bestLiftDb: bestLift === null ? null : round(bestLift, 1), bestEvidence: round(bestEv, 2), cues: d.cues, introOutroUnits: d.metaUnits, rejectedBy: tally, visual: Object.assign({}, d.visual, { bestVisualEvidence: round(bestVis, 2) }) };
    if (!clips.length) stats.why = whyNone(stats.evidence, hasText, tally, cands.length, stats.scenesUsed, stats.shiftsUsed);
  }
  // fallback tier: only when there is a transcript and no strong highlight. Kept apart from clips/weak, never mixed into them.
  let coherent = [];
  if (hasText) {
    if (clips.length) stats.coherent = { skipped: 'strong highlights were found' };
    else {
      const cs = coherentSegments({ units, words, loudness, duration, settings, asr, taken: [] });
      coherent = cs.segments;
      stats.coherent = { considered: cs.considered, rejectedBy: cs.rejectedBy, transcript: cs.transcript, found: coherent.length };
      if (!coherent.length) stats.coherentWhy = cs.why;
    }
  }
  return { mode, clips, weak, coherent, pool, stats };
}

function visualWhy(ev) {
  const v = ev.visual;
  if (!v) return null;
  if (!v.used) return 'Picture activity was not used: ' + v.reason + '.';
  return v.bestVisualEvidence >= 0.3 ? 'Some moments are visually busier than usual (pixel change only), but without matching speech evidence they cannot make a strong highlight.' : 'The picture changes at a fairly steady rate (median ' + Math.round(v.median * 1000) / 10 + '% of pixels per 0.5 s): no moment stands out visually (pixel change only; nothing in the image is recognised).';
}
function whyNone(ev, hasText, tally, nCands, scenesUsed, shiftsUsed) {
  const why = [];
  if (!nCands) {
    why.push('No passage of the requested length could be built: the speech and pauses found do not form a stretch of that length with whole sentences' + (hasText ? ' (a long run of words with no sentence ending, or a pause of more than 6 s, ends a passage).' : '.'));
    why.push(scenesUsed ? 'Scene cuts were detected, but a clip cannot be built from them alone.' : 'No scene cuts were available (see “Scene detection” for whether it ran).');
    return why;
  }
  if (ev.baselineDb === null) why.push('There is too little speech-level sound to judge how it is delivered.');
  else if (ev.bestLiftDb < 3) why.push('The delivery is steady: the speech level varies only about ' + ev.spreadDb + ' dB, and no passage is clearly louder or more emphatic than the rest (the best is ' + (ev.bestLiftDb >= 0 ? '+' : '') + ev.bestLiftDb + ' dB above normal).');
  else why.push('The most emphatic passage is only ' + ev.bestLiftDb + ' dB above this video’s normal speech level' + (hasText ? ', and loudness alone is never treated as a highlight.' : '.'));
  if (hasText) {
    const c = ev.cues, found = [];
    if (c.hookLines) found.push(c.hookLines + ' hook line(s)'); if (c.questions) found.push(c.questions + ' question(s)');
    if (c.emotion) found.push(c.emotion + ' emotion cue(s)'); if (c.surprise) found.push(c.surprise + ' surprise cue(s)'); if (c.humour) found.push(c.humour + ' humour cue(s)');
    if (c.info) found.push(c.info + ' explanation/number cue(s)'); if (c.story) found.push(c.story + ' narrative cue(s)');
    why.push(found.length ? 'Cues in the transcript: ' + found.join(', ') + ' — too few or too scattered to make a passage stand out.' : 'The transcript has no hook line, question, emotion, surprise, humour, step/number or story wording.');
    if (ev.introOutroUnits) why.push(ev.introOutroUnits + ' line(s) are intro or sign-off talk (“today I’m going to…”, “thank you”, “bye”), which are not clipped.');
    if (tally.start + tally.end) why.push('Some passages that had a little evidence were rejected because they start on a connecting word (“so”, “and”, “but”…) or end mid-sentence.');
  }
  why.push(scenesUsed ? 'Scene cuts were detected, but not enough to carry a clip.' : 'No hard scene cuts were found' + (shiftsUsed ? ' (gradual picture changes were found, but not enough to carry a clip)' : '') + '.');
  const vw = visualWhy(ev); if (vw) why.push(vw);
  return why;
}

/* next-best distinct alternative for one clip (the "regenerate" button) */
export function regenerateClip(analysis, clipId) {
  const idx = analysis.clips.findIndex((c) => c.id === clipId);
  if (idx < 0) return null;
  const others = analysis.clips.filter((c) => c.id !== clipId);
  const used = new Set(analysis.usedSeeds || []);
  used.add(analysis.clips[idx].seed.i + ':' + analysis.clips[idx].seed.j);
  for (let k = 0; k < analysis.pool.length; k++) {
    const p = analysis.pool[k];
    if (used.has(p.seed.i + ':' + p.seed.j)) continue;
    const clash = others.some((o) => Math.min(o.end, p.end) - Math.max(o.start, p.start) > 0);
    if (clash) continue;
    const old = analysis.clips[idx];
    analysis.pool.splice(k, 1);
    analysis.pool.push(old);                      // old pick goes back to the end of the pool
    analysis.usedSeeds = [...used];
    const next = Object.assign({}, p, { id: clipId, rank: old.rank });
    analysis.clips[idx] = next;
    return next;
  }
  return null;
}
