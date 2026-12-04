/*
  ClipGen AI · Phase 1 · sound check (pure JS, no model, no download, nothing uploaded).

  Question answered: "what kind of sound is this video's audio?"  → silence | ambient | music | speech | mixed | unclear,
  with the measured evidence, so the page can (a) skip the speech recogniser when there is no credible speech and
  (b) stop trusting words the recogniser invents over non-speech sound.

  HOW (plain signal measurements, per 0.5 s step with ~3 s of context):
    level            how loud (dBFS). Practically inaudible → "silence".
    modulation       share of the loudness fluctuation that sits at the syllable rate (2.5–6.5 Hz). Speech: high. Steady noise: low.
    depth            how much the loudness rises and falls (pauses, syllables). Speech: deep. Steady noise / drones: shallow.
    voiced + glide   share of frames with a clear pitch, and how smoothly that pitch glides. Speech: some pitched frames, pitch glides continuously.
    tonality         how much energy sits in narrow, persistent spectral peaks (notes, hum). Music: high. Noise: ~0.
    beat             regularity of loudness pulses at 0.3–1.2 s. Music with a beat: high.
  The numbers are shown, not hidden. Confidence is "high" only for silence (a direct measurement); everything else is capped at "medium".

  HONEST LIMITS (also repeated in the report):
    • These are hand-set heuristics. They were tested on SYNTHETIC sounds (tests/synth.mjs) only. They have NOT been validated on real recordings.
    • Speech over loud music, singing, crowd babble and speech in heavy noise can be called something else, or "unclear".
    • The gate that skips the speech recogniser is therefore deliberately cautious: it skips only when almost the whole video is silence/ambient
      AND no stretch looks speech-like. Anything doubtful still runs the recogniser. The user can force it on.
*/
export const AC = {
  rate: 16000, frame: 1024, hopEnv: 256, step: 0.5, context: 3.0, maxSpectralSeconds: 120,
  silenceDb: -62,                 // below this mean power (dBFS) a window is practically inaudible
  skipAmbientShare: 0.85,         // the recogniser is skipped only if at least this share of the time is silence/ambient …
  skipMaxSpeechScore: 0.35        // … and no stretch scores above this for speech
};
const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
const round = (x, d = 2) => { const p = Math.pow(10, d); return Math.round(x * p) / p; };

/* ---------- FFT (radix-2, in place) ---------- */
const fftCache = new Map();
function fftTables(n) {
  let t = fftCache.get(n);
  if (t) return t;
  const rev = new Uint32Array(n), bits = Math.log2(n);
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b); rev[i] = r; }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = -Math.sin((2 * Math.PI * i) / n); }
  t = { rev, cos, sin }; fftCache.set(n, t); return t;
}
export function fft(re, im) {
  const n = re.length, { rev, cos, sin } = fftTables(n);
  for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, stp = n / size;
    for (let i = 0; i < n; i += size) for (let j = 0, k = 0; j < half; j++, k += stp) {
      const a = i + j, b = a + half, tr = re[b] * cos[k] - im[b] * sin[k], ti = re[b] * sin[k] + im[b] * cos[k];
      re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
    }
  }
}

