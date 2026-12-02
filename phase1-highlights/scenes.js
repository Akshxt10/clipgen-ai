/*
  ClipGen AI · Phase 1 · highlights · scene-change detection (on this device, from the real picture).

  How: the video is opened in a normal <video> element (the browser's own decoder, nothing is copied or uploaded). At a handful of
  moments the picture is drawn onto a tiny 64×36 canvas and kept as 2304 grey values. Two neighbouring samples that look completely
  different (large average pixel change AND a different brightness histogram) are a scene cut. At most 150 samples are taken, only
  ~350 KB is kept, and the whole step has a time budget. If the browser cannot seek or read frames, the result says so — the caller must
  never claim scene detection ran unless status is 'ok' or 'partial'.

  What this does NOT do: it does not understand what is in the picture (faces, action, people). It only notices that the picture changed.

  Pure helpers (planSamples, frameStats, detectCuts, summarize) are tested in Node; sampleVideo is the browser part.
*/
export const SCENE_LIMITS = {
  gw: 64, gh: 36,            // sample size
  minStep: 0.5,              // seconds between samples (never denser)
  maxStep: 3,                // never coarser than this when thinning to meet the time budget
  maxSamples: 150,           // hard cap on stored frames
  budgetMs: 75000,           // whole step
  seekTimeoutMs: 4000,       // one seek
  loadTimeoutMs: 15000,      // opening the video
  probeAfter: 6              // samples measured before deciding whether the step fits the budget
};
export const ACT = { pixel: 24, shiftHist: 0.30, shiftWindowSec: 2, shiftMerge: 2, shiftNearCut: 1.5, minPoints: 8, staticMax: 0.01 };   // pixel: a grey change of at least 24/255 counts as "changed"
export const CUT = { mad: 0.14, hist: 0.30, rel: 2.5, merge: 1.0 };   // thresholds: see detectCuts; tuned on synthetic videos (tests/scenes.page.test.mjs)

const round2 = (x) => Math.round(x * 100) / 100;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

/** Times (seconds, on the analysed clock) to sample. Evenly spread, never denser than minStep, never more than maxSamples. */
export function planSamples(duration, limits = SCENE_LIMITS, step) {
  if (!(duration > 0)) return [];
  const st = clamp(step || Math.max(limits.minStep, duration / limits.maxSamples), limits.minStep, limits.maxStep > limits.minStep ? Math.max(limits.maxStep, duration / limits.maxSamples) : limits.minStep);
  const out = [];
  for (let t = 0; t < duration - 0.05 && out.length < limits.maxSamples; t += st) out.push(round2(t));
  return out;
}

/** frame = Uint8Array of grey values 0–255. Returns { mad: mean absolute difference 0–1, hist: 16-bin histogram distance 0–1, mean }. */
export function frameStats(a, b) {
  const n = Math.min(a.length, b.length);
  if (!n) return { mad: 0, hist: 0 };
  let sum = 0; const ha = new Float64Array(16), hb = new Float64Array(16);
  for (let i = 0; i < n; i++) { sum += Math.abs(a[i] - b[i]); ha[a[i] >> 4]++; hb[b[i] >> 4]++; }
  let d = 0; for (let k = 0; k < 16; k++) d += Math.abs(ha[k] - hb[k]);
  return { mad: sum / n / 255, hist: d / (2 * n) };
}
export const meanOf = (f) => { let s = 0; for (let i = 0; i < f.length; i++) s += f[i]; return f.length ? s / f.length : 0; };

