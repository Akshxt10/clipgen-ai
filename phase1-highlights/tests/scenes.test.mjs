// Scene detection: pure logic with fake frames, the browser sampler with a fake environment (failure / budget / cancel paths),
// and the REAL sampler in headless Chromium on synthetic videos made with ffmpeg (hard cuts vs none).
// Chromium here is NOT an iPhone: these prove the algorithm and the honest reporting, not that Safari can seek the user's .mov.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, existsSync, createReadStream, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planSamples, frameStats, detectCuts, framesLookBlank, summarize, sampleVideo, SCENE_LIMITS, activitySeries, activityStats, detectShifts, dropGlitches } from '../scenes.js';

const N = 64 * 36;
const flat = (v) => new Uint8Array(N).fill(v);
const noisy = (seed, base, amp) => { const a = new Uint8Array(N); let x = seed; for (let i = 0; i < N; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; a[i] = Math.max(0, Math.min(255, base + ((x >> 8) % (2 * amp + 1)) - amp)); } return a; };
const S = (t, f) => ({ t, f });

test('planSamples: even, never denser than 0.5 s, never more than 150, empty for no duration', () => {
  assert.deepEqual(planSamples(0), []);
  const a = planSamples(45); assert.equal(a[1] - a[0], 0.5); assert.ok(a.length <= 150 && a[a.length - 1] < 45);
  const b = planSamples(600); assert.equal(b.length, 150); assert.ok(b[b.length - 1] > 590);
  assert.ok(planSamples(10, SCENE_LIMITS, 2).length === 5);
});
test('frameStats: identical → 0, black vs white → 1, small brightness change → small', () => {
  assert.deepEqual(frameStats(flat(100), flat(100)), { mad: 0, hist: 0 });
  const bw = frameStats(flat(0), flat(255)); assert.ok(bw.mad === 1 && bw.hist === 1);
  const sm = frameStats(flat(100), flat(110)); assert.ok(sm.mad < 0.05);
});
test('detectCuts: finds hard cuts at the right time, none in a static or slowly changing picture', () => {
  const still = Array.from({ length: 20 }, (_, i) => S(i * 0.5, noisy(1, 120, 6)));
  assert.deepEqual(detectCuts(still), []);
  const drift = Array.from({ length: 20 }, (_, i) => S(i * 0.5, noisy(2, 90 + i * 2, 20)));
  assert.deepEqual(detectCuts(drift), []);
  const cut = [];
  for (let i = 0; i < 20; i++) cut.push(S(i * 0.5, i < 8 ? noisy(3, 60, 30) : noisy(4, 190, 40)));
  assert.deepEqual(detectCuts(cut), [3.75]);
  const two = [];
  for (let i = 0; i < 30; i++) two.push(S(i * 0.5, i < 8 ? noisy(3, 60, 30) : i < 20 ? noisy(4, 190, 40) : noisy(5, 30, 20)));
  assert.deepEqual(detectCuts(two), [3.75, 9.75]);
});
test('detectCuts: continuous heavy motion (every frame very different) is not a string of cuts', () => {
  const busy = Array.from({ length: 24 }, (_, i) => S(i * 0.5, noisy(10 + i, 128, 90)));
  assert.ok(detectCuts(busy).length <= 1, 'cuts in constant motion: ' + detectCuts(busy));
});
test('framesLookBlank: black pictures mean the browser gave no real frames', () => {
  assert.equal(framesLookBlank([S(0, flat(0)), S(1, flat(1))]), true);
  assert.equal(framesLookBlank([S(0, flat(0)), S(1, flat(90))]), false);
});
test('summarize: only ok/partial claim a run; others carry no cuts and say so', () => {
  assert.equal(summarize('ok', { cuts: [1, 2], samples: 10, stepSec: 0.5, coveredSec: 5 }).ran, true);
  const u = summarize('unavailable', { cuts: [1], reason: 'seeking did not work' });
  assert.equal(u.ran, false); assert.deepEqual(u.cuts, []); assert.match(u.text, /^not run/);
  assert.match(summarize('failed', { reason: 'boom' }).text, /^failed/);
  assert.match(summarize('skipped', { reason: 'turned off' }).text, /^not run: turned off/);
});