/* ---------- per-frame analysis ---------- */
function analyseFrames(pcm, rate, skip) {
  const N = AC.frame, hann = new Float64Array(N);
  for (let i = 0; i < N; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  const hop = N / 2 * skip, nFrames = Math.max(0, Math.floor((pcm.length - N) / hop) + 1);
  const bins = N / 2 + 1, P = new Float32Array(nFrames * bins), voiced = new Float32Array(nFrames), f0 = new Float32Array(nFrames), t = new Float32Array(nFrames), eDb = new Float32Array(nFrames);
  const re = new Float64Array(N), im = new Float64Array(N), re2 = new Float64Array(N), im2 = new Float64Array(N);
  const lagLo = Math.floor(rate / 400), lagHi = Math.min(N / 2 - 2, Math.floor(rate / 70));
  for (let f = 0; f < nFrames; f++) {
    const a = f * hop; let acc = 0;
    for (let i = 0; i < N; i++) { const v = pcm[a + i] * hann[i]; re[i] = v; im[i] = 0; acc += pcm[a + i] * pcm[a + i]; }
    eDb[f] = 10 * Math.log10(acc / N + 1e-12); t[f] = (a + N / 2) / rate;
    fft(re, im);
    let tot = 0;
    for (let k = 0; k < bins; k++) { const p = re[k] * re[k] + im[k] * im[k]; P[f * bins + k] = p; tot += p; }
    // pitch: autocorrelation = inverse transform of the power spectrum (the Hann taper makes the circular wrap negligible)
    if (eDb[f] > -70 && tot > 0) {
      for (let k = 0; k < N; k++) { const kk = k < bins ? k : N - k; re2[k] = P[f * bins + kk]; im2[k] = 0; }
      fft(re2, im2);
      const r0 = re2[0];
      // start after the first dip so a slowly decaying correlation (low rumble) is not mistaken for a pitch
      let m = lagLo; while (m < lagHi && !(re2[m] <= re2[m - 1] && re2[m] <= re2[m + 1])) m++;
      let best = 0, bl = 0;
      for (let l = m; l <= lagHi; l++) if (re2[l] > best && re2[l] >= re2[l - 1] && re2[l] >= re2[l + 1]) { best = re2[l]; bl = l; }
      const rr = r0 > 0 ? best / r0 : 0;
      voiced[f] = rr; f0[f] = rr >= 0.6 && bl ? rate / bl : 0;
    }
  }
  return { nFrames, bins, P, voiced, f0, t, eDb, hop };
}

/* ---------- window features ---------- */
function envelope(pcm, hopEnv) {
  const n = Math.floor(pcm.length / hopEnv), e = new Float64Array(n);
  for (let i = 0; i < n; i++) { let a = 0; for (let k = i * hopEnv, z = k + hopEnv; k < z; k++) a += pcm[k] * pcm[k]; e[i] = a / hopEnv; }
  return e;
}
function modulation(env, a, b, envRate) {          // env = mean-square per block; returns { syl, cv, depthDb, beat }
  const n = b - a; if (n < 16) return { syl: 0, cv: 0, depthDb: 0, beat: 0, n };
  const amp = new Float64Array(n); let mean = 0;
  for (let i = 0; i < n; i++) { amp[i] = Math.sqrt(env[a + i]); mean += amp[i]; }
  mean /= n;
  let varr = 0; for (let i = 0; i < n; i++) varr += (amp[i] - mean) * (amp[i] - mean);
  const cv = mean > 1e-9 ? Math.sqrt(varr / n) / mean : 0;
  const lg = Array.from(env.subarray(a, b), (v) => 10 * Math.log10(v + 1e-12)).sort((x, y) => x - y);
  const depthDb = lg[Math.floor(0.9 * (n - 1))] - lg[Math.floor(0.1 * (n - 1))];
  // modulation spectrum of the amplitude envelope, 0.5–16 Hz in 0.5 Hz steps (direct DFT: ~32 bins × ≤200 samples)
  let tot = 0, syl = 0;
  for (let fHz = 0.5; fHz <= 16; fHz += 0.5) {
    let c = 0, s = 0; const w = (2 * Math.PI * fHz) / envRate;
    for (let i = 0; i < n; i++) { const v = amp[i] - mean; c += v * Math.cos(w * i); s += v * Math.sin(w * i); }
    const pw = c * c + s * s; tot += pw; if (fHz >= 2.5 && fHz <= 6.5) syl += pw;
  }
  const sylShare = tot > 0 ? syl / tot : 0;
  // beat: strongest autocorrelation of the loudness-onset curve at 0.3–1.2 s
  const on = new Float64Array(n); let om = 0;
  for (let i = 1; i < n; i++) { const d = Math.log(amp[i] + 1e-6) - Math.log(amp[i - 1] + 1e-6); on[i] = d > 0 ? d : 0; om += on[i]; }
  om /= n; let r0 = 0; for (let i = 0; i < n; i++) { on[i] -= om; r0 += on[i] * on[i]; }
  let beat = 0;
  if (r0 > 1e-9) for (let lag = Math.round(0.3 * envRate); lag <= Math.round(1.2 * envRate) && lag < n / 2; lag++) { let r = 0; for (let i = lag; i < n; i++) r += on[i] * on[i - lag]; r /= r0; if (r > beat) beat = r; }
  return { syl: sylShare, cv, depthDb, beat: clamp(beat, 0, 1), n };
}
function tonality(F, f0i, f1i) {                    // share of spectral energy in narrow, persistent peaks (window-average spectrum)
  const { P, bins } = F, A = new Float64Array(bins); let cnt = 0;
  for (let f = f0i; f < f1i; f++) { for (let k = 0; k < bins; k++) A[k] += P[f * bins + k]; cnt++; }
  if (!cnt) return 0;
  const lo = 5, hi = Math.min(bins - 2, 384), L = new Float64Array(bins);   // ≈ 80 Hz – 6 kHz
  for (let k = lo; k <= hi; k++) L[k] = 10 * Math.log10(A[k] / cnt + 1e-18);
  let tot = 0, peak = 0;
  const win = [];
  for (let k = lo; k <= hi; k++) {
    win.length = 0; for (let j = Math.max(lo, k - 9); j <= Math.min(hi, k + 9); j++) win.push(L[j]);
    win.sort((a, b) => a - b); const med = win[win.length >> 1];
    const e = A[k] / cnt; tot += e;
    if (L[k] - med >= 6 && L[k] >= L[k - 1] && L[k] >= L[k + 1]) peak += e + (k > lo ? A[k - 1] / cnt : 0) + (k < hi ? A[k + 1] / cnt : 0);
  }
  return tot > 0 ? clamp(peak / tot) : 0;
}

function spectralExtras(F, f0i, f1i, rate) {       // mid: share of energy in the speech band (300–3400 Hz) of 60–8000 Hz · flux: how much the spectrum changes over the window
  const { P, bins } = F, hz = rate / AC.frame, k60 = Math.ceil(60 / hz), k300 = Math.ceil(300 / hz), k3400 = Math.floor(3400 / hz), k8k = Math.min(bins - 1, Math.floor(8000 / hz));
  const n = f1i - f0i; if (n < 2) return { mid: 0, flux: 0 };
  let mid = 0, tot = 0; const nb = Math.min(6, Math.max(2, Math.floor(n / 4))), blocks = [];
  for (let b = 0; b < nb; b++) { const a = f0i + Math.floor((b * n) / nb), z = f0i + Math.floor(((b + 1) * n) / nb), v = new Float64Array(k8k - 5 + 1); for (let f = a; f < z; f++) for (let k = 5; k <= k8k; k++) v[k - 5] += Math.sqrt(P[f * bins + k]); blocks.push(v); }
  for (let f = f0i; f < f1i; f++) for (let k = k60; k <= k8k; k++) { const e = P[f * bins + k]; tot += e; if (k >= k300 && k <= k3400) mid += e; }
  let sim = 0, c = 0;
  for (let b = 1; b < blocks.length; b++) { let d = 0, x = 0, y = 0; for (let i = 0; i < blocks[b].length; i++) { d += blocks[b][i] * blocks[b - 1][i]; x += blocks[b][i] * blocks[b][i]; y += blocks[b - 1][i] * blocks[b - 1][i]; } if (x > 0 && y > 0) { sim += d / Math.sqrt(x * y); c++; } }
  return { mid: tot > 0 ? mid / tot : 0, flux: c ? 1 - sim / c : 0 };
}

/* ---------- classification ---------- */
function classify(w) {
  if (w.levelDb < AC.silenceDb) return { cls: 'silence', speech: 0, music: 0, conf: 1 };
  const s1 = clamp((w.syl - 0.22) / 0.25), s2 = clamp((w.cv - 0.5) / 0.4), s3 = clamp(w.voicedFrac / 0.25), s4 = w.glide === null ? 0.5 : clamp((w.glide - 0.1) / 0.4);
  let speech = 0.3 * s1 + 0.35 * s2 + 0.25 * s3 + 0.1 * s4;
  if (Math.min(s1, s2) < 0.15) speech *= 0.5;                  // speech needs BOTH a syllable rhythm and real pauses/dips
  speech *= 0.3 + 0.7 * clamp((w.mid - 0.15) / 0.3);          // speech keeps most of its energy in the voice band; thumps, rumble and hum do not
  speech *= 0.3 + 0.7 * clamp(w.voicedFrac / 0.12);           // …and speech has a pitched voice: rhythmic bursts with no pitch (chewing, rustling, footsteps) are not speech
  const m1 = clamp((w.tonal - 0.12) / 0.3), m2 = 1 - clamp((w.cv - 0.35) / 0.4), m3 = clamp((w.beat - 0.25) / 0.35);
  let music = 0.45 * m1 + 0.2 * m2 + 0.2 * m3 + 0.15 * clamp(w.flux / 0.06);
  if (m1 < 0.2) music *= 0.4;                                  // music needs sustained tones
  if (w.beat < 0.3 && w.flux < 0.012) music *= 0.3;            // one unchanging tone / hum is not music: nothing changes and there is no beat
  if (w.mid < 0.15) music *= 0.25;                             // nor is a low thump or rumble: music has energy in the voice band
  let cls;
  if (speech >= 0.55 && speech > music + 0.1) cls = 'speech';
  else if (music >= 0.5 && music >= speech) cls = 'music';
  else if (speech < 0.3 && music < 0.3) cls = 'ambient';
  else cls = 'unclear';
  const margin = cls === 'speech' ? speech - music : cls === 'music' ? music - speech : cls === 'ambient' ? 0.5 - Math.max(speech, music) : 0;
  return { cls, speech: round(speech), music: round(music), conf: clamp(0.35 + margin) };
}

/**
 * classifyAudio(pcm, rate) → {
 *   method, seconds, windows:[{t, cls, speech, music}], shares:{silence, ambient, music, speech, unclear},
 *   overall: 'silence'|'ambient'|'music'|'speech'|'mixed'|'unclear', confidence: 'high'|'medium'|'low', confidenceValue,
 *   speechSeconds, maxSpeechScore, features:{…medians}, evidence:[…], caveat
 * }
 */
export function classifyAudio(pcm, rate = AC.rate) {
  const seconds = pcm.length / rate;
  const out = { method: 'dsp-v2', seconds: round(seconds, 2), windows: [], shares: { silence: 0, ambient: 0, music: 0, speech: 0, unclear: 0 }, overall: 'unclear', confidence: 'low', confidenceValue: 0, speechSeconds: 0, speechLikeSeconds: 0, maxSpeechScore: 0, features: {}, evidence: [], caveat: 'Heuristic signal measurements, tested on synthetic sounds only — not validated on real recordings.' };
  if (!pcm.length || seconds < 1.5) { out.evidence.push('Too little audio (' + round(seconds, 1) + ' s) to classify.'); out.speech = { method: 'dsp', verdict: 'uncertain', credibleSeconds: 0, runs: [], maxScore: 0, reason: 'Too little audio (' + round(seconds, 1) + ' s) to tell whether it contains speech.' }; return out; }
  const skip = Math.max(1, Math.ceil(seconds / AC.maxSpectralSeconds));
  const env = envelope(pcm, AC.hopEnv), envRate = rate / AC.hopEnv, F = analyseFrames(pcm, rate, skip);
  const nStep = Math.max(1, Math.round(seconds / AC.step)), feats = [];
  for (let j = 0; j < nStep; j++) {
    const c = j * AC.step + AC.step / 2, a0 = Math.max(0, c - AC.context / 2), b0 = Math.min(seconds, c + AC.context / 2);
    const ea = Math.floor(a0 * envRate), eb = Math.min(env.length, Math.ceil(b0 * envRate));
    let ms = 0; for (let i = ea; i < eb; i++) ms += env[i];
    const levelDb = 10 * Math.log10(ms / Math.max(1, eb - ea) + 1e-12);
    const f0i = lowerBound(F.t, a0), f1i = lowerBound(F.t, b0);
    const m = modulation(env, ea, eb, envRate);
    // pitched frames: among frames that are not much quieter than the window's loudest (so pauses do not dilute the share)
    let mx = -200; for (let f = f0i; f < f1i; f++) if (F.eDb[f] > mx) mx = F.eDb[f];
    let act = 0, vo = 0; const track = [];
    for (let f = f0i; f < f1i; f++) if (F.eDb[f] > mx - 25 && F.eDb[f] > -68) { act++; if (F.f0[f] > 0) { vo++; track.push(f); } }
    let glide = null;
    if (skip === 1 && track.length >= 6) { const d = []; for (let q = 1; q < track.length; q++) if (track[q] === track[q - 1] + 1) d.push(Math.abs(12 * Math.log2(F.f0[track[q]] / F.f0[track[q - 1]]))); if (d.length >= 4) { d.sort((a, b) => a - b); glide = d[d.length >> 1]; } }
    const ex = spectralExtras(F, f0i, f1i, rate);
    const beat = m.beat * clamp((m.cv - 0.05) / 0.15);   // a beat needs real loudness pulses; a flat envelope has none
    const w = { t: round(c, 2), levelDb: round(levelDb, 1), syl: m.syl, cv: m.cv, depthDb: m.depthDb, beat, mid: ex.mid, flux: ex.flux, voicedFrac: act ? vo / act : 0, glide, tonal: tonality(F, f0i, f1i), n: m.n };
    feats.push(w);
    const k = classify(w);
    out.windows.push({ t: w.t, cls: k.cls, speech: k.speech, music: k.music, voiced: round(w.voicedFrac, 2) });
    w.k = k;
  }
  const n = feats.length, share = (cls) => out.windows.filter((w) => w.cls === cls).length / n;
  for (const c of Object.keys(out.shares)) out.shares[c] = round(share(c), 2);
  out.speechSeconds = round(out.windows.filter((w) => w.cls === 'speech').length * AC.step, 1);
  // a stretch counts only if it lasts: smooth the speech score over three steps before taking the maximum
  const sp = out.windows.map((w) => w.speech), sm = sp.map((_, i) => (sp[Math.max(0, i - 1)] + sp[i] + sp[Math.min(n - 1, i + 1)]) / 3);
  out.maxSpeechScore = round(Math.max(...sm), 2);
  out.speechLikeSeconds = round(sm.filter((v) => v >= 0.5).length * AC.step, 1);          // lasting stretches that score as speech-like, whatever label won the window
  const med = (k, only) => { const v = feats.filter((w) => !only || w.k.cls !== 'silence').map((w) => w[k]).filter((x) => x !== null && Number.isFinite(x)).sort((a, b) => a - b); return v.length ? v[v.length >> 1] : null; };
  const meanDb = 10 * Math.log10(feats.reduce((a, w) => a + Math.pow(10, w.levelDb / 10), 0) / n + 1e-12);
  out.features = { meanLevelDb: round(meanDb, 1), modulation: round(med('syl', true) ?? 0, 2), depth: round(med('cv', true) ?? 0, 2), tonality: round(med('tonal', true) ?? 0, 2), beat: round(med('beat', true) ?? 0, 2), voiceBand: round(med('mid', true) ?? 0, 2), spectralChange: round(med('flux', true) ?? 0, 3), voicedShare: round(med('voicedFrac', true) ?? 0, 2), glideSemitones: med('glide', true) === null ? null : round(med('glide', true), 2) };
  const S = out.shares, quiet = S.silence + S.ambient;
  const likeShare = out.speechLikeSeconds / (n * AC.step);
  if (S.speech >= 0.15 || out.speechSeconds >= 4 || likeShare >= 0.15 || out.speechLikeSeconds >= 4) out.overall = S.speech >= 0.5 || likeShare >= 0.5 ? 'speech' : 'mixed';
  else if (S.music >= 0.5) out.overall = 'music';
  else if (quiet >= 0.6) out.overall = S.silence >= 0.8 ? 'silence' : 'ambient';
  else out.overall = 'unclear';
  // confidence: silence is a direct level measurement; everything else is a heuristic and stays at medium at best
  const wc = out.windows.length ? feats.reduce((a, w) => a + w.k.conf, 0) / n : 0;
  out.confidenceValue = round(wc, 2);
  out.confidence = out.overall === 'silence' ? (S.silence >= 0.9 ? 'high' : 'medium') : out.overall === 'unclear' ? 'low' : wc >= 0.6 && Math.max(S.speech, S.music, quiet) >= 0.7 ? 'medium' : 'low';
  out.speech = dspSpeechVerdict(out);
  // the label must not claim more than the verdict: "speech"/"mixed" only when the speech verdict is credible, otherwise it is "unclear"
  if ((out.overall === 'speech' || out.overall === 'mixed') && out.speech.verdict !== 'credible') { out.overall = 'unclear'; out.confidence = 'low'; out.confidenceValue = Math.min(out.confidenceValue || 0.3, 0.3); }
  // evidence, from the numbers
  const F2 = out.features, pct = (x) => Math.round(x * 100) + '%';
  out.evidence.push('Average level ' + F2.meanLevelDb + ' dBFS; ' + pct(S.silence) + ' of the time is practically inaudible (below ' + AC.silenceDb + ' dBFS).');
  if (out.overall === 'silence') out.evidence.push('Nearly all of the audio is below the audible floor: there is no sound to classify.');
  if (out.overall === 'ambient') out.evidence.push('Steady, noise-like sound: no syllable-rate rhythm (' + F2.modulation + '; speech is usually above 0.3), no persistent tones (tonality ' + F2.tonality + '), loudness varies little (depth ' + F2.depth + ').');
  if (out.overall === 'music') out.evidence.push('Sustained tones (tonality ' + F2.tonality + ') with ' + (F2.beat >= 0.4 ? 'a regular beat (' + F2.beat + ')' : 'no strong speech rhythm (modulation ' + F2.modulation + ')') + '.');
  if (out.overall === 'speech' || out.overall === 'mixed') out.evidence.push(pct(Math.max(S.speech, out.speechLikeSeconds / (n * AC.step))) + ' of the time (' + Math.max(out.speechSeconds, out.speechLikeSeconds) + ' s) has a syllable-like rhythm (modulation ' + F2.modulation + '), pauses and dips in loudness (depth ' + F2.depth + ')' + (F2.voicedShare ? ' and pitched sound (' + pct(F2.voicedShare) + ' of active frames)' : '') + '.');
  if (out.overall === 'mixed') out.evidence.push('Also: ' + ['music', 'ambient', 'silence', 'unclear'].filter((c) => S[c] >= 0.1).map((c) => pct(S[c]) + ' ' + c).join(', ') + '.');
  if (out.overall === 'unclear') out.evidence.push('The measurements do not clearly match speech, music or plain noise (shares: ' + Object.entries(S).map(([k, v]) => k + ' ' + pct(v)).join(', ') + ').');
  return out;
}
/**
 * Speech verdict from the plain signal measurements alone (used when the sound model is not available). Deliberately strict: rhythm and
 * loudness changes are NOT speech. Credible speech needs lasting runs of windows that score as speech AND carry a pitched voice.
 *   credible  ≥ 4 s in runs of ≥ 6 consecutive speech windows (3 s) with pitched sound, ≥ 15 % of the clip (or ≥ 10 s)
 *   none      practically everything is silence/ambient and nothing scores as speech
 *   uncertain everything else
 */
export function dspSpeechVerdict(k) {
  const W = k.windows, n = W.length, hop = AC.step, ok = (w) => w.cls === 'speech' && (w.voiced || 0) >= 0.1;
  const runs = [];
  for (let i = 0; i < n;) { if (!ok(W[i])) { i++; continue; } let j = i; while (j + 1 < n && ok(W[j + 1])) j++; if (j - i + 1 >= 6) runs.push({ s: round(W[i].t - hop / 2, 1), e: round(W[j].t + hop / 2, 1), windows: j - i + 1 }); i = j + 1; }
  const credibleSeconds = round(runs.reduce((a, r) => a + r.windows * hop, 0), 1), seconds = n * hop;
  const quiet = k.shares.silence + k.shares.ambient;
  let verdict, reason;
  if (credibleSeconds >= 4 && (credibleSeconds / Math.max(seconds, 1) >= 0.15 || credibleSeconds >= 10)) { verdict = 'credible'; reason = 'Lasting speech-like sound with a pitched voice: ' + credibleSeconds + ' s in ' + runs.length + ' stretch(es). (Simple signal check; the sound model was not used.)'; }
  else if (n && quiet >= AC.skipAmbientShare && k.maxSpeechScore < AC.skipMaxSpeechScore && k.speechSeconds < 1.5 && (k.speechLikeSeconds || 0) < 1.5) { verdict = 'none'; reason = 'Practically everything is ' + (k.overall === 'silence' ? 'silent' : 'silence or steady noise') + ' and nothing sounds like speech (best speech score ' + k.maxSpeechScore + '). (Simple signal check; the sound model was not used.)'; }
  else { verdict = 'uncertain'; reason = 'The simple signal check cannot tell whether this is speech: ' + (credibleSeconds ? credibleSeconds + ' s of lasting pitched speech-like sound is below the bar (needs ≥ 4 s and ≥ 15% of the clip)' : 'no lasting stretch of speech-like sound with a pitched voice') + '; rhythm and loudness changes alone are not accepted as speech. (Sound model not used.)'; }
  return { method: 'dsp', verdict, credibleSeconds, runs, maxScore: k.maxSpeechScore, reason };
}
function lowerBound(a, x) { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < x) lo = m + 1; else hi = m; } return lo; }