const median = (arr) => { if (!arr.length) return 0; const s = [...arr].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

/**
 * samples = [{ t, f: Uint8Array }] in time order. A cut sits between two neighbouring samples when
 *   - the average pixel change is at least CUT.mad AND the brightness histogram changed by at least CUT.hist, AND
 *   - the change is clearly larger than what is normal around it (CUT.rel × the local median), so a continuous pan or handheld shake
 *     (large change everywhere) is not a string of cuts.
 * The cut time is the middle between the two samples. Cuts closer than CUT.merge seconds are merged.
 */
export function detectCuts(samples, opts = {}) {
  const T = Object.assign({}, CUT, opts);
  const d = [];
  for (let i = 1; i < samples.length; i++) { const s = frameStats(samples[i - 1].f, samples[i].f); d.push({ t: (samples[i - 1].t + samples[i].t) / 2, mad: s.mad, hist: s.hist }); }
  const cuts = [];
  for (let i = 0; i < d.length; i++) {
    const near = []; for (let k = Math.max(0, i - 4); k <= Math.min(d.length - 1, i + 4); k++) if (k !== i) near.push(d[k].mad);
    const local = median(near);
    if (d[i].mad >= T.mad && d[i].hist >= T.hist && d[i].mad >= T.rel * local) {
      if (cuts.length && d[i].t - cuts[cuts.length - 1] < T.merge) continue;
      cuts.push(round2(d[i].t));
    }
  }
  return cuts;
}

/**
 * VISUAL ACTIVITY over time (not only hard cuts). For every pair of neighbouring samples: the share of the 64×36 pixels whose grey value
 * changed by at least ACT.pixel (a = 0..1), scaled to a 0.5 s step so a thinned sampling is comparable. This is PIXEL CHANGE ONLY:
 * it cannot tell a person from a game character, or an action from a camera shake. It is only useful relative to the rest of the same video.
 * Returns [{ t, a }] with t = the middle between the two samples.
 */
export function activitySeries(samples) {
  const out = [];
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1].f, b = samples[i].f, n = Math.min(a.length, b.length), dt = Math.max(0.05, samples[i].t - samples[i - 1].t);
    let c = 0; for (let k = 0; k < n; k++) if (Math.abs(a[k] - b[k]) >= ACT.pixel) c++;
    let share = n ? c / n : 0;
    if (dt > 0.55) share = 1 - Math.pow(1 - Math.min(0.999, share), 0.5 / dt);
    out.push({ t: round2((samples[i - 1].t + samples[i].t) / 2), a: Math.round(share * 1000) / 1000 });
  }
  return out;
}
export function activityStats(series) {
  if (!series.length) return { n: 0, median: 0, p90: 0, max: 0 };
  const v = series.map((x) => x.a).sort((x, y) => x - y);
  return { n: v.length, median: v[Math.floor(v.length * 0.5)], p90: v[Math.min(v.length - 1, Math.floor(v.length * 0.9))], max: v[v.length - 1] };
}

/**
 * GRADUAL SHIFTS: the look of the picture (its brightness histogram) is clearly different over the next ~2 s than over the previous ~2 s,
 * without a hard cut — a fade, a dissolve, a change of place. A pan or constant movement over similar material does not change the histogram,
 * so it does not count. Shifts within ACT.shiftNearCut s of a hard cut are not repeated here.
 */
export function detectShifts(samples, cuts = [], opts = {}) {
  const T = Object.assign({}, ACT, opts), hist = (f) => { const h = new Float64Array(16); for (let i = 0; i < f.length; i++) h[f[i] >> 4]++; for (let k = 0; k < 16; k++) h[k] /= f.length || 1; return h; };
  const H = samples.map((x) => hist(x.f));
  const avg = (a, b) => { const o = new Float64Array(16); for (let i = a; i < b; i++) for (let k = 0; k < 16; k++) o[k] += H[i][k]; for (let k = 0; k < 16; k++) o[k] /= Math.max(1, b - a); return o; };
  const dist = [];
  for (let i = 1; i < samples.length; i++) {
    const t = samples[i].t;
    let a = i - 1; while (a > 0 && t - samples[a - 1].t <= T.shiftWindowSec) a--;
    let b = i; while (b < samples.length - 1 && samples[b + 1].t - samples[i].t < T.shiftWindowSec) b++;
    if (i - a < 2 || b - i < 1) { dist.push({ t: (samples[i - 1].t + t) / 2, d: 0 }); continue; }
    const x = avg(a, i), y = avg(i, b + 1); let d = 0; for (let k = 0; k < 16; k++) d += Math.abs(x[k] - y[k]);
    dist.push({ t: (samples[i - 1].t + t) / 2, d: d / 2 });
  }
  const out = [];
  for (let i = 0; i < dist.length; i++) {
    if (dist[i].d < T.shiftHist) continue;
    let peak = true; for (let k = Math.max(0, i - 4); k <= Math.min(dist.length - 1, i + 4); k++) if (dist[k].d > dist[i].d) peak = false;
    if (!peak) continue;
    if (cuts.some((c) => Math.abs(c - dist[i].t) < T.shiftNearCut)) continue;
    if (out.length && dist[i].t - out[out.length - 1] < T.shiftMerge) continue;
    out.push(round2(dist[i].t));
  }
  return out;
}