/* ---- visual activity + gradual shifts (pure) ---- */
test('activitySeries: static picture ≈ 0, a changing region is measured, thinned sampling is scaled to 0.5 s', () => {
  const still = Array.from({ length: 10 }, (_, i) => S(i * 0.5, noisy(1, 120, 3)));
  assert.ok(activitySeries(still).every((x) => x.a === 0));
  const half = (t, k) => { const f = flat(100); for (let i = 0; i < N / 4; i++) f[i] = k % 2 ? 220 : 40; return f; };
  const moving = Array.from({ length: 10 }, (_, i) => S(i * 0.5, half(0, i)));
  assert.ok(activitySeries(moving).every((x) => Math.abs(x.a - 0.25) < 0.001), JSON.stringify(activitySeries(moving)[0]));
  const thin = Array.from({ length: 6 }, (_, i) => S(i * 2, half(0, i)));
  assert.ok(activitySeries(thin).every((x) => x.a < 0.25 && x.a > 0.05), 'a 2 s step is scaled down to a 0.5 s step: ' + activitySeries(thin)[0].a);
  assert.deepEqual(activityStats([]), { n: 0, median: 0, p90: 0, max: 0 });
});
test('detectShifts: a fade between two different looks is found once; a continuous change of similar material is not', () => {
  const fr = [];
  for (let i = 0; i < 30; i++) { const t = i * 0.5; const k = t < 6 ? 0 : t > 8 ? 1 : (t - 6) / 2; const a = noisy(7, 60, 25), b = noisy(8, 190, 25), f = new Uint8Array(N); for (let q = 0; q < N; q++) f[q] = a[q] * (1 - k) + b[q] * k; fr.push(S(t, f)); }
  const sh = detectShifts(fr, detectCuts(fr));
  assert.equal(sh.length, 1, JSON.stringify(sh)); assert.ok(sh[0] > 5.5 && sh[0] < 8.5, String(sh[0]));
  const same = Array.from({ length: 30 }, (_, i) => S(i * 0.5, noisy(20 + i, 120, 50)));
  assert.deepEqual(detectShifts(same, []), []);
  const hard = Array.from({ length: 20 }, (_, i) => S(i * 0.5, i < 8 ? noisy(3, 60, 30) : noisy(4, 190, 40)));
  assert.deepEqual(detectShifts(hard, detectCuts(hard)), [], 'a hard cut is a cut, not also a shift');
});
test('summarize: activity and shifts are reported only when it ran, with the pixel-only disclaimer', () => {
  const ok = summarize('ok', { cuts: [], shifts: [5], activity: [{ t: 1, a: 0.02 }, { t: 2, a: 0.04 }], samples: 3, stepSec: 0.5, coveredSec: 1.5 });
  assert.match(ok.text, /1 gradual change\(s\)/); assert.match(ok.text, /pixel change only, nothing in the image is recognised/);
  const no = summarize('unavailable', { shifts: [5], activity: [{ t: 1, a: 0.5 }], reason: 'x' });
  assert.deepEqual(no.shifts, []); assert.deepEqual(no.activity, []); assert.doesNotMatch(no.text, /activity/);
});

test('dropGlitches: one unreadable frame between two similar frames is removed; a real cut is not; nothing is removed from a clean series', () => {
  const clean = Array.from({ length: 12 }, (_, i) => S(i * 0.5, noisy(3, 90, 10)));
  assert.equal(dropGlitches(clean).dropped.length, 0);
  const glitchy = clean.map((x, i) => (i === 5 ? S(x.t, flat(255)) : x));
  const g = dropGlitches(glitchy); assert.deepEqual(g.dropped, [2.5]); assert.deepEqual(detectCuts(g.samples), []);
  assert.ok(detectCuts(glitchy).length >= 1, 'without the clean-up the glitch looks like a cut');
  const hard = Array.from({ length: 12 }, (_, i) => S(i * 0.5, i < 6 ? noisy(3, 60, 30) : noisy(4, 190, 40)));
  assert.equal(dropGlitches(hard).dropped.length, 0); assert.equal(detectCuts(dropGlitches(hard).samples).length, 1);
  const fade = summarize('ok', { glitches: 2, samples: 5, stepSec: 0.5, coveredSec: 2, activity: [{ t: 1, a: 0 }] });
  assert.match(fade.text, /2 unreadable frame\(s\) ignored/);
});

