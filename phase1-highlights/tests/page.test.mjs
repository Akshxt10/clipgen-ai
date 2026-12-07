// Full page test in headless Chromium.
// STAND-INS (not the real thing): FFmpeg engine = NATIVE ffmpeg; recognizer = fixture chunks.
// Proves page logic, audio->loudness->analysis->checks->preview wiring. It does NOT prove Whisper accuracy or that the
// picks are good highlights on real content (that is judged on a real device by the user).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync, createReadStream, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('/opt/node22/lib/node_modules/playwright');
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.ttf': 'font/ttf', '.webm': 'video/webm' };

const work = mkdtempSync(join(tmpdir(), 'hl-'));
const src = join(work, 'highlights_test_source.webm');
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15:d=150', '-f', 'lavfi', '-i',
  'aevalsrc=0.004*sin(2*PI*50*t)+0.07*sin(2*PI*300*t)*(between(t\\,2\\,30)+between(t\\,140\\,147))+0.5*sin(2*PI*300*t)*(between(t\\,60\\,90)+between(t\\,110\\,130)):s=44100:d=150',
  '-c:v', 'libvpx', '-b:v', '200k', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus', '-y', src]);
const silent = join(work, 'silent.webm');
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15:d=30', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', '30', '-c:v', 'libvpx', '-b:v', '100k', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus', '-y', silent]);
const short = join(work, 'short.webm');
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15:d=12', '-f', 'lavfi', '-i', 'aevalsrc=0.004*sin(2*PI*50*t)+0.2*sin(2*PI*300*t)*between(t\\,0.4\\,10):s=44100:d=12', '-c:v', 'libvpx', '-b:v', '100k', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus', '-y', short]);
// The words below are the transcript Whisper base.en actually produced on the user's iPhone (report highlights-v2, IMG_4714.mov).
// The word TIMES are approximated (the report has none); the audio is a stand-in tone under each word.
const REAL_TEXT = "Today I am going to start this chapter on the face of it. So let's start. Mr. Lam's garden, there is the occasional sound of bird song, ad -op, tree, living, wrestling. There is footsteps are heard as he walks slowly and tentatively through the long grass. He pauses then walks. So, again he comes around a screen of bushes so that Mr. Lam speaks to him. He is close and can end their history. That's all for today. Thank you. Bye.";
const REAL_WORDS = (() => { let t = 0.6; const w = REAL_TEXT.split(/\s+/).map((x) => { const d = 0.3 + 0.03 * x.length; const o = { text: ' ' + x, s: t, e: t + d }; t += d + 0.08 + (/[.!?]$/.test(x) ? 0.7 : 0); return o; }); const k = 44 / w[w.length - 1].e; return w.map((o) => ({ text: o.text, timestamp: [+(o.s * k).toFixed(2), +(o.e * k).toFixed(2)] })); })();
const reportSrc = join(work, 'report.webm');
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15:d=45', '-f', 'lavfi', '-i', 'aevalsrc=0.001*sin(2*PI*50*t)+0.12*sin(2*PI*300*t)*(' + REAL_WORDS.map((w) => 'between(t\\,' + w.timestamp[0] + '\\,' + w.timestamp[1] + ')').join('+') + '):s=44100:d=45', '-c:v', 'libvpx', '-b:v', '100k', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus', '-y', reportSrc]);

// the same real-transcript audio over pictures with KNOWN visual behaviour (320x180): a still picture, and a still picture with a box moving only during 14–28 s
const REAL_AUDIO = 'aevalsrc=0.001*sin(2*PI*50*t)+0.12*sin(2*PI*300*t)*(' + REAL_WORDS.map((w) => 'between(t\\,' + w.timestamp[0] + '\\,' + w.timestamp[1] + ')').join('+') + '):s=44100:d=45';
const VP = ['-c:v', 'libvpx', '-b:v', '100k', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus', '-y'];
const reportStatic = join(work, 'report_static.webm');
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x303060:s=320x180:r=15:d=45', '-f', 'lavfi', '-i', 'color=c=yellow:s=320x180:r=15:d=45', '-f', 'lavfi', '-i', REAL_AUDIO, '-filter_complex', '[1:v]crop=80:80:0:0[box];[0:v][box]overlay=x=100:y=60[v]', '-map', '[v]', '-map', '2:a', ...VP, reportStatic]);
const reportBurst = join(work, 'report_burst.webm');
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x303060:s=320x180:r=15:d=45', '-f', 'lavfi', '-i', 'color=c=yellow:s=320x180:r=15:d=45', '-f', 'lavfi', '-i', REAL_AUDIO, '-filter_complex', "[1:v]crop=80:80:0:0[box];[0:v][box]overlay=x='if(between(t\\,14\\,28),mod(t*120\\,240),10)':y=60[v]", '-map', '[v]', '-map', '2:a', ...VP, reportBurst]);
const noAudio = join(work, 'noaudio.webm');
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15:d=10', '-an', '-c:v', 'libvpx', '-b:v', '100k', '-deadline', 'realtime', '-cpu-used', '8', '-y', noAudio]);

// Same 150 s level pattern as `src`, but the "speech" regions are SPEECH-LIKE synthetic sound (tests/synth.mjs), not tones, so the sound check sees something
// speech-like (a pure tone is, correctly, not speech). Used where a test needs the recogniser to run WITHOUT being forced.
function wavOf(x, rate) { const b = Buffer.alloc(44 + x.length * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(x.length * 2, 40); for (let i = 0; i < x.length; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(x[i] * 32767))), 44 + i * 2); return b; }
const speechyWav = join(work, 'speechy.wav');
{ const R = SYN.RATE, a = SYN.hum(150, 5, -62), put = (t0, sec, lvl, seed) => { const sp = SYN.speechLike(sec, { seed, levelDb: lvl }); a.set(sp, Math.round(t0 * R)); };
  put(2, 28, -40, 11); put(140, 7, -40, 12); put(60, 30, -24, 13); put(110, 20, -24, 14); let pk = 0; for (const v of a) pk = Math.max(pk, Math.abs(v)); if (pk > 0.9) for (let i = 0; i < a.length; i++) a[i] *= 0.9 / pk; writeFileSync(speechyWav, wavOf(a, R)); }
const speechySrc = join(work, 'speechy.webm');
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15:d=150', '-i', speechyWav, '-c:v', 'libvpx', '-b:v', '200k', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus', '-y', speechySrc]);

// 22 s videos with NO speech and a plain picture (like the bear clip IMG_4563.mov: no music, no talking), plus music-only and speech-like ones. SYNTHETIC audio.
function avWith(name, x, secs) { const wav = join(work, name + '.wav'); writeFileSync(wav, wavOf(x, SYN.RATE)); const out = join(work, name + '.webm'); execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15:d=' + secs, '-i', wav, '-t', String(secs), '-c:v', 'libvpx', '-b:v', '100k', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus', '-y', out]); return out; }
const ambientSrc = avWith('ambient', SYN.mix([SYN.footsteps(22, 4, -32), 0], [SYN.wind(22, 5, -38), 0]), 22);
const musicSrc = avWith('music', SYN.musicLike(22, { seed: 3 }), 22);
const talkSrc = avWith('talk', SYN.speechLike(22, { seed: 7 }), 22);
const silentSrc = avWith('silentwav', SYN.digitalSilence(22), 22);