/**
 * A single picture that differs completely from BOTH neighbours while those two look alike is a decoder glitch (a frame that was not painted yet,
 * a black or half-decoded frame), not a scene. Such samples are removed before cuts and activity are measured, and counted so the report can say so.
 * A real cut keeps the new look afterwards, so it is never removed.
 */
export function dropGlitches(samples) {
  const share = (a, b) => { const n = Math.min(a.length, b.length); let c = 0; for (let k = 0; k < n; k++) if (Math.abs(a[k] - b[k]) >= ACT.pixel) c++; return n ? c / n : 0; };
  const keep = [], dropped = [];
  for (let i = 0; i < samples.length; i++) {
    const prev = keep.length ? keep[keep.length - 1] : null, next = samples[i + 1];
    if (prev && next) {
      const dp = share(prev.f, samples[i].f), dn = share(samples[i].f, next.f);
      if (dp >= 0.4 && dn >= 0.4 && share(prev.f, next.f) <= 0.5 * Math.min(dp, dn)) { dropped.push(samples[i].t); continue; }
    }
    keep.push(samples[i]);
  }
  return { samples: keep, dropped };
}

/** All frames identical to nothing but black = the browser did not really give us the picture. */
export function framesLookBlank(samples) { return samples.length > 0 && samples.every((s) => { for (let i = 0; i < s.f.length; i++) if (s.f[i] > 2) return false; return true; }); }

/**
 * Result object used by the page and the report. status:
 *   'ok'          every planned moment was sampled
 *   'partial'     stopped early (time budget / cancel); cuts are only for the part that was sampled
 *   'unavailable' this browser could not seek or read pictures (reason says why) — no scene claims
 *   'failed'      an unexpected error — no scene claims
 *   'skipped'     not run (the user turned it off)
 */
export function summarize(status, o = {}) {
  const r = { status, ran: status === 'ok' || status === 'partial', cuts: o.cuts || [], shifts: o.shifts || [], activity: o.activity || [], samples: o.samples || 0, planned: o.planned || 0, stepSec: o.stepSec || null, coveredSec: o.coveredSec || 0, durationSec: o.durationSec || 0, ms: Math.round(o.ms || 0), reason: o.reason || '', glitches: o.glitches || 0 };
  if (!r.ran) { r.cuts = []; r.shifts = []; r.activity = []; }
  r.activityStats = activityStats(r.activity);
  const as = r.activityStats, pct = (x) => (Math.round(x * 1000) / 10) + '%';
  const gl = r.glitches ? ' (' + r.glitches + ' unreadable frame(s) ignored)' : '';
  const extra = r.ran ? gl + ', ' + r.shifts.length + ' gradual change(s); picture activity (pixels that changed, per 0.5 s): median ' + pct(as.median) + ', busiest 10% above ' + pct(as.p90) + ', max ' + pct(as.max) + ' — pixel change only, nothing in the image is recognised' : '';
  r.text = status === 'ok' ? 'ran: ' + r.samples + ' pictures every ' + r.stepSec + ' s over ' + round2(r.coveredSec) + ' s → ' + r.cuts.length + ' scene cut(s)' + extra
    : status === 'partial' ? 'ran partly: ' + r.samples + ' of ' + r.planned + ' pictures (' + round2(r.coveredSec) + ' of ' + round2(r.durationSec) + ' s) → ' + r.cuts.length + ' scene cut(s) in that part' + extra + '; ' + r.reason
    : status === 'skipped' ? 'not run: ' + (r.reason || 'turned off')
    : status === 'unavailable' ? 'not run: this browser could not read the picture (' + r.reason + '); no scene information was used'
    : 'failed: ' + r.reason + '; no scene information was used';
  return r;
}