/* ---- sampler with a fake environment ---- */
function fakeEnv({ frames, seekMs = 10, failAtSeek = null, blank = false, noSize = false, loadError = null, clock = { t: 0 } }) {
  return {
    now: () => clock.t,
    createVideo: () => ({ duration: 60, videoWidth: noSize ? 0 : 320, videoHeight: noSize ? 0 : 180, removeAttribute() {}, load() {}, remove() {} }),
    createCanvas: () => { let cur = null; return { getContext: () => ({ drawImage: (v) => { cur = v.__f; }, getImageData: () => { const d = new Uint8ClampedArray(N * 4); for (let i = 0; i < N; i++) { const g = blank ? 0 : cur[i]; d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = g; d[i * 4 + 3] = 255; } return { data: d }; } }) }; },
    load: async () => { if (loadError) throw new Error(loadError); },
    seek: async (v, t) => { clock.t += seekMs; if (failAtSeek !== null && clock.t >= failAtSeek) throw new Error('seek timed out'); v.__f = frames(t); }
  };
}
const sceneAt = (t) => (t < 10 ? noisy(3, 60, 30) : t < 20 ? noisy(4, 190, 40) : noisy(5, 30, 20));
test('sampleVideo (fake browser): finds cuts, reports ok with real counts', async () => {
  const r = await sampleVideo({ url: 'x', start: 0, duration: 30 }, fakeEnv({ frames: sceneAt }));
  assert.equal(r.status, 'ok'); assert.equal(r.ran, true); assert.equal(r.samples, 60); assert.deepEqual(r.cuts, [9.75, 19.75]);
  assert.match(r.text, /^ran: 60 pictures every 0.5 s/);
});
test('sampleVideo: the start offset is added when seeking but cuts are on the analysed clock', async () => {
  const r = await sampleVideo({ url: 'x', start: 5, duration: 25 }, fakeEnv({ frames: (t) => sceneAt(t - 5) }));
  assert.equal(r.status, 'ok'); assert.deepEqual(r.cuts, [9.75, 19.75]);
});
test('sampleVideo: cannot open / no picture / seeking never works / blank frames → unavailable, no cuts, honest text', async () => {
  for (const [name, env, re] of [
    ['load error', fakeEnv({ frames: sceneAt, loadError: 'the browser cannot decode this video for scene detection' }), /cannot decode/],
    ['no size', fakeEnv({ frames: sceneAt, noSize: true }), /no picture size/],
    ['seek timeout', fakeEnv({ frames: sceneAt, failAtSeek: 1 }), /seeking did not work/],
    ['blank', fakeEnv({ frames: sceneAt, blank: true }), /black/]
  ]) {
    const r = await sampleVideo({ url: 'x', start: 0, duration: 30 }, env);
    assert.notEqual(r.status, 'ok', name); assert.equal(r.ran, false, name); assert.deepEqual(r.cuts, [], name);
    assert.match(r.text, re, name); assert.ok(r.status === 'unavailable' || r.status === 'failed', name);
  }
});
test('sampleVideo: time budget reached → partial, says how much was covered and gives cuts only for that part', async () => {
  const r = await sampleVideo({ url: 'x', start: 0, duration: 60, limits: { budgetMs: 1500, maxStep: 0.5 } }, fakeEnv({ frames: sceneAt, seekMs: 100 }));
  assert.equal(r.status, 'partial'); assert.equal(r.ran, true);
  assert.ok(r.samples >= 10 && r.samples < r.planned, r.samples + '/' + r.planned);
  assert.ok(r.cuts.every((c) => c <= r.coveredSec + 0.5));
  assert.match(r.text, /^ran partly/); assert.match(r.reason, /time limit/);
});
test('sampleVideo: slow seeks make it thin the plan (coarser step) instead of stopping, still reported with the step used', async () => {
  const r = await sampleVideo({ url: 'x', start: 0, duration: 60, limits: { budgetMs: 8000 } }, fakeEnv({ frames: sceneAt, seekMs: 100 }));
  assert.ok(r.stepSec > 0.5, 'step ' + r.stepSec); assert.ok(r.samples < 120);
  assert.ok(r.status === 'ok' || r.status === 'partial');
});
test('sampleVideo: cancel stops it and does not claim a full run', async () => {
  let n = 0;
  const r = await sampleVideo({ url: 'x', start: 0, duration: 30, isCancelled: () => ++n > 12 }, fakeEnv({ frames: sceneAt }));
  assert.equal(r.status, 'partial'); assert.match(r.reason, /cancelled/);
});