// Plan of the 150 s source, computed the same way the page does (same audio, same code), so the stand-in recognizer
// can tell which part of the recording it is being asked about — also after a resume.
import { planChunks } from '../asr-chunks.js';
import { loudnessFromPcm } from '../loudness.js';
import * as SYN from './synth.mjs';
import { standInLabels } from './yamnet-fakes.mjs';
const rawPcm = execFileSync('ffmpeg', ['-v', 'error', '-ss', '0', '-i', src, '-t', '150', '-map', '0:a:0', '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', '-'], { maxBuffer: 1 << 28 });
const PCM = new Float32Array(rawPcm.buffer.slice(rawPcm.byteOffset, rawPcm.byteOffset + rawPcm.byteLength - (rawPcm.byteLength % 4)));
const PLAN = planChunks(loudnessFromPcm(PCM, 16000, 0.25), PCM.length / 16000);
// a part is identified by its length AND a fingerprint of its first samples
const fp = (a) => { let t = 0; for (let i = 0; i < 256 && i < a.length; i++) t += a[i] * (i + 1); return a.length + ':' + t.toFixed(6); };
const PLAN_FPS = PLAN.map((p) => fp(PCM.subarray(Math.round(p.s * 16000), Math.round(p.e * 16000))));
if (new Set(PLAN_FPS).size !== PLAN_FPS.length) throw new Error('test fixture: parts must be identifiable');

