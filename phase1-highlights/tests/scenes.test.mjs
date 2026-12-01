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
import { planSamples, frameStats, detectCuts, framesLookBlank, summarize, sampleVideo, SCENE_LIMITS } from '../scenes.js';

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
test.after(async () => { await browser.close(); server.close(); });