/* ---- the REAL sampler in headless Chromium on synthetic videos ---- */
const require = createRequire(import.meta.url);
const { chromium } = require('/opt/node22/lib/node_modules/playwright');
const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, '..', '..');
const work = mkdtempSync(join(tmpdir(), 'sc-'));
const enc = (name, inputs, extra = []) => { const f = join(work, name); execFileSync('ffmpeg', ['-v', 'error', ...inputs, ...extra, '-an', '-c:v', 'libvpx', '-b:v', '300k', '-deadline', 'realtime', '-cpu-used', '8', '-r', '15', '-y', f]); return f; };
// 3 clearly different scenes of 6 s each → cuts at 6 and 12 s
const scene = (src, d) => ['-f', 'lavfi', '-t', String(d), '-i', src + (src.includes('=') ? ':' : '=') + 's=320x180:r=15'];
const cutsVideo = enc('cuts.webm', [...scene('smptebars', 6), ...scene('mandelbrot', 6), ...scene('color=c=0x204080', 6)], ['-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0']);
// no cuts: one continuous, slowly moving picture
const stillVideo = enc('still.webm', [...scene('testsrc2', 18)]);
const panVideo = enc('pan.webm', ['-f', 'lavfi', '-t', '18', '-i', 'mandelbrot=s=640x180:r=15'], ['-vf', "crop=320:180:x='(t*20)':y=0"]);