/**
 * decideAsr(sound, { force }) → { runAsr, credibleSpeech: 'yes'|'no'|'unclear', reason }
 * Speech recognition runs ONLY when the sound check found CREDIBLE speech (sound.speech.verdict === 'credible'), or when the user forces it.
 * Uncertain → skipped. Rhythm, pitch or loudness alone never start it.
 */
export function decideAsr(sound, { force = false } = {}) {
  const sp = sound.speech || { verdict: 'uncertain', reason: 'No speech verdict was available.' };
  const credibleSpeech = sp.verdict === 'credible' ? 'yes' : sp.verdict === 'none' ? 'no' : 'unclear';
  if (force) return { runAsr: true, credibleSpeech, forced: true, reason: 'Speech recognition was forced on by you' + (sp.verdict === 'credible' ? '' : ' although the sound check did not find credible speech (' + sp.verdict + ')') + '.' };
  if (sp.verdict === 'credible') return { runAsr: true, credibleSpeech, forced: false, reason: sp.reason };
  return { runAsr: false, credibleSpeech, forced: false, reason: (sp.verdict === 'none' ? 'No credible speech, so speech recognition was skipped (it invents text on audio like this). ' : 'Speech is not clearly present, so speech recognition was skipped by default (it invents text on audio like this). ') + sp.reason + ' Tick “Always run speech recognition” to run it anyway.' };
}

/** one line for the verdict / report */
export function soundLine(sound, decision) {
  if (!sound) return 'Sound check: not run.';
  const label = { silence: 'silence', ambient: 'ambient noise (no speech or music)', music: 'music or other tonal sound', speech: 'speech', mixed: 'speech mixed with other sound', unclear: 'unclear' }[sound.overall];
  return 'Sound check: ' + label + ' — ' + sound.confidence + ' confidence' + (sound.overall === 'silence' ? ' (measured level)' : ' (heuristic)') + '. ' + sound.evidence.slice(0, 2).join(' ') + (decision && !decision.runAsr ? ' ' + decision.reason : '');
}