const server = http.createServer((req, res) => {
  const p = join(root, decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '/index.html'));
  if (!p.startsWith(root) || !existsSync(p) || statSync(p).isDirectory()) { res.writeHead(404); return res.end('nf'); }
  res.writeHead(200, { 'content-type': MIME[extname(p)] || 'application/octet-stream' });
  createReadStream(p).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port + '/phase1-highlights/';
const browser = await chromium.launch();

// FIXTURE transcript (labelled as such). Same as tests/logic.test.mjs.
const W = (txt, s, per = 0.4) => txt.split(' ').map((w, i) => ({ text: ' ' + w, timestamp: [+(s + i * per).toFixed(2), +(s + (i + 1) * per - 0.05).toFixed(2)] }));
const FIXTURE = [
  [2, 'so today we are going to talk about the weather in general.'], [9, 'it was mostly cloudy and then it rained a little bit.'],
  [16, 'we walked to the shop and bought some bread and milk.'], [24, 'nothing else really happened on that day to be honest.'],
  [62, 'Wait, what is the biggest mistake everyone makes with money?'], [67, 'The secret is simple, and I could not believe how crazy it was!'],
  [74, 'Because the first step is to save ten percent of everything you earn.'], [82, 'It was the best day of my life, I love it so much!'],
  [112, 'No way, are you serious, that is insane!'], [118, 'I was shaking and I was so scared, then suddenly it worked.'],
  [140, 'okay that is all for now, see you in the next one.']
].flatMap(([s, t]) => W(t, s));

async function newPage(ctx, { recognizer, source, yamnet = null }) {
  const srcFile = source || src;
  const page = await ctx.newPage();
  const wd = mkdtempSync(join(work, 'wd-'));
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  const map = (a) => a.map((x) => x === '/mnt/input_media' ? srcFile : x);
  await page.exposeFunction('__nExec', (args) => new Promise((resolveP) => {
    const p = spawn('ffmpeg', map(args), { cwd: wd });
    let buf = '';
    p.stderr.on('data', (d) => { buf += d; });
    p.on('close', (code) => resolveP({ code, lines: buf.split(/\r?\n|\r/).filter(Boolean).slice(-300) }));
  }));
  await page.exposeFunction('__nWrite', (name, b64) => { const f = join(wd, name.replace(/^\//, '')); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, Buffer.from(b64, 'base64')); });
  await page.exposeFunction('__nRead', (name) => readFileSync(join(wd, name.replace(/^\//, ''))).toString('base64'));
  await page.addInitScript(({ useRecognizer, fixture, planFps, planStarts, yam, yamLabels }) => {
    window.__events = [];
    const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return btoa(s); };
    const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    window.__CLIPGEN_TEST__ = {
      engine: { create: async (hooks) => ({
        name: 'STAND-IN native ffmpeg',
        exec: async (args) => { const r = await window.__nExec(args); r.lines.forEach((l) => hooks.onLog(l)); return r.code; },
        writeFile: async (n, d) => window.__nWrite(n, b64(d)),
        readFile: async (n) => unb64(await window.__nRead(n)),
        deleteFile: async () => {}, mkdir: async () => {}, mount: async () => {}, unmount: async () => {}, memInfo: async () => 0, terminate: () => { window.__events.push('terminate'); }
      }) }
    };
    // part-aware fixture recognizer: returns the fixture words that start inside the part it is given, on the part's local clock
    const part = (audio) => {
      let t = 0; for (let i = 0; i < 256 && i < audio.length; i++) t += audio[i] * (i + 1);
      const idx = planFps.indexOf(audio.length + ':' + t.toFixed(6));
      if (idx < 0) throw new Error('unexpected part ' + audio.length + ' samples');
      const off = planStarts[idx], len = audio.length / 16000;
      window.__events.push('rec:' + idx + ':' + len.toFixed(2));
      const chunks = fixture.filter((c) => c.timestamp[0] >= off - 1e-9 && c.timestamp[0] < off + len).map((c) => ({ text: c.text, timestamp: [+(c.timestamp[0] - off).toFixed(3), +(Math.min(c.timestamp[1], off + len) - off).toFixed(3)] }));
      return { idx, chunks };
    };
    const calls = () => window.__events.filter((e) => e.startsWith('rec:')).length;
    if (useRecognizer === 'fixture') window.__CLIPGEN_TEST__.recognize = async (audio) => ({ text: 'FIXTURE', chunks: part(audio).chunks });
    if (useRecognizer.startsWith('killer')) window.__CLIPGEN_TEST__.recognize = async (audio) => {
      if (calls() === 2 && !sessionStorage.getItem('killed')) {          // the 3rd part: the tab dies (simulated reload)
        sessionStorage.setItem('killed', '1');
        if (useRecognizer === 'killer-bg') { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); await new Promise((r) => setTimeout(r, 600)); }
        if (useRecognizer === 'killer-hard') { Storage.prototype.setItem = function () {}; }   // a real kill runs no code at all: nothing more is written
        location.reload(); await new Promise(() => {});
      }
      return { text: 'FIXTURE', chunks: part(audio).chunks };
    };
    if (useRecognizer === 'flaky') window.__CLIPGEN_TEST__.recognize = async (audio) => {
      if (calls() === 2 && !window.__flaked) { window.__flaked = true; throw new Error('The speech worker crashed: out of memory'); }
      return { text: 'FIXTURE', chunks: part(audio).chunks };
    };
    if (useRecognizer === 'short') window.__CLIPGEN_TEST__.recognize = async () => ({ text: 'FIXTURE', chunks: 'hello everyone this is a quick test of the new caption feature and it works well on my phone'.split(' ').map((w, i) => ({ text: ' ' + w, timestamp: [0.5 + i * 0.5, 0.5 + i * 0.5 + 0.42] })) });
    if (useRecognizer === 'dangling') window.__CLIPGEN_TEST__.recognize = async () => ({ text: 'FIXTURE', chunks: 'so we talked about the ads and how people react to the ad and then I said well you know it is just the way that the market works when you put the ad-'.split(' ').map((w, i) => ({ text: ' ' + w, timestamp: [0.5 + i * 0.3, 0.5 + i * 0.3 + 0.26] })) });
    if (useRecognizer === 'report') {            // sequential parts from the start (no resume in this test): the cursor gives each part's offset
      let cursor = 0;
      window.__CLIPGEN_TEST__.recognize = async (audio) => {
        const off = cursor, len = audio.length / 16000; cursor += len;
        return { text: 'FIXTURE', chunks: fixture.filter((c) => c.timestamp[0] >= off - 1e-9 && c.timestamp[0] < off + len).map((c) => ({ text: c.text, timestamp: [+(c.timestamp[0] - off).toFixed(3), +(Math.min(c.timestamp[1], off + len) - off).toFixed(3)] })) };
      };
    }
    if (useRecognizer === 'empty') window.__CLIPGEN_TEST__.recognize = async () => ({ text: '', chunks: [] });
    // what Whisper does on audio with no speech: the music tag split over two word chunks (the reported case) and a stock phrase
    if (useRecognizer === 'hallucinate') window.__CLIPGEN_TEST__.recognize = async () => ({ text: '[MUSIC PLAYING] Thank you.', chunks: [{ text: ' [MUSIC', timestamp: [0, 1.2] }, { text: ' PLAYING]', timestamp: [1.2, 2.4] }, { text: ' Thank', timestamp: [5, 5.4] }, { text: ' you.', timestamp: [5.4, 6] }] });
    { const f = window.__CLIPGEN_TEST__.recognize; if (f) window.__CLIPGEN_TEST__.recognize = async (...a) => { window.__asrCalls = (window.__asrCalls || 0) + 1; window.__events.push('asr'); return f(...a); }; }
    // STAND-IN sound model (not YAMNet): returns scripted class scores so the page's consent / gate / release logic can be tested
    if (yam) {
      const idx = (n) => yamLabels.indexOf(n); let stored = !!window.__YAM_STORED;
      const scenes = { speech: () => ({ Speech: 0.9 }), animal: () => ({ Growling: 0.7, 'Wild animals': 0.5, Wind: 0.6 }), blip: (i) => (i < 3 ? { Speech: 0.9 } : {}), nan: (i) => (i % 2 ? { Speech: NaN, Growling: 0.7 } : { Speech: 0.9, Dog: Infinity }) };
      window.__CLIPGEN_TEST__.yamnetStored = async () => stored;
      window.__CLIPGEN_TEST__.yamnetClear = async () => { stored = false; window.__events.push('yamnet-clear'); };
      window.__CLIPGEN_TEST__.yamnet = { load: async (o) => {
        window.__events.push('yamnet-load:' + (o.consent === true ? 'consent' : 'NO-CONSENT'));
        if (yam === 'fail') { const e = new Error('Could not download the sound model: network down'); e.code = 'network'; throw e; }
        o.onStatus('Downloading the sound model (one time, ≈7.5 MB) …'); o.onProgress({ phase: 'model', loadedMB: 3.75, totalMB: 7.15 }); o.onProgress({ phase: 'model', loadedMB: 7.15, totalMB: 7.15 }); stored = true;
        return { labels: yamLabels, info: { source: 'STAND-IN (tests)', fromCache: false, cached: true, downloadedMB: 7.15, ort: 'stand-in', inputName: 'patches', outputName: 'scores', ms: { total: 5 } },
          scores: async (patches, n) => { const C = yamLabels.length, out = new Float32Array(n * C); for (let i = 0; i < n; i++) for (const [k, v] of Object.entries(scenes[yam](i))) out[i * C + idx(k)] = v; return out; },
          dispose: async () => { window.__events.push('yamnet-dispose'); } }; } };
    }
  }, { useRecognizer: recognizer, fixture: recognizer === 'report' ? REAL_WORDS : FIXTURE, planFps: PLAN_FPS, planStarts: PLAN.map((p) => p.s), yam: yamnet, yamLabels: standInLabels() });
  await page.goto(base + 'index.html');
  await page.evaluate(() => { const d = document.querySelector('#advanced'); if (d) d.open = true; });      // the old controls now live under “Advanced settings”; the tests drive them directly
  return { page, errors };
}
async function runIt(page, file, set) {
  await page.setInputFiles('#file', file);
  const o = Object.assign({ startSec: 0, lenSec: 150, numClips: 3, minLen: 15, maxLen: 35 }, set || {});
  // The pipeline tests below use steady TONES as stand-ins for speech (a tone with a level pattern). The sound check correctly says a pure tone is
  // not speech, so these tests tick "Always run speech recognition" to exercise the rest of the pipeline. The gate itself is tested without it (gate: true).
  const gate = !!o.gate; delete o.gate;
  for (const [k, v] of Object.entries(o)) await page.fill('#' + k, String(v));
  if (!gate) await page.check('#forceAsr');
  await page.click('#btnRun');
  await page.waitForSelector('#resultCard:not(.hidden)', { timeout: 120000 });
}

test('happy path: loudness + (fixture) transcript → ranked clips, checks pass, preview seeks', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { recognizer: 'fixture' });
  await runIt(page, src, { minLen: 10 });
  const verdict = await page.textContent('#verdict');
  console.log('VERDICT:', verdict.replace(/\s+/g, ' '));
  const run = await page.evaluate(() => { const r = window.__highlightsTest.run; return { clips: r.clips.map((c) => ({ id: c.id, rank: c.rank, start: c.start, end: c.end, score: c.score, cats: c.categories, title: c.title })), mode: r.analysis.mode, scene: r.scene && { status: r.scene.status, ran: r.scene.ran, cuts: r.scene.cuts, samples: r.scene.samples }, reasons: r.clips.map((c) => c.reasons), check: r.check, dur: r.dur, sync: r.sync, steps: r.steps }; });
  console.log(JSON.stringify(run.clips));
  assert.match(verdict, /strong highlight\(s\) found/);
  assert.equal(run.mode, 'transcript');
  assert.equal(run.check.ok, true);
  assert.ok(run.dur > 149 && run.dur <= 150.1, 'audio duration ' + run.dur);
  assert.ok(run.clips.length >= 2);
  assert.ok(run.clips[0].start >= 55 && run.clips[0].end <= 135, 'top clip in the loud/hooky region');
  assert.ok(run.sync.onSpeech >= 0.8, 'word times on audible sound: ' + run.sync.onSpeech);
  assert.equal(await page.locator('.clip').count(), run.clips.length);
  assert.ok((await page.textContent('#clips')).includes('Preview'));
  // preview: seeks to the clip start (absolute = analysis start + clip start)
  await page.locator('[data-play="0"]').click();
  await page.waitForFunction(() => { const v = document.querySelector('#vid'); return v.readyState >= 1 && Math.abs(v.currentTime - window.__highlightsTest.run.clips[0].start) < 1.5; }, null, { timeout: 15000 });
  assert.equal(await page.isVisible('#vid'), true);
  // the waveform canvas is actually drawn
  const painted = await page.evaluate(() => { const c = document.querySelector('#wave'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++; return n; });
  assert.ok(painted > 500, 'waveform painted: ' + painted);
  const pageText = await page.textContent('#resultCard');
  // scene detection really ran in this (Chromium) page on the real picture; claims on the page must match what it found
  assert.equal(run.scene.ran, true, JSON.stringify(run.scene)); assert.ok(run.scene.samples >= 100);
  assert.match(pageText, /Scene detection\s*ran: \d+ pictures/);
  const report = await page.inputValue('#report');
  assert.match(report, /SCENE DETECTION: ran: \d+ pictures/);
  const claimed = run.reasons.flat().filter((x) => /scene cut/i.test(x));
  if (!run.scene.cuts.length) assert.equal(claimed.length, 0, 'no cuts found, so no clip may claim any');
  assert.match(report, /STRONG CLIP #1 /);
  assert.match(report, /TRANSCRIPT[^\n]*: so today we are going/); assert.match(report, /RAW RECOGNISER OUTPUT \(NOT TRUSTED/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('offset start: clip times in the report map back to the real video position', async () => {
  const ctx = await browser.newContext();
  const { page } = await newPage(ctx, { recognizer: 'empty', source: speechySrc });
  await runIt(page, speechySrc, { startSec: 50, lenSec: 90, minLen: 10, maxLen: 40, numClips: 2, gate: true });
  const rows = await page.evaluate(() => window.__highlightsTest.run.clips.map((c) => [c.start, c.end]));
  const text = await page.textContent('#clips');
  assert.ok(rows.length >= 1);
  const abs = Math.floor((50 + rows[0][0]) / 60) + ':' + String(Math.floor((50 + rows[0][0]) % 60)).padStart(2, '0');
  assert.ok(text.includes(abs), 'card shows absolute time ' + abs);
  await ctx.close();
});

test('nothing recognized: loudness-only mode is used AND labelled as such', async () => {
  const ctx = await browser.newContext();
  const { page } = await newPage(ctx, { recognizer: 'empty', source: speechySrc });
  await runIt(page, speechySrc, { minLen: 10, maxLen: 40, gate: true });
  const verdict = await page.textContent('#verdict');
  const mode = await page.evaluate(() => window.__highlightsTest.run.analysis.mode);
  console.log('LOUDNESS-ONLY VERDICT:', verdict.replace(/\s+/g, ' ').slice(0, 220));
  assert.equal(mode, 'audio-visual');
  assert.match(verdict, /loudness-only guess/i);
  assert.ok((await page.evaluate(() => window.__highlightsTest.run.clips)).every((c) => c.tier === 'loudness-only'), 'tagged loudness-only, never "strong"');
  assert.match(await page.textContent('#clips'), /Loudness-only guesses/);
  assert.match(await page.textContent('#s_asr'), /only 0 word/);
  const clips = await page.evaluate(() => window.__highlightsTest.run.clips);
  assert.ok(clips.length >= 1 && clips.every((c) => c.transcript === ''));
  assert.match(await page.textContent('#clips'), /No transcript for this clip/);
  await ctx.close();
});

test('short run-on clip with no sentence end: nothing is relaxed or forced; the page says there is no strong highlight', async () => {
  const ctx = await browser.newContext();
  const { page } = await newPage(ctx, { recognizer: 'short', source: short });
  await runIt(page, short, { lenSec: 12, minLen: 10, maxLen: 30, numClips: 3 });
  const verdict = await page.textContent('#verdict');
  const a = await page.evaluate(() => window.__highlightsTest.run.rec.analysis);
  console.log('SHORT VERDICT:', verdict.replace(/\s+/g, ' ').slice(0, 300), JSON.stringify(a.settings && [a.settings.minDuration, a.settings.maxDuration]));
  assert.equal(a.settings.minDuration, 10, 'the settings the user chose were used as they are, not relaxed');
  assert.ok(!/relaxed/i.test(verdict));
  const all = await page.evaluate(() => window.__highlightsTest.run.all);
  for (const c of all) assert.ok(c.tier === 'strong' || c.tier === 'weak');
  if (!a.clips) { assert.match(verdict, /No strong highlights found/); assert.match(verdict, /Scene detection/); }
  assert.ok(await page.evaluate(() => window.__highlightsTest.run.check.ok));
  await ctx.close();
});

test('speech that stops mid-sentence is never presented as a clean highlight', async () => {
  const ctx = await browser.newContext();
  const { page } = await newPage(ctx, { recognizer: 'dangling', source: short });
  await runIt(page, short, { lenSec: 12, minLen: 10, maxLen: 30, numClips: 3 });
  const card = await page.textContent('#clips');
  const verdict = await page.textContent('#verdict');
  const all = await page.evaluate(() => window.__highlightsTest.run.all);
  console.log('DANGLING:', JSON.stringify(all.map((c) => [c.tier, c.start, c.end, c.caveats])), verdict.replace(/\s+/g, ' ').slice(0, 200));
  assert.equal(all.filter((c) => c.tier === 'strong').length, 0, 'a passage ending on “ad-” is not a strong highlight');
  assert.match(verdict, /No strong highlights found/);
  for (const c of all) assert.ok(c.caveats.some((x) => /mid-sentence|connecting|sentence/i.test(x)) || c.tier !== 'weak', 'anything weaker discloses the cut');
  const words = await page.evaluate(() => window.__highlightsTest.run.words.map((w) => w.w));
  assert.ok(!words.includes('STALE'));
  assert.ok(words.length >= 10, 'the words were recognized');
  await ctx.close();
});

test('the real iPhone transcript (82 words, 45 s narration): no forced clip, measured reasons, scene detection honestly reported, report carries the evidence', async () => {
  const ctx = await browser.newContext({ viewport: { width: 393, height: 852 } });
  const { page } = await newPage(ctx, { recognizer: 'report', source: reportSrc });
  await runIt(page, reportSrc, { lenSec: 45, minLen: 10, maxLen: 30, numClips: 3 });
  const verdict = (await page.textContent('#verdict')).replace(/\s+/g, ' ');
  const r = await page.evaluate(() => { const x = window.__highlightsTest.run; return { n: x.clips.length, gate: x.rec.gate, weak: x.weak.length, coh: x.coherent, all: x.all, words: x.words.length, check: x.check, scene: x.scene && { ran: x.scene.ran, status: x.scene.status, cuts: x.scene.cuts.length }, why: x.analysis.stats.why }; });
  console.log('REAL-TRANSCRIPT VERDICT:', verdict.slice(0, 420), JSON.stringify(r.scene));
  // the audio under the words is a steady tone (not speech-like), so the gate removes the recogniser's closing stock phrases ("Thank you." "Bye.") as invented-looking — the rest is intact
  assert.equal(r.words + r.gate.stock.reduce((a, x) => a + x.text.split(/\s+/).length, 0), 82);
  assert.ok(r.gate.stock.every((x) => /thank you|bye/i.test(x.text)), JSON.stringify(r.gate.stock));
  assert.equal(r.n, 0, 'no strong highlight: a flat, loud narration with intro and sign-off is not a highlight');
  assert.match(verdict, /^No strong highlights/);
  assert.ok(Array.isArray(r.why) && r.why.length >= 2 && r.why.every((x) => x.length > 20), 'measured reasons are given');
  assert.ok(!r.all.some((c) => c.start < 1 && c.end > 20), 'the opening is not returned as one long clip');
  assert.ok(!r.all.some((c) => c.categories.includes('Energetic')), 'nothing is called Energetic without evidence');
  assert.ok(r.all.every((c) => c.tier === 'weak' || c.tier === 'coherent'), 'anything listed is labelled weaker or coherent, never strong');
  // the fallback section: separate, honestly labelled, never the intro / sign-off / whole video / a connecting-word start
  assert.ok(r.coh.length >= 1, 'a coherent segment is offered for this narrated video');
  for (const c of r.coh) {
    assert.ok(!/today i am going|let's start|thank you|bye|that's all/i.test(c.transcript), c.transcript.slice(0, 50));
    assert.ok(c.duration < 32 && !/^(so|he|she|they|it)\b/i.test(c.transcript));
    assert.ok(['low', 'medium'].includes(c.confidence));
  }
  assert.match(verdict, /best coherent segment/i); assert.match(verdict, /not guaranteed/i);
  assert.equal(await page.locator('#clips h3', { hasText: 'Best coherent segments' }).count(), 1);
  assert.equal(await page.locator('#clips h3', { hasText: 'Strong highlights' }).count(), 0, 'no strong section is shown');
  assert.match(await page.textContent('#clips'), /not highlights/i); assert.match(await page.textContent('#clips'), /(Low|Medium) confidence/);
  assert.equal(r.check.ok, true, JSON.stringify(r.check.problems));
  assert.equal(r.scene.ran, true); assert.match(await page.textContent('#verdict'), /Scene detection ran:/);
  assert.equal(await page.locator('.clip').count(), r.all.length);
  const rep = await page.inputValue('#report');
  assert.match(rep, /WHY NO STRONG HIGHLIGHT: /); assert.match(rep, /COHERENT SEGMENT \((low|medium) confidence\) #1 /); assert.match(rep, /COHERENT SEGMENTS \(fallback, not highlights\)/); assert.match(rep, /EVIDENCE: \{/); assert.match(rep, /SCENE DETECTION: ran: \d+ pictures/);
  assert.match(rep, /not provided by this recognizer \(none is invented\)/);
  for (const c of r.all) assert.ok(rep.includes('FULL TEXT: “' + c.transcript + '”'));
  assert.match(rep, /TRANSCRIPT[^\n]*: Today I am going to start this chapter/); assert.match(rep, /RAW RECOGNISER OUTPUT \(NOT TRUSTED/);
  await ctx.close();
});

test('real transcript + a STATIC picture: scene step runs, picture reported as unusable, still no strong highlight', async () => {
  const ctx = await browser.newContext();
  const { page } = await newPage(ctx, { recognizer: 'report', source: reportStatic });
  await runIt(page, reportStatic, { lenSec: 45, minLen: 10, maxLen: 30, numClips: 3 });
  const r = await page.evaluate(() => { const x = window.__highlightsTest.run; return { n: x.clips.length, scene: { ran: x.scene.ran, cuts: x.scene.cuts.length, shifts: x.scene.shifts.length, med: x.scene.activityStats.median, p90: x.scene.activityStats.p90 }, vis: x.analysis.stats.evidence.visual, why: x.analysis.stats.why }; });
  console.log('STATIC:', JSON.stringify(r.scene), JSON.stringify(r.vis));
  assert.equal(r.scene.ran, true); assert.equal(r.scene.cuts, 0); assert.ok(r.scene.p90 < 0.01);
  assert.equal(r.vis.used, false); assert.equal(r.n, 0);
  assert.ok(r.why.some((x) => /Picture activity was not used: the picture is almost static/.test(x)), r.why.join(' | '));
  assert.match(await page.inputValue('#report'), /SCENE DETECTION: ran: \d+ pictures.*pixel change only/);
  await ctx.close();
});

test('real transcript + a picture that is busy only during 14–28 s: the measurement sees it, and the result is still honest (nothing forced, no intro/sign-off clip)', async () => {
  const ctx = await browser.newContext();
  const { page } = await newPage(ctx, { recognizer: 'report', source: reportBurst });
  await runIt(page, reportBurst, { lenSec: 45, minLen: 8, maxLen: 30, numClips: 3 });
  const r = await page.evaluate(() => { const x = window.__highlightsTest.run; return { scene: x.scene, all: x.all, vis: x.analysis.stats.evidence.visual, rep: x.rec.analysis }; });
  const avg = (a) => a.reduce((p, q) => p + q, 0) / Math.max(1, a.length);
  const inB = r.scene.activity.filter((p) => p.t > 14.7 && p.t < 27.5).map((p) => p.a), outB = r.scene.activity.filter((p) => p.t < 13.5 || p.t > 28.7).map((p) => p.a);
  console.log('BURST: inside', avg(inB).toFixed(3), 'outside', avg(outB).toFixed(3), 'used', r.vis.used, 'clips', JSON.stringify(r.all.map((c) => [c.tier, c.start, c.end, c.score, c.categories])));
  assert.ok(avg(inB) > 0.05 && avg(outB) < 0.01, 'real measurement: ' + avg(inB) + ' vs ' + avg(outB));
  assert.equal(r.vis.used, true);
  for (const c of r.all) {
    assert.ok(!/today i am going|thank you|bye|that's all/i.test(c.transcript), 'intro/outro clipped: ' + c.transcript.slice(0, 50));
    assert.ok(c.duration <= 30.01 && c.duration < 27);
    if (c.tier === 'strong') assert.ok(c.categories.some((k) => k !== 'Active picture' && k !== 'Visual' && k !== 'Energetic'), 'strong needs speech evidence: ' + c.categories);
  }
  assert.match(await page.inputValue('#report'), /pixel change only/);
  await ctx.close();
});

test('scene detection that cannot run is reported as not run (no scene claims), and the rest still works', async () => {
  const ctx = await browser.newContext();
  const { page } = await newPage(ctx, { recognizer: 'fixture' });
  await page.evaluate(() => {
    window.__CLIPGEN_TEST__.sceneEnv = { now: () => performance.now(), createVideo: () => ({ removeAttribute() {}, load() {} }), load: async () => { throw new Error('the browser cannot decode this video for scene detection'); } };
  });
  await runIt(page, src);
  const r = await page.evaluate(() => { const x = window.__highlightsTest.run; return { scene: x.scene, passed: x.rec.analysis.scenesPassed, clips: x.clips.length, ok: x.ok, reasons: x.clips.flatMap((c) => c.reasons), cats: x.clips.flatMap((c) => c.categories) }; });
  assert.equal(r.scene.ran, false); assert.equal(r.scene.status, 'unavailable'); assert.deepEqual(r.scene.cuts, []);
  assert.equal(r.passed, 0); assert.ok(r.ok && r.clips >= 1, 'speech + loudness analysis still works');
  assert.ok(!r.reasons.some((x) => /scene cut/i.test(x)) && !r.cats.includes('Visual'));
  assert.match(await page.textContent('#s_scenes'), /not run: this browser could not read the picture/);
  assert.match(await page.textContent('#resultCard'), /Scene detection\s*not run/);
  assert.match(await page.inputValue('#report'), /SCENE DETECTION: not run: this browser could not read the picture/);
  assert.match(await page.textContent('#verdict'), /Scene detection not run/);
  await ctx.close();
});

test('scene detection can be turned off: the step is skipped and the report says so', async () => {
  const ctx = await browser.newContext();
  const { page } = await newPage(ctx, { recognizer: 'fixture' });
  await page.setInputFiles('#file', src);
  await page.fill('#lenSec', '150'); await page.fill('#minLen', '15'); await page.fill('#maxLen', '35');
  await page.uncheck('#useScenes');
  await page.click('#btnRun'); await page.waitForSelector('#resultCard:not(.hidden)', { timeout: 120000 });
  const sc = await page.evaluate(() => window.__highlightsTest.run.scene);
  assert.equal(sc.status, 'skipped'); assert.equal(sc.ran, false);
  assert.match(await page.inputValue('#report'), /SCENE DETECTION: not run: you turned it off/);
  await ctx.close();
});

test('silent video: honest "No highlights found"', async () => {
  const ctx = await browser.newContext();
  const { page } = await newPage(ctx, { recognizer: 'empty' });
  await runIt(page, silent, { lenSec: 30 });
  const verdict = await page.textContent('#verdict');
  assert.match(verdict, /No strong highlights found/);
  assert.equal(await page.locator('.clip').count(), 0);
  await ctx.close();
});

test('real recognizer path with the CDN unreachable: stops honestly', async () => {
  const ctx = await browser.newContext();
  await ctx.route(/cdn\.jsdelivr\.net|huggingface\.co|unpkg\.com/, (r) => r.abort());
  const { page } = await newPage(ctx, { recognizer: 'none' });
  await runIt(page, src, { lenSec: 30 });
  const verdict = await page.textContent('#verdict');
  assert.match(verdict, /NOT FINISHED/);
  assert.match(verdict, /speech engine could not be started/);
  assert.equal(await page.locator('.clip').count(), 0);
  await ctx.close();
});

test('video without an audio track gives a clear error', async () => {
  const ctx = await browser.newContext();
  const { page } = await newPage(ctx, { recognizer: 'fixture', source: noAudio });
  await runIt(page, noAudio, { lenSec: 10 });
  const verdict = await page.textContent('#verdict');
  assert.match(verdict, /NOT FINISHED/);
  assert.match(verdict, /no audio track/i);
  await ctx.close();
});

/* ---------- sound check + speech gate on the page (SYNTHETIC audio; stand-in recogniser that behaves like Whisper does on non-speech) ---------- */
const asrCalls = (page) => page.evaluate(() => window.__asrCalls || 0);
const small = { startSec: 0, lenSec: 30, minLen: 5, maxLen: 20, gate: true };
test('silent video: the sound check says silence (high confidence, measured), speech recognition is NOT run, nothing is invented, no loudness-only guesses', async () => {
  const ctx = await browser.newContext(); const { page, errors } = await newPage(ctx, { recognizer: 'hallucinate', source: silentSrc });
  await runIt(page, silentSrc, small);
  assert.equal(await asrCalls(page), 0, 'the recogniser was never called');
  const r = await page.evaluate(() => { const x = window.__highlightsTest.run; return { mode: x.analysis.mode, n: x.clips.length, all: x.all.length, words: x.words.length, sound: x.rec.sound, asr: x.rec.asr || null, skipped: x.rec.asrSkipped || null }; });
  assert.equal(r.sound.overall, 'silence'); assert.equal(r.sound.confidence, 'high'); assert.equal(r.sound.decision.runAsr, false);
  assert.equal(r.mode, 'no-speech'); assert.equal(r.n, 0); assert.equal(r.all, 0); assert.equal(r.words, 0); assert.ok(r.skipped && r.asr === null);
  const verdict = await page.textContent('#verdict');
  assert.match(verdict, /^No strong highlights found/); assert.match(verdict, /silence — high confidence \(measured level\)/); assert.match(verdict, /skipped/i);
  assert.match(await page.textContent('#s_asr'), /skipped/i); assert.match(await page.textContent('#s_model'), /skipped/i);
  assert.equal(await page.locator('#clips .clip').count(), 0);
  const rep = await page.inputValue('#report'); assert.match(rep, /SOUND CHECK: silence · high confidence/); assert.match(rep, /SPEECH RECOGNITION: SKIPPED/);
  assert.deepEqual(errors, []); await ctx.close();
});
test('ambient video with no speech and no music (footsteps + wind, like the bear clip): classified ambient, recognition skipped, "[MUSIC PLAYING]" can never appear', async () => {
  const ctx = await browser.newContext(); const { page, errors } = await newPage(ctx, { recognizer: 'hallucinate', source: ambientSrc });
  await runIt(page, ambientSrc, small);
  assert.equal(await asrCalls(page), 0);
  const r = await page.evaluate(() => { const x = window.__highlightsTest.run; return { mode: x.analysis.mode, words: x.words.length, sound: x.rec.sound, report: window.__highlightsTest.report ? window.__highlightsTest.report() : null }; });
  assert.equal(r.sound.overall, 'ambient'); assert.notEqual(r.sound.confidence, 'high'); assert.equal(r.mode, 'no-speech'); assert.equal(r.words, 0);
  const verdict = await page.textContent('#verdict'); assert.match(verdict, /ambient noise/); assert.ok(!/MUSIC PLAYING/i.test(verdict + await page.textContent('#clips')));
  assert.deepEqual(errors, []); await ctx.close();
});
test('forcing recognition on an ambient video: the recogniser runs, its split "[MUSIC PLAYING]" and "Thank you." are removed, the claim is reported as UNVERIFIED, the audio still says ambient', async () => {
  const ctx = await browser.newContext(); const { page, errors } = await newPage(ctx, { recognizer: 'hallucinate', source: ambientSrc });
  await runIt(page, ambientSrc, Object.assign({}, small, { gate: false }));          // gate:false → "Always run speech recognition" is ticked
  assert.equal(await asrCalls(page), 1);
  const r = await page.evaluate(() => { const x = window.__highlightsTest.run; return { mode: x.analysis.mode, words: x.words.length, gate: x.rec.gate, sound: x.rec.sound }; });
  assert.equal(r.words, 0, 'no word survives'); assert.equal(r.gate.claims.musicTags, 1); assert.equal(r.gate.tags.length, 1); assert.equal(r.gate.stock.length, 1);
  assert.equal(r.sound.overall, 'ambient'); assert.equal(r.mode, 'no-speech');
  const text = await page.inputValue('#report');
  assert.match(text, /RECOGNISER CLAIMED MUSIC 1× — UNVERIFIED/); assert.match(text, /SOUND CHECK: ambient/); assert.match(text, /forced on by the user/); assert.match(text, /SPEECH GATE: 4 recognised chunk\(s\) → 0 kept/);
  const verdict = await page.textContent('#verdict'); assert.match(verdict, /sound tag/i); assert.match(verdict, /not evidence/i);
  assert.deepEqual(errors, []); await ctx.close();
});
test('music-only video: sound check says music (from the AUDIO, not from the tag); speech recognition is NOT run by default, so no tag can appear', async () => {
  const ctx = await browser.newContext(); const { page, errors } = await newPage(ctx, { recognizer: 'hallucinate', source: musicSrc });
  await runIt(page, musicSrc, small);
  assert.equal(await asrCalls(page), 0, 'music is not speech: recognition is skipped by default');
  const r = await page.evaluate(() => { const x = window.__highlightsTest.run; return { words: x.words.length, sound: x.rec.sound, mode: x.analysis.mode }; });
  assert.equal(r.sound.overall, 'music'); assert.equal(r.sound.decision.runAsr, false); assert.equal(r.words, 0); assert.equal(r.mode, 'no-speech');
  const verdict = await page.textContent('#verdict'); assert.match(verdict, /music/i); assert.ok(!/ \[MUSIC/.test(verdict));
  assert.deepEqual(errors, []); await ctx.close();
});
test('music-only video with "Always run speech recognition" ticked: it runs, its [MUSIC PLAYING] tag is removed and reported as an UNVERIFIED claim, raw output stays separate', async () => {
  const ctx = await browser.newContext(); const { page, errors } = await newPage(ctx, { recognizer: 'hallucinate', source: musicSrc });
  await runIt(page, musicSrc, Object.assign({}, small, { gate: false }));
  assert.equal(await asrCalls(page), 1, 'forced');
  const r = await page.evaluate(() => { const x = window.__highlightsTest.run; return { words: x.words.length, sound: x.rec.sound, gate: x.rec.gate, raw: x.rec.raw }; });
  assert.equal(r.sound.overall, 'music'); assert.equal(r.words, 0); assert.equal(r.gate.claims.musicTags, 1); assert.ok(/MUSIC/i.test(r.raw.text), 'the raw recogniser text is kept for the report');
  const rep = await page.inputValue('#report'); assert.match(rep, /RAW RECOGNISER OUTPUT \(NOT TRUSTED[^\n]*MUSIC/i); assert.match(rep, /TRUSTED TRANSCRIPT: none/); assert.match(rep, /RECOGNISER CLAIMED MUSIC 1× — UNVERIFIED/);
  assert.deepEqual(errors, []); await ctx.close();
});
test('the SAME tag over a speech-like video makes no difference to what the sound check says: it reports speech from the audio', async () => {
  const ctx = await browser.newContext(); const { page, errors } = await newPage(ctx, { recognizer: 'hallucinate', source: talkSrc });
  await runIt(page, talkSrc, small);
  assert.equal(await asrCalls(page), 1);
  const r = await page.evaluate(() => { const x = window.__highlightsTest.run; return { sound: x.rec.sound, gate: x.rec.gate }; });
  assert.ok(['speech', 'mixed'].includes(r.sound.overall), r.sound.overall); assert.equal(r.sound.decision.runAsr, true);
  assert.equal(r.gate.stock.length, 0, '"Thank you." over speech-like sound is kept');
  assert.deepEqual(errors, []); await ctx.close();
});
test('speech-like video, recogniser returning real words: not skipped, normal transcript analysis (the speech path is unchanged)', async () => {
  const ctx = await browser.newContext(); const { page, errors } = await newPage(ctx, { recognizer: 'short', source: talkSrc });
  await runIt(page, talkSrc, small);
  assert.equal(await asrCalls(page), 1);
  const r = await page.evaluate(() => { const x = window.__highlightsTest.run; return { mode: x.analysis.mode, words: x.words.length, decision: x.rec.sound.decision }; });
  assert.equal(r.mode, 'transcript'); assert.ok(r.words >= 10); assert.equal(r.decision.runAsr, true);
  assert.deepEqual(errors, []); await ctx.close();
});

/* ---- sound model (YAMNet) flow: consent, gate, release, failure, override. The model is a STAND-IN that returns scripted scores; this tests the page, not YAMNet. ---- */
const events = (page) => page.evaluate(() => window.__events.slice());
const dialogs = new WeakMap();
const runWith = async (page, file, { yamnet = false, force = false, answer = true } = {}) => {
  const seen = []; dialogs.set(page, seen); page.removeAllListeners('dialog'); page.on('dialog', async (d) => { seen.push(d.message()); if (answer) await d.accept(); else await d.dismiss(); });
  if (yamnet) await page.check('#useYamnet');
  await runIt(page, file, Object.assign({}, small, { gate: !force }));
};
test('sound model: NOT ticked → the model is never requested (no download), the simple check decides, the report says so', async () => {
  const ctx = await browser.newContext(); const { page, errors } = await newPage(ctx, { recognizer: 'hallucinate', source: ambientSrc, yamnet: 'speech' });
  await runWith(page, ambientSrc);
  assert.ok(!(await events(page)).some((e) => e.startsWith('yamnet-load')), 'no download without consent'); assert.equal(await asrCalls(page), 0);
  assert.match(await page.inputValue('#report'), /SOUND MODEL: NOT USED — you have not allowed the one-time download/); assert.match(await page.textContent('#yamnetNote'), /one-time download, about 17\.5 MB in total.*≈ 7\.5 MB.*≈ 10 MB/i);
  assert.deepEqual(errors, []); await ctx.close();
});
test('sound model ticked + model hears credible speech → loaded with consent, released BEFORE speech recognition starts, recognition runs, report shows the model evidence', async () => {
  const ctx = await browser.newContext(); const { page, errors } = await newPage(ctx, { recognizer: 'short', source: talkSrc, yamnet: 'speech' });
  await runWith(page, talkSrc, { yamnet: true });
  const ev = await events(page); assert.ok(ev.includes('yamnet-load:consent')); assert.ok(ev.indexOf('yamnet-dispose') > ev.indexOf('yamnet-load:consent') && ev.indexOf('yamnet-dispose') < ev.indexOf('asr'), 'order: ' + ev.join(','));
  assert.equal(await asrCalls(page), 1);
  const rep = await page.inputValue('#report'); assert.match(rep, /SOUND MODEL: YAMNet used · downloaded 7.15 MB/); assert.match(rep, /released afterwards: yes/); assert.match(rep, /SPEECH EVIDENCE: verdict credible \(yamnet\) · CREDIBLE speech \d+(\.\d)? s/); assert.match(rep, /TRUSTED TRANSCRIPT \(after the gate/);
  const r = await page.evaluate(() => window.__highlightsTest.run.rec.sound); assert.equal(r.overall, 'speech'); assert.match(r.method, /yamnet/);
  assert.ok(await page.evaluate(() => localStorage.getItem('clipgen-yamnet-consent') === '1'), 'consent remembered in this browser');
  const dlg = dialogs.get(page); assert.equal(dlg.length, 1, 'asked exactly once, before downloading'); assert.match(dlg[0], /about 17\.5 MB in total/); assert.match(dlg[0], /sound model \(YAMNet\): about 7\.5 MB/); assert.match(dlg[0], /ONNX Runtime\): about 10 MB/); assert.match(dlg[0], /never uploaded/);
  assert.deepEqual(errors, []); await ctx.close();
});
const copyOf = async (page) => { await page.evaluate(() => { window.__copied = null; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copied = t; } } }); }); await page.click('#btnCopy'); await page.waitForFunction(() => window.__copied !== null); return page.evaluate(() => window.__copied); };
test('sound diagnostics: the page shows a SHORT read-only summary, the long tables are only in Copy report, and the verdict is the same as without them', async () => {
  const ctx = await browser.newContext(); const { page, errors } = await newPage(ctx, { recognizer: 'short', source: talkSrc, yamnet: 'speech' });
  await runWith(page, talkSrc, { yamnet: true });
  const rep = await page.inputValue('#report');
  assert.match(rep, /SOUND DIAGNOSTICS \(read-only — nothing below was used for any decision\): \d+ windows · audio \d+ samples = [\d.]+ s/); assert.match(rep, /log-mel \d+×64 checksum [0-9a-f]{8}/);
  assert.match(rep, /DIAG TOP-1 CLASS PER WINDOW: #\d+ Speech ×\d+/); assert.match(rep, /DIAG SPEECH CLASSES/); assert.match(rep, /DIAG LOUDNESS/); assert.match(rep, /tap Copy report/);
  assert.ok(!/TOP 10 PER WINDOW|FOCUS TABLE \(CSV\)|^w000 t=/m.test(rep), 'the long per-window tables are NOT in the on-page report');
  const copied = await copyOf(page);
  assert.ok(copied.startsWith(rep), 'Copy report = the on-page report …'); assert.match(copied, /===== SOUND MODEL DIAGNOSTICS \(appended by Copy report/); assert.match(copied, /TOP 10 PER WINDOW \(class index, official name, raw score\):/);
  const top = copied.split('\n').filter((l) => /^w\d{3} t=/.test(l)); const n = await page.evaluate(() => window.__highlightsTest.run.rec.soundModel.patches);
  assert.equal(top.length, n, 'one top-10 line per window'); assert.match(top[0], /\| #\d+ Speech 0\.900 ;/); assert.equal(top[0].split(' ; ').length, 10);
  assert.match(copied, /FOCUS TABLE \(CSV\) columns: window,t,rmsDbfs,gate_speech/); assert.match(copied, /===== END OF SOUND MODEL DIAGNOSTICS =====/);
  const r = await page.evaluate(() => window.__highlightsTest.run); assert.equal(r.rec.sound.speech.verdict, 'credible'); assert.equal(r.rec.sound.overall, 'speech'); assert.equal(r.soundDecision.runAsr, true); assert.equal(await asrCalls(page), 1);
  assert.ok(r.diag.ok && r.diag.input.sampleCount > 0 && r.diag.input.mel.checksum.length === 8);
  assert.deepEqual(errors, []); await ctx.close();
});
test('sound diagnostics: if the browser refuses the clipboard, the manual-copy fallback holds the complete report including the tables', async () => {
  const ctx = await browser.newContext(); const { page, errors } = await newPage(ctx, { recognizer: 'short', source: talkSrc, yamnet: 'speech' });
  await runWith(page, talkSrc, { yamnet: true });
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('denied'); } } }));
  await page.click('#btnCopy'); await page.waitForFunction(() => /Select all and copy manually/.test(document.querySelector('#btnCopy').textContent));
  const box = await page.inputValue('#report'); assert.match(box, /TOP 10 PER WINDOW/); assert.match(box, /^ClipGen AI highlights report/); assert.deepEqual(errors, []); await ctx.close();
});
test('sound diagnostics: not used / failed model → no diagnostics lines and Copy report adds nothing', async () => {
  let ctx = await browser.newContext(); let { page, errors } = await newPage(ctx, { recognizer: 'hallucinate', source: ambientSrc, yamnet: 'speech' });
  await runWith(page, ambientSrc);                                         // model not ticked
  let rep = await page.inputValue('#report'); assert.ok(!/SOUND DIAGNOSTICS|DIAG /.test(rep)); assert.equal(await copyOf(page), rep); assert.deepEqual(errors, []); await ctx.close();
  ctx = await browser.newContext(); ({ page, errors } = await newPage(ctx, { recognizer: 'short', source: talkSrc, yamnet: 'fail' }));
  await runWith(page, talkSrc, { yamnet: true });                          // download fails
  rep = await page.inputValue('#report'); assert.ok(!/SOUND DIAGNOSTICS|DIAG /.test(rep)); assert.match(rep, /REQUESTED BUT FAILED/); assert.equal(await copyOf(page), rep); assert.deepEqual(errors, []); await ctx.close();
});
test('sound diagnostics: invalid score values (NaN / Infinity) from the model are counted in the report and the run still finishes without errors', async () => {
  const ctx = await browser.newContext(); const { page, errors } = await newPage(ctx, { recognizer: 'short', source: talkSrc, yamnet: 'nan' });
  await runWith(page, talkSrc, { yamnet: true });
  const rep = await page.inputValue('#report'); assert.match(rep, /VERDICT: /); assert.match(rep, /invalid scores [1-9]\d* non-finite, 0 outside 0\.\.1 · PROBLEMS: [1-9]\d* non-finite score value\(s\)/);
  const copied = await copyOf(page); assert.ok(!/NaN|Infinity/.test(copied.split('===== SOUND MODEL DIAGNOSTICS')[1].split('\n').filter((l) => /^w\d{3} /.test(l)).join('\n')), 'invalid values never appear as predictions');
  assert.deepEqual(errors, []); await ctx.close();
});
test('sound model: tapping Cancel on the download question → NOTHING is downloaded, the box is un-ticked, consent is not remembered, the page continues with the simple check', async () => {
  const ctx = await browser.newContext(); const { page, errors } = await newPage(ctx, { recognizer: 'hallucinate', source: ambientSrc, yamnet: 'speech' });
  await runWith(page, ambientSrc, { yamnet: true, answer: false });
  assert.equal(dialogs.get(page).length, 1); assert.ok(!(await events(page)).some((e) => e.startsWith('yamnet-load')), 'no download after Cancel');
  assert.ok(!(await page.isChecked('#useYamnet'))); assert.ok(await page.evaluate(() => localStorage.getItem('clipgen-yamnet-consent') === null));
  assert.match(await page.inputValue('#report'), /SOUND MODEL: NOT USED/); assert.equal(await asrCalls(page), 0);
  assert.deepEqual(errors, []); await ctx.close();
});
test('sound model already stored → no question, no download prompt (nothing new to ask)', async () => {
  const ctx = await browser.newContext(); await ctx.addInitScript(() => { window.__YAM_STORED = true; }); const { page, errors } = await newPage(ctx, { recognizer: 'short', source: talkSrc, yamnet: 'speech' });
  await runWith(page, talkSrc, { yamnet: true }); assert.equal(dialogs.get(page).length, 0); assert.ok((await events(page)).includes('yamnet-load:consent'));
  assert.deepEqual(errors, []); await ctx.close();
});
test('sound model hears ANIMAL + wind only → speech recognition SKIPPED, animal sounds reported separately from speech, no transcript, no-speech result', async () => {
  const ctx = await browser.newContext(); const { page, errors } = await newPage(ctx, { recognizer: 'hallucinate', source: talkSrc, yamnet: 'animal' });
  await runWith(page, talkSrc, { yamnet: true });                   // the signal check alone would call this audio speech-like; the sound model overrides
  assert.equal(await asrCalls(page), 0, 'not run'); const rep = await page.inputValue('#report');
  assert.match(rep, /SPEECH RECOGNITION: SKIPPED/); assert.match(rep, /OTHER SOUNDS \(YAMNet, reported separately, never used as speech evidence\): animal sounds: .*Growling/); assert.match(rep, /CREDIBLE speech 0 s/);
  const r = await page.evaluate(() => { const x = window.__highlightsTest.run; return { mode: x.analysis.mode, words: x.words.length, overall: x.rec.sound.overall, groups: x.rec.sound.groups }; });
  assert.equal(r.mode, 'no-speech'); assert.equal(r.words, 0); assert.equal(r.overall, 'ambient'); assert.ok(r.groups.animal.top.some((t) => t.label === 'Growling'));
  assert.ok(!/MUSIC PLAYING|Thank you/.test(await page.textContent('#clips')));
  assert.deepEqual(errors, []); await ctx.close();
});
test('sound model gives only a short blip of speech → "uncertain": skipped by default; with "Always run speech recognition" it runs and the transcript is labelled UNVERIFIED', async () => {
  let ctx = await browser.newContext(); let { page, errors } = await newPage(ctx, { recognizer: 'short', source: talkSrc, yamnet: 'blip' });
  await runWith(page, talkSrc, { yamnet: true }); assert.equal(await asrCalls(page), 0);
  assert.equal(await page.evaluate(() => window.__highlightsTest.run.rec.sound.speech.verdict), 'uncertain'); assert.match(await page.inputValue('#report'), /SPEECH RECOGNITION: SKIPPED · Speech is not clearly present/);
  assert.deepEqual(errors, []); await ctx.close();
  ({ page, errors, ctx } = await (async () => { const c = await browser.newContext(); const r = await newPage(c, { recognizer: 'short', source: talkSrc, yamnet: 'blip' }); return Object.assign(r, { ctx: c }); })());
  await runWith(page, talkSrc, { yamnet: true, force: true }); assert.equal(await asrCalls(page), 1, 'forced');
  const rep = await page.inputValue('#report'); assert.match(rep, /UNVERIFIED TRANSCRIPT \(speech recognition was forced over audio the sound check did not find credible speech/); assert.match(rep, /forced on by the user/);
  assert.deepEqual(errors, []); await ctx.close();
});
test('sound model download FAILS → clear message in the step and report, the simple check decides (speech-like audio still processed, noise still skipped), page keeps working', async () => {
  let ctx = await browser.newContext(); let { page, errors } = await newPage(ctx, { recognizer: 'short', source: talkSrc, yamnet: 'fail' });
  await runWith(page, talkSrc, { yamnet: true });
  assert.match(await page.textContent('#s_sound'), /could not be used \(network\)/); assert.match(await page.textContent('#s_sound'), /retry the download/);
  const rep = await page.inputValue('#report'); assert.match(rep, /SOUND MODEL: REQUESTED BUT FAILED \(network\)/);
  assert.equal(await page.evaluate(() => window.__highlightsTest.run.rec.sound.method), 'dsp-v2'); assert.ok(await page.locator('#verdict').count() === 1);
  assert.deepEqual(errors, []); await ctx.close();
  ({ page, errors, ctx } = await (async () => { const c = await browser.newContext(); const r = await newPage(c, { recognizer: 'hallucinate', source: ambientSrc, yamnet: 'fail' }); return Object.assign(r, { ctx: c }); })());
  await runWith(page, ambientSrc, { yamnet: true }); assert.equal(await asrCalls(page), 0); assert.deepEqual(errors, []); await ctx.close();
});
test('sound model: stored state is shown, "Remove the stored sound model" clears it, and consent is remembered across a reload', async () => {
  const ctx = await browser.newContext(); const { page, errors } = await newPage(ctx, { recognizer: 'short', source: talkSrc, yamnet: 'speech' });
  assert.match(await page.textContent('#yamnetState'), /not downloaded/); assert.ok(await page.locator('#btnYamnetClear').evaluate((e) => e.classList.contains('hidden')));
  await runWith(page, talkSrc, { yamnet: true });
  assert.match(await page.textContent('#yamnetState'), /stored in this browser/); assert.ok(!(await page.locator('#btnYamnetClear').evaluate((e) => e.classList.contains('hidden'))));
  await page.click('#btnYamnetClear'); await page.waitForFunction(() => /not downloaded/.test(document.querySelector('#yamnetState').textContent));
  assert.ok((await events(page)).includes('yamnet-clear')); assert.ok(await page.locator('#btnYamnetClear').evaluate((e) => e.classList.contains('hidden')));
  assert.ok(await page.evaluate(() => localStorage.getItem('clipgen-yamnet-consent') === null), 'removing the model also removes the remembered consent'); assert.ok(!(await page.isChecked('#useYamnet')));
  await page.reload(); assert.ok(!(await page.isChecked('#useYamnet')), 'nothing stored → nothing is ticked after a reload, so nothing can download');
  assert.match(await page.textContent('#yamnetState'), /≈7\.5 MB \+ engine ≈10 MB = ≈17\.5 MB/);
  assert.deepEqual(errors, []); await ctx.close();
});

test.after(async () => { await browser.close(); server.close(); });