/**
 * Browser part. env = { createVideo(), createCanvas(w,h), now(), seek(video,t,timeoutMs) } can be replaced in tests.
 * o = { url, start, duration, limits, onProgress(frac,text), isCancelled() }.  `start` is where the analysed part begins in the file.
 * Never throws: every problem becomes a summarize('unavailable' | 'failed' | 'partial').
 */
export async function sampleVideo(o, env = browserEnv()) {
  const L = Object.assign({}, SCENE_LIMITS, o.limits), t0 = env.now();
  const dur = o.duration, base = o.start || 0;
  let video = null;
  try {
    video = env.createVideo();
    try { await env.load(video, o.url, L.loadTimeoutMs); }
    catch (e) { return summarize('unavailable', { reason: e && e.message ? e.message : String(e), durationSec: dur, ms: env.now() - t0 }); }
    const vd = Number.isFinite(video.duration) ? video.duration : null;
    if (vd !== null && vd < base + Math.min(dur, 1)) return summarize('unavailable', { reason: 'the video reports only ' + round2(vd) + ' s', durationSec: dur, ms: env.now() - t0 });
    if (!(video.videoWidth > 0 && video.videoHeight > 0)) return summarize('unavailable', { reason: 'the browser reports no picture size (no video track it can decode)', durationSec: dur, ms: env.now() - t0 });
    const canvas = env.createCanvas(L.gw, L.gh), ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return summarize('unavailable', { reason: 'no canvas available', durationSec: dur, ms: env.now() - t0 });
    let step = Math.max(L.minStep, dur / L.maxSamples), times = planSamples(dur, L, step);
    const samples = []; let planned = times.length, stopReason = '';
    for (let k = 0; k < times.length; k++) {
      if (o.isCancelled && o.isCancelled()) { stopReason = 'cancelled'; break; }
      const elapsed = env.now() - t0;
      if (elapsed > L.budgetMs) { stopReason = 'the ' + Math.round(L.budgetMs / 1000) + ' s time limit was reached'; break; }
      try { await env.seek(video, Math.min(base + times[k], Math.max(0, (vd || Infinity) - 0.05)), L.seekTimeoutMs); }
      catch (e) { if (!samples.length) return summarize('unavailable', { reason: 'seeking did not work (' + (e && e.message ? e.message : e) + ')', durationSec: dur, ms: env.now() - t0 }); stopReason = 'a seek failed (' + (e && e.message ? e.message : e) + ')'; break; }
      ctx.drawImage(video, 0, 0, L.gw, L.gh);
      const px = ctx.getImageData(0, 0, L.gw, L.gh).data, g = new Uint8Array(L.gw * L.gh);
      for (let i = 0; i < g.length; i++) g[i] = (px[i * 4] * 0.299 + px[i * 4 + 1] * 0.587 + px[i * 4 + 2] * 0.114) | 0;
      samples.push({ t: times[k], f: g });
      if (o.onProgress) o.onProgress((k + 1) / times.length, 'Looking at the picture: ' + (k + 1) + ' of ' + times.length);
      // after a few samples: if the whole plan would not fit the time budget, thin the rest out (never coarser than maxStep)
      if (samples.length === L.probeAfter && step < L.maxStep) {
        const per = (env.now() - t0) / samples.length, need = per * times.length;
        if (need > L.budgetMs * 0.9) {
          const ns = clamp(step * (need / (L.budgetMs * 0.9)), step, L.maxStep);
          if (ns > step + 1e-6) { step = ns; const rest = planSamples(dur, L, step).filter((t) => t > times[k] + 1e-6); times = times.slice(0, k + 1).concat(rest); planned = times.length; }
        }
      }
    }
    const info = { samples: samples.length, planned, stepSec: round2(step), durationSec: dur, ms: env.now() - t0, coveredSec: samples.length ? samples[samples.length - 1].t : 0 };
    if (samples.length < 2) return summarize('unavailable', Object.assign(info, { reason: stopReason || 'fewer than two pictures could be read' }));
    if (framesLookBlank(samples)) return summarize('unavailable', Object.assign(info, { reason: 'every picture came out black, so the browser did not give real frames' }));
    const clean = dropGlitches(samples), good = clean.samples;
    const cuts = detectCuts(good), shifts = detectShifts(good, cuts), activity = activitySeries(good);
    info.glitches = clean.dropped.length;
    if (stopReason) return summarize('partial', Object.assign(info, { cuts, shifts, activity, reason: stopReason }));
    info.coveredSec = Math.min(dur, info.coveredSec + step);
    return summarize('ok', Object.assign(info, { cuts, shifts, activity }));
  } catch (e) {
    return summarize('failed', { reason: e && e.message ? e.message : String(e), durationSec: dur, ms: env.now() - t0 });
  } finally {
    try { if (video) { video.removeAttribute('src'); video.load(); video.remove && video.remove(); } } catch (_) { /* ignore */ }
  }
}