// known visual motion: a still picture for 0–9 s, then a big box moving across it for 9–18 s (no cuts)
const motionVideo = enc('motion.webm', [...scene('color=c=0x303060', 18), ...scene('color=c=yellow', 18)], ['-filter_complex', "[1:v]crop=80:80:0:0[box];[0:v][box]overlay=x='if(gt(t,9),mod(t*120,240),10)':y=60"]);
const staticVideo = enc('static.webm', [...scene('color=c=0x303060', 18), ...scene('color=c=yellow', 18)], ['-filter_complex', '[1:v]crop=80:80:0:0[box];[0:v][box]overlay=x=100:y=60']);
// a 2 s cross-fade between two different scenes at 6–8 s: no hard cut
const fadeVideo = enc('fade.webm', [...scene('smptebars', 8), ...scene('color=c=0x204080', 10)], ['-filter_complex', '[0:v][1:v]xfade=transition=fade:duration=2:offset=6']);
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.webm': 'video/webm' };
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  const p = u.startsWith('/work/') ? join(work, u.slice(6)) : join(root, u);
  if (!existsSync(p) || statSync(p).isDirectory()) { res.writeHead(404); return res.end('nf'); }
  const size = statSync(p).size, rg = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');      // Range support: browsers can only seek in a file served this way
  const type = MIME[extname(p)] || 'application/octet-stream';
  if (rg && !process.env.NO_RANGE) { const a = rg[1] ? Number(rg[1]) : 0, b = rg[2] ? Math.min(size - 1, Number(rg[2])) : size - 1; res.writeHead(206, { 'content-type': type, 'accept-ranges': 'bytes', 'content-range': 'bytes ' + a + '-' + b + '/' + size, 'content-length': b - a + 1 }); return createReadStream(p, { start: a, end: b }).pipe(res); }
  res.writeHead(200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': size }); createReadStream(p).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch();
async function realRun(file, duration, start = 0) {
  const page = await browser.newPage();
  await page.goto(base + '/phase1-highlights/tests/blank.html');
  const r = await page.evaluate(async ({ url, duration, start }) => { const m = await import('/phase1-highlights/scenes.js'); return m.sampleVideo({ url, start, duration }); }, { url: '/work/' + file, duration, start });
  await page.close(); return r;
}
test('REAL sampler (Chromium, synthetic video): hard cuts are found at the right times', async () => {
  const r = await realRun('cuts.webm', 18);
  assert.equal(r.status, 'ok', JSON.stringify(r)); assert.equal(r.cuts.length, 2, JSON.stringify(r.cuts));
  assert.ok(Math.abs(r.cuts[0] - 6) <= 0.6 && Math.abs(r.cuts[1] - 12) <= 0.6, JSON.stringify(r.cuts));
});
test('REAL sampler: a continuous moving picture and a pan produce no cuts', async () => {
  for (const f of ['still.webm', 'pan.webm']) { const r = await realRun(f, 18); assert.equal(r.status, 'ok', f); assert.deepEqual(r.cuts, [], f + ' ' + JSON.stringify(r.cuts)); }
});
test('REAL sampler: an offset analysed window gives cuts on the analysed clock', async () => {
  const r = await realRun('cuts.webm', 12, 3);   // analysed part = 3–15 s of the file → cuts at 3 and 9
  assert.equal(r.status, 'ok'); assert.equal(r.cuts.length, 2); assert.ok(Math.abs(r.cuts[0] - 3) <= 0.6 && Math.abs(r.cuts[1] - 9) <= 0.6, JSON.stringify(r.cuts));
});
test('REAL sampler: a file the browser cannot decode is reported unavailable, never as "no cuts"', async () => {
  const bad = join(work, 'bad.webm'); execFileSync('sh', ['-c', 'head -c 5000 /dev/urandom > ' + bad]);
  const r = await realRun('bad.webm', 10);
  assert.equal(r.ran, false); assert.deepEqual(r.cuts, []); assert.ok(r.status === 'unavailable' || r.status === 'failed', r.status);
});

test('REAL sampler: known motion → activity is ~0 while the picture is still and clearly higher once it moves (no cuts)', async () => {
  const r = await realRun('motion.webm', 18);
  assert.equal(r.status, 'ok'); assert.deepEqual(r.cuts, []);
  const still = r.activity.filter((x) => x.t < 8.5).map((x) => x.a), moving = r.activity.filter((x) => x.t > 9.7 && x.t < 17).map((x) => x.a);
  const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  console.log('MOTION still', avg(still).toFixed(4), 'moving', avg(moving).toFixed(4));
  assert.ok(avg(still) < 0.01, 'still part: ' + avg(still)); assert.ok(avg(moving) > 0.05 && avg(moving) > 8 * avg(still) + 0.03, 'moving part: ' + avg(moving));
  assert.ok(r.activityStats.max > 0.05 && r.text.includes('pixel change only'));
});
test('REAL sampler: a completely static video has no activity at all and no cuts or shifts', async () => {
  const r = await realRun('static.webm', 18);
  assert.equal(r.status, 'ok'); assert.deepEqual(r.cuts, []); assert.deepEqual(r.shifts, []); assert.ok(r.activityStats.p90 < 0.005, JSON.stringify(r.activityStats));
});
test('REAL sampler: continuous camera movement (pan) is not cuts, not shifts, and its activity is level (nothing stands out)', async () => {
  const r = await realRun('pan.webm', 18);
  assert.equal(r.status, 'ok'); assert.deepEqual(r.cuts, []); assert.deepEqual(r.shifts, [], JSON.stringify(r.shifts));
  const v = r.activity.map((x) => x.a), m = v.slice().sort((a, b) => a - b)[Math.floor(v.length / 2)];
  console.log('PAN activity median', m.toFixed(3), 'max', Math.max(...v).toFixed(3));
  assert.ok(Math.max(...v) < m * 2 + 0.05, 'level: median ' + m + ' max ' + Math.max(...v));
});
test('REAL sampler: a 2 s cross-fade is found as one gradual change, not as a hard cut', async () => {
  const r = await realRun('fade.webm', 16);
  assert.equal(r.status, 'ok'); assert.deepEqual(r.cuts, [], 'a fade is not a hard cut: ' + JSON.stringify(r.cuts));
  assert.equal(r.shifts.length, 1, JSON.stringify(r.shifts)); assert.ok(r.shifts[0] > 5.5 && r.shifts[0] < 8.8, String(r.shifts[0]));
});
test('REAL sampler: hard cuts are cuts (and not also reported as gradual changes)', async () => {
  const r = await realRun('cuts.webm', 18);
  assert.equal(r.cuts.length, 2); assert.deepEqual(r.shifts, [], JSON.stringify(r.shifts));
});
test.after(async () => { await browser.close(); server.close(); });