// 'seeked' can fire before the new picture is painted; wait until the video has a frame and the browser has had a chance to paint it
function frameReady(v) {
  return new Promise((resolve) => {
    let fin = false; const end = () => { if (!fin) { fin = true; resolve(); } };
    const t0 = Date.now(), poll = () => { if (fin) return; if (v.readyState >= 2 || Date.now() - t0 > 1500) { if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(end)); else end(); } else setTimeout(poll, 20); };
    setTimeout(end, 1700);                                  // never wait forever (a hidden tab does not run animation frames)
    poll();
  });
}

export function browserEnv() {
  return {
    now: () => performance.now(),
    createVideo() {
      const v = document.createElement('video');
      v.muted = true; v.playsInline = true; v.preload = 'auto'; v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
      v.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0.01;pointer-events:none';   // tiny but "visible": iOS does not decode hidden videos
      document.body.appendChild(v);
      return v;
    },
    createCanvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; },
    load(v, url, timeoutMs) {
      return new Promise((resolve, reject) => {
        const to = setTimeout(() => reject(new Error('the video did not open within ' + Math.round(timeoutMs / 1000) + ' s')), timeoutMs);
        v.onloadeddata = () => { clearTimeout(to); resolve(); };
        v.onerror = () => { clearTimeout(to); reject(new Error('the browser cannot decode this video for scene detection')); };
        v.src = url; v.load();
      });
    },
    seek(v, t, timeoutMs) {
      return new Promise((resolve, reject) => {
        const to = setTimeout(() => { v.removeEventListener('seeked', done); reject(new Error('seek to ' + round2(t) + ' s timed out')); }, timeoutMs);
        const done = async () => {
          clearTimeout(to);
          await frameReady(v);
          // a seek that did not really move the video would give the same picture again and again: that must not look like "no scene cuts"
          if (Math.abs(v.currentTime - t) > 0.75) reject(new Error('the video stayed at ' + round2(v.currentTime) + ' s instead of moving to ' + round2(t) + ' s'));
          else resolve();
        };
        v.addEventListener('seeked', done, { once: true });
        if (Math.abs(v.currentTime - t) < 0.001) { v.currentTime = t + 0.001; } else v.currentTime = t;
      });
    }
  };
}
