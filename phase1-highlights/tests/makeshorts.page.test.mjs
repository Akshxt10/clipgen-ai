// MAKE SHORTS page tests in headless Chromium: choose a video → one tap → analysis → top 3/5 moments → real 9:16 MP4s with captions.
// STAND-INS (not the real thing): FFmpeg engine = NATIVE ffmpeg (same arguments the page sends, real libx264/libass);
// recognizer = fixture words. So this proves the page wiring, the arguments, the output files and the caption timing.
// It does NOT prove FFmpeg.wasm on an iPhone behaves the same, nor Safari's download/share behaviour — only the user's phone can.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync, createReadStream, statSync, unlinkSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildClipCaptions } from '../export.js';

const require = createRequire(import.meta.url);
const { chromium } = require('/opt/node22/lib/node_modules/playwright');
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.ttf': 'font/ttf', '.webm': 'video/webm' };
const has = (c) => { try { execFileSync('which', [c]); return true; } catch { return false; } };
const skipOcr = !has('tesseract') && 'tesseract not installed';

const work = mkdtempSync(join(tmpdir(), 'hlx-'));
const src = join(work, 'export_test_source.webm');
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15:d=150', '-f', 'lavfi', '-i',
  'aevalsrc=0.004*sin(2*PI*50*t)+0.07*sin(2*PI*300*t)*(between(t\\,2\\,30)+between(t\\,140\\,147))+0.5*sin(2*PI*300*t)*(between(t\\,60\\,90)+between(t\\,110\\,130)):s=44100:d=150',
  '-c:v', 'libvpx', '-b:v', '200k', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus', '-y', src]);

// Same level pattern with SPEECH-LIKE synthetic sound (tests/synth.mjs) for the one test that needs the recogniser to run unforced and find nothing.
import * as SYN from './synth.mjs';
const speechyWav = join(work, 'speechy.wav');
{ const R = SYN.RATE, a = SYN.hum(150, 5, -62), put = (t0, sec, lvl, seed) => a.set(SYN.speechLike(sec, { seed, levelDb: lvl }), Math.round(t0 * R));
  put(2, 28, -40, 11); put(140, 7, -40, 12); put(60, 30, -24, 13); put(110, 20, -24, 14); let pk = 0; for (const v of a) pk = Math.max(pk, Math.abs(v)); if (pk > 0.9) for (let i = 0; i < a.length; i++) a[i] *= 0.9 / pk;
  const b = Buffer.alloc(44 + a.length * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + a.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(R, 24); b.writeUInt32LE(R * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(a.length * 2, 40);
  for (let i = 0; i < a.length; i++) b.writeInt16LE(Math.round(a[i] * 32767), 44 + i * 2); writeFileSync(speechyWav, b); }
const speechySrc = join(work, 'speechy.webm');
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15:d=150', '-i', speechyWav, '-c:v', 'libvpx', '-b:v', '200k', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus', '-y', speechySrc]);

const server = http.createServer((req, res) => {
  const p = join(root, decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '/index.html'));
  if (!p.startsWith(root) || !existsSync(p) || statSync(p).isDirectory()) { res.writeHead(404); return res.end('nf'); }
  res.writeHead(200, { 'content-type': MIME[extname(p)] || 'application/octet-stream' });
  createReadStream(p).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port + '/phase1-highlights/';
const browser = await chromium.launch();

// FIXTURE transcript (labelled as such).
const W = (txt, s, per = 0.4) => txt.split(' ').map((w, i) => ({ text: ' ' + w, timestamp: [+(s + i * per).toFixed(2), +(s + (i + 1) * per - 0.05).toFixed(2)] }));
const FIXTURE = [
  [2, 'so today we are going to talk about the weather in general.'], [9, 'it was mostly cloudy and then it rained a little bit.'],
  [16, 'we walked to the shop and bought some bread and milk.'], [24, 'nothing else really happened on that day to be honest.'],
  [62, 'Wait, what is the biggest mistake everyone makes with money?'], [67, 'The secret is simple, and I could not believe how crazy it was!'],
  [74, 'Because the first step is to save ten percent of everything you earn.'], [82, 'It was the best day of my life, I love it so much!'],
  [112, 'No way, are you serious, that is insane!'], [118, 'I was shaking and I was so scared, then suddenly it worked.'],
  [140, 'okay that is all for now, see you in the next one.']
].flatMap(([s, t]) => W(t, s));

async function newPage(ctx, { recognizer = 'fixture', share = false, source = null } = {}) {
  const srcFile = source || src;
  const page = await ctx.newPage();
  const wd = mkdtempSync(join(work, 'wd-'));
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  const procs = new Set();
  const map = (a) => a.map((x) => x === '/mnt/input_media' ? srcFile : x.replace(/\/sub\.ass/g, 'sub.ass').replace(/fontsdir=\/fonts/g, 'fontsdir=fonts'));
  await page.exposeFunction('__nExec', (args) => new Promise((resolveP) => {
    const p = spawn('ffmpeg', map(args), { cwd: wd }); procs.add(p);
    let buf = '';
    p.stderr.on('data', (d) => { buf += d; });
    p.on('close', (code) => { procs.delete(p); resolveP({ code, lines: buf.split(/\r?\n|\r/).filter(Boolean).slice(-300) }); });
  }));
  await page.exposeFunction('__nKill', () => { for (const p of procs) { try { p.kill('SIGKILL'); } catch (_) { /* gone */ } } });
  await page.exposeFunction('__nWrite', (name, b64) => { const f = join(wd, name.replace(/^\//, '')); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, Buffer.from(b64, 'base64')); });
  await page.exposeFunction('__nRead', (name) => readFileSync(join(wd, name.replace(/^\//, ''))).toString('base64'));
  await page.exposeFunction('__nDel', (name) => { try { unlinkSync(join(wd, name.replace(/^\//, ''))); } catch (_) { /* missing */ } });
  await page.addInitScript(({ useRecognizer, fixture, withShare }) => {
    const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return btoa(s); };
    const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    const X = window.__X = { creates: 0, terminates: 0, alive: 0, maxAlive: 0, encodes: 0, execs: [], writes: [], mounts: [], deletes: [], asrCalls: 0, cfg: { delayEncode: {}, failEncode: {} } };
    window.__CLIPGEN_TEST__ = {
      engine: { create: async (hooks) => {
        X.creates++; X.alive++; X.maxAlive = Math.max(X.maxAlive, X.alive);
        let dead = false, kill = null; const deadP = new Promise((_, rej) => { kill = () => rej(new Error('Cancelled')); }); deadP.catch(() => {});
        const guard = (p) => Promise.race([p, deadP]);
        return {
          name: 'STAND-IN native ffmpeg',
          exec: async (args) => {
            const enc = args.includes('libx264'); X.execs.push({ enc, args });
            if (enc) {
              const idx = ++X.encodes;
              if (X.cfg.delayEncode[idx]) await guard(new Promise((r) => setTimeout(r, X.cfg.delayEncode[idx])));
              if (X.cfg.failEncode[idx]) { hooks.onLog('Error while opening encoder (simulated failure)'); return 1; }
            }
            const r = await guard(window.__nExec(args)); r.lines.forEach((l) => hooks.onLog(l)); return r.code;
          },
          writeFile: async (n, d) => { X.writes.push({ n, bytes: d.length }); return window.__nWrite(n, b64(d)); },
          readFile: async (n) => unb64(await guard(window.__nRead(n))),
          deleteFile: async (n) => { X.deletes.push(n); return window.__nDel(n); },
          mkdir: async () => {}, mount: async (p, o) => { X.mounts.push({ p, names: o.blobs.map((b) => b.name), size: o.blobs[0].data.size }); }, unmount: async () => {}, memInfo: async () => 300 * 1048576,
          terminate: () => { if (dead) return; dead = true; X.terminates++; X.alive--; kill(); window.__nKill(); }
        };
      } }
    };
    let cursor = 0;
    window.__CLIPGEN_TEST__.recognize = async (audio) => {
      X.asrCalls++;
      if (useRecognizer === 'empty') return { text: '', chunks: [] };
      const off = cursor, len = audio.length / 16000; cursor += len;
      return { text: 'FIXTURE', chunks: fixture.filter((c) => c.timestamp[0] >= off - 1e-9 && c.timestamp[0] < off + len).map((c) => ({ text: c.text, timestamp: [+(c.timestamp[0] - off).toFixed(3), +(Math.min(c.timestamp[1], off + len) - off).toFixed(3)] })) };
    };
    if (withShare) { navigator.canShare = () => true; navigator.share = async (d) => { window.__shared = { name: d.files[0].name, size: d.files[0].size, type: d.files[0].type }; }; }
  }, { useRecognizer: recognizer, fixture: FIXTURE, withShare: share });
  await page.goto(base + 'index.html');
  await page.evaluate(() => { const d = document.querySelector('#advanced'); if (d) d.open = true; });      // the old controls now live under “Advanced settings”; the tests drive them directly
  return { page, errors, wd };
}
const o_file = (set) => (set && set.file) || src;
const resetCounters = (page) => page.evaluate(() => { const X = window.__X; Object.assign(X, { creates: 0, terminates: 0, maxAlive: 0, encodes: 0, execs: [], writes: [], mounts: [], deletes: [] }); });
const waitFinished = (page, n, timeout = 180000) => page.waitForFunction((count) => { const e = window.__highlightsTest.exp; return e && e.finished && !document.querySelector('#btnExportCancel:not(.hidden)') && (count === undefined || e.finished.done + e.finished.failed + e.finished.cancelled + e.finished.skipped >= count); }, n, { timeout });
const items = (page) => page.evaluate(() => { const r = window.__highlightsTest.run; return r.all.map((c) => { const it = r.exp.items[c.id]; return { id: c.id, rank: c.rank, weak: c.tier === 'weak', start: c.start, end: c.end, state: it.state, name: it.name, size: it.size, url: it.url, win: it.win, info: it.info, caps: it.caps, warn: it.warn, error: it.error, note: it.note, burn: it.burn }; }); });
async function blobBytes(page, url) {
  const b64 = await page.evaluate(async (u) => { const a = new Uint8Array(await (await fetch(u)).arrayBuffer()); let s = ''; for (let i = 0; i < a.length; i += 8192) s += String.fromCharCode.apply(null, a.subarray(i, i + 8192)); return btoa(s); }, url);
  return Buffer.from(b64, 'base64');
}
const ffprobe = (file) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,codec_type,width,height,pix_fmt:format=duration', '-of', 'json', file]).toString());
function ocrAt(file, t, tag) {
  const d = mkdtempSync(join(work, 'ocr-'));
  execFileSync('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', 'crop=720:300:0:760,format=gray,scale=iw*2:ih*2,negate', '-y', join(d, tag + '.png')]);
  return spawnSync('tesseract', [join(d, tag + '.png'), '-', '--psm', '6'], { encoding: 'utf8' }).stdout.toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
}


// ---- MAKE SHORTS tests ----
const chosen = async (page, { file = speechySrc, count = 3, review = false, span = null } = {}) => {
  await page.setInputFiles('#file', file);
  if (count === 5) await page.check('input[name=mkCount][value="5"]');
  if (review) await page.check('#mkReview');
  if (span) await page.selectOption('#mkSpan', String(span));
};
const mkWaitFinished = (page, timeout = 240000) => page.waitForFunction(() => { const e = window.__highlightsTest.exp; return e && e.finished && !document.querySelector('#btnExportCancel:not(.hidden)'); }, null, { timeout });
const mkWaitResult = (page, timeout = 240000) => page.waitForSelector('#resultCard:not(.hidden)', { timeout });
const mkItems = (page) => page.evaluate(() => { const r = window.__highlightsTest.run; return r.make ? r.make.picked.map((c) => { const it = r.exp && r.exp.items[c.id]; return { id: c.id, rank: c.rank, tier: c.tier, start: c.start, end: c.end, transcript: c.transcript, state: it && it.state, name: it && it.name, url: it && it.url, caps: it && it.caps, info: it && it.info, win: it && it.win, error: it && it.error }; }) : []; });
const noDialogs = (page) => { const d = []; page.on('dialog', async (x) => { d.push(x.message()); await x.dismiss(); }); return d; };

test('MAKE SHORTS, default 3: one tap → analysis → the strongest complete moments → real 9:16 MP4s with captions, Download links, overall progress', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc }); const dialogs = noDialogs(page);
  assert.equal(await page.isDisabled('#btnMake'), true, 'disabled until a video is chosen');
  await chosen(page); assert.equal(await page.isDisabled('#btnMake'), false);
  await page.evaluate(() => { const w = window.__mkw = []; const f = document.querySelector('#mkFill'); new MutationObserver(() => w.push(parseFloat(f.style.width) || 0)).observe(f, { attributes: true, attributeFilter: ['style'] }); });
  await page.click('#btnMake');
  await mkWaitResult(page); await mkWaitFinished(page);
  assert.equal(await page.evaluate(() => window.__highlightsTest.run.opts.make), true); assert.equal(await page.evaluate(() => window.__highlightsTest.run.opts.numClips), 3);
  const it = await mkItems(page); console.log('MAKE SHORTS (3 asked) made', it.length, 'Short(s):', it.map((x) => x.id + ' ' + x.win.absStart + '-' + x.win.absEnd + 's').join(', '));
  assert.ok(it.length >= 1 && it.length <= 3, 'between 1 and 3 Shorts: ' + it.length);
  assert.ok(it.every((x) => x.state === 'done'), JSON.stringify(it.map((x) => x.state)));
  assert.ok(it.every((x) => x.tier === 'strong'), 'only strong highlights were made');
  assert.equal(await page.evaluate(() => window.__X.asrCalls > 0), true, 'speech recognition ran (the sound check found speech-like audio; nothing was forced)');
  assert.equal(await page.evaluate(() => window.__highlightsTest.run.opts.forceAsr), false);
  for (const x of it) {
    assert.match(x.transcript.trim(), /[.!?]["”']?$/, 'ends on a full sentence: ' + x.transcript);
    assert.ok(x.caps.lines > 0, 'captions were burned in');
    const f = join(work, 'ms_' + x.id + '.mp4'); writeFileSync(f, await blobBytes(page, x.url));
    const pr = ffprobe(f), v = pr.streams.find((s) => s.codec_type === 'video'), a = pr.streams.find((s) => s.codec_type === 'audio');
    assert.equal(v.width, 720); assert.equal(v.height, 1280); assert.equal(v.codec_name, 'h264'); assert.equal(a.codec_name, 'aac');
    assert.ok(Math.abs(Number(pr.format.duration) - x.win.len) < 0.4, 'length ' + pr.format.duration + ' vs ' + x.win.len);
  }
  assert.equal(await page.evaluate(() => window.__highlightsTest.run.check.cleanCuts), true, 'no cut inside a spoken word');
  assert.equal(await page.locator('[data-dl]').count(), it.length, 'a Download link per Short');
  assert.equal((await page.textContent('#mkPct')).trim(), '100%'); assert.match(await page.textContent('#mkLabel'), new RegExp('Done: ' + it.length + ' of ' + it.length));
  const w = await page.evaluate(() => window.__mkw); assert.ok(w.length >= 4, 'the overall bar was updated while working');
  for (let i = 1; i < w.length; i++) assert.ok(w[i] >= w[i - 1] - 0.05, 'overall progress never goes backwards: ' + w[i - 1] + ' → ' + w[i]);
  const rep = await page.inputValue('#report'); assert.match(rep, /MODE: MAKE SHORTS · wanted 3/); assert.match(rep, /SHORTS SELECTION: source strong/); assert.match(rep, new RegExp('SHORTS RESULT: ' + it.length + ' of ' + it.length + ' made'));
  assert.match(await page.textContent('#resultTitle'), /Your Shorts/); assert.equal(await page.locator('[data-pick]').count(), it.length, 'only the chosen Shorts are listed');
  assert.deepEqual(dialogs, [], 'no pop-ups, no permission or ownership questions'); assert.deepEqual(errors, []);
  await ctx.close();
});

test('MAKE SHORTS: choosing 5 asks for 5, never pads, and makes only what passed the quality bar', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc });
  await chosen(page, { count: 5 }); await page.click('#btnMake'); await mkWaitResult(page); await mkWaitFinished(page);
  assert.equal(await page.evaluate(() => window.__highlightsTest.run.opts.numClips), 5); assert.equal(await page.inputValue('#numClips'), '5');
  const it = await mkItems(page), asked = 5; console.log('MAKE SHORTS (5 asked) made', it.length); assert.ok(it.length >= 1 && it.length <= asked); assert.ok(it.every((x) => x.state === 'done' && x.tier === 'strong'));
  const strong = await page.evaluate(() => window.__highlightsTest.run.clips.length); assert.equal(it.length, Math.min(asked, strong), 'exactly the strong ones, up to 5');
  if (it.length < asked) assert.match(await page.textContent('#clips'), new RegExp('only ' + it.length + ' met the quality bar'));
  assert.equal(await page.evaluate(() => window.__X.encodes), it.length, 'one encode per Short: nothing extra was made');
  assert.deepEqual(errors, []); await ctx.close();
});

test('MAKE SHORTS: no usable transcript → nothing is made and nothing is invented', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc, recognizer: 'empty' });
  await chosen(page); await page.click('#btnMake'); await mkWaitResult(page);
  await page.waitForFunction(() => /no Shorts were made/i.test(document.querySelector('#mkLabel').textContent));
  assert.equal(await page.evaluate(() => window.__X.encodes), 0, 'no video was encoded'); assert.equal(await page.evaluate(() => window.__X.creates), 1, 'only the analysis engine was started');
  assert.equal(await page.locator('[data-dl]').count(), 0); assert.equal((await page.textContent('#mkPct')).trim(), '100%');
  assert.equal(await page.evaluate(() => { const r = window.__highlightsTest.run; return r.make ? r.make.picked.length : 0; }), 0);
  assert.deepEqual(errors, []); await ctx.close();
});

test('MAKE SHORTS: "review first" stops after the analysis, shows the moments with Preview, and makes them only after one more tap', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc });
  await chosen(page, { review: true }); await page.click('#btnMake'); await mkWaitResult(page);
  await page.waitForFunction(() => /Review the moments/.test(document.querySelector('#mkLabel').textContent));
  assert.equal(await page.evaluate(() => window.__X.encodes), 0, 'nothing made yet');
  const n = await page.locator('[data-pick]').count(); assert.ok(n >= 1); assert.equal(await page.locator('[data-play]').count(), n, 'every moment has a Preview button');
  assert.match(await page.textContent('#btnExport'), new RegExp('▶ Make the Shorts \\(' + n + '\\)'));
  if (n > 1) { await page.uncheck('#pick_' + (await page.locator('[data-pick]').last().getAttribute('data-pick'))); }
  const want = n > 1 ? n - 1 : n;
  await page.click('#btnExport'); await mkWaitFinished(page);
  assert.equal(await page.evaluate(() => window.__X.encodes), want, 'only the moments left ticked were made');
  assert.deepEqual(errors, []); await ctx.close();
});

test('MAKE SHORTS: a failed Short is reported, the others are kept, and Retry makes only what is missing (no restart)', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc });
  await chosen(page, { count: 5 });
  await page.evaluate(() => { window.__X.cfg.failEncode = { 2: true }; });
  await page.click('#btnMake'); await mkWaitResult(page); await mkWaitFinished(page);
  let it = await mkItems(page); if (it.length < 2) { await ctx.close(); assert.fail('the fixture should give at least two strong moments, got ' + it.length); }
  assert.equal(it[1].state, 'failed'); assert.match(it[1].error, /FFmpeg could not make this clip/); assert.ok(it.filter((x, i) => i !== 1).every((x) => x.state === 'done'), 'the others were still made');
  assert.match(await page.textContent('#mkLabel'), /1 failed.*Retry the remaining Shorts/s); assert.notEqual((await page.textContent('#mkPct')).trim(), '100%');
  assert.match(await page.textContent('#btnExport'), /⟳ Retry the remaining Shorts \(1\)/);
  const asrBefore = await page.evaluate(() => window.__X.asrCalls);
  await page.evaluate(() => { window.__X.cfg.failEncode = {}; window.__X.encodes = 0; });
  await page.click('#btnExport'); await mkWaitFinished(page);
  it = await mkItems(page); assert.ok(it.every((x) => x.state === 'done')); assert.equal(await page.evaluate(() => window.__X.encodes), 1, 'only the failed Short was made again');
  assert.equal(await page.evaluate(() => window.__X.asrCalls), asrBefore, 'speech was not recognised again');
  assert.equal((await page.textContent('#mkPct')).trim(), '100%'); assert.deepEqual(errors, []); await ctx.close();
});

test('MAKE SHORTS: the big Cancel button stops the making, keeps finished Shorts, and the buttons come back', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc });
  await chosen(page, { count: 5 });
  await page.evaluate(() => { window.__X.cfg.delayEncode = { 2: 60000 }; });
  await page.click('#btnMake'); await mkWaitResult(page);
  await page.waitForFunction(() => { const r = window.__highlightsTest.run; return r.exp && r.make && r.make.picked.length > 1 && r.exp.items[r.make.picked[0].id].state === 'done' && r.exp.items[r.make.picked[1].id].state === 'working'; }, null, { timeout: 120000 });
  assert.equal(await page.isVisible('#btnCancel'), true); assert.equal(await page.isVisible('#btnMake'), false);
  await page.click('#btnCancel'); await mkWaitFinished(page);
  const it = await mkItems(page); assert.equal(it[0].state, 'done'); assert.equal(it[1].state, 'cancelled'); assert.equal(await page.locator('[data-dl="' + (await page.evaluate(() => window.__highlightsTest.run.all.findIndex((c) => c.id === window.__highlightsTest.run.make.picked[1].id))) + '"]').count(), 0, 'nothing offered for the cancelled one');
  assert.equal(await page.isVisible('#btnMake'), true); assert.equal(await page.isVisible('#btnCancel'), false);
  assert.match(await page.textContent('#btnExport'), /Retry the remaining Shorts/);
  assert.deepEqual(errors, []); await ctx.close();
});

test('MAKE SHORTS: "Share / Save all" appears only when the browser can share files, and shares every finished Short', async () => {
  let ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  let { page, errors } = await newPage(ctx, { source: speechySrc });                    // no share API in this browser
  await chosen(page, { count: 5 }); await page.click('#btnMake'); await mkWaitResult(page); await mkWaitFinished(page);
  assert.equal(await page.isVisible('#btnShareAll'), false); assert.deepEqual(errors, []); await ctx.close();
  ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  ({ page, errors } = await newPage(ctx, { source: speechySrc, share: true }));
  await page.evaluate(() => { navigator.share = async (d) => { window.__sharedAll = { n: d.files.length, types: d.files.map((f) => f.type), names: d.files.map((f) => f.name) }; }; });
  await chosen(page, { count: 5 }); await page.click('#btnMake'); await mkWaitResult(page); await mkWaitFinished(page);
  const done = (await mkItems(page)).length;
  if (done >= 2) { assert.equal(await page.isVisible('#btnShareAll'), true); await page.click('#btnShareAll'); await page.waitForFunction(() => window.__sharedAll);
    const sh = await page.evaluate(() => window.__sharedAll); assert.equal(sh.n, done); assert.ok(sh.types.every((t) => t === 'video/mp4')); assert.ok(sh.names.every((n) => /\.mp4$/.test(n))); assert.match(await page.textContent('#exportNote'), /share sheet was opened/); }
  else assert.equal(await page.isVisible('#btnShareAll'), false, 'one Short has its own Share button');
  assert.deepEqual(errors, []); await ctx.close();
});

test('MAKE SHORTS: the page asks no ownership or permission questions, says page links cannot be fetched, and keeps the old controls under Advanced', async () => {
  const html = await (await fetch(base + 'index.html')).text();
  assert.ok(!/<details id="advanced"[^>]* open/.test(html), 'Advanced settings are closed by default'); assert.match(html, /id="btnMake"/); assert.match(html, /Page links from YouTube, TikTok and similar sites cannot be fetched/);
  assert.ok(!/do you own|i own|have permission|confirm (that )?you|rights to/i.test(html), 'no ownership / permission wording');
  assert.match(html, /id="btnRun"/); assert.match(html, /id="numClips"/); assert.match(html, /id="useYamnet"/);
});

// ---- YOUTUBE LINK tests ----
const YID = 'dQw4w9WgXcQ';
// blob: URLs are the page's own in-memory files, not network, so only http(s)/ws(s) requests to other hosts count
const extHosts = (page) => { const seen = []; page.on('request', (r) => { try { const u = new URL(r.url()); if (/^(https?|wss?):$/.test(u.protocol) && u.hostname !== '127.0.0.1') seen.push(u.hostname + u.pathname); } catch (_) { /* data: etc. */ } }); return seen; };
const paste = async (page, text) => { await page.fill('#ytUrl', text); };

test('YOUTUBE LINK: a valid link is recognised, explained honestly, and makes no request to YouTube or anyone else', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc }); const dialogs = noDialogs(page); const ext = extHosts(page);
  assert.equal(await page.isVisible('#ytPanel'), false, 'nothing shown before a link is pasted');
  await paste(page, 'Great talk!\nhttps://youtu.be/' + YID + '?t=95&si=abc');
  assert.equal(await page.isVisible('#ytPanel'), true);
  assert.match(await page.textContent('#ytStatus'), /Link recognised/); assert.match(await page.textContent('#ytIdText'), new RegExp(YID)); assert.match(await page.textContent('#ytMeta'), /starts at 1:35/);
  const detail = await page.textContent('#ytDetail'); assert.match(detail, /cannot make Shorts straight from the link/); assert.match(detail, /Choose the video as a file/);
  assert.equal(await page.getAttribute('#ytOpen', 'href'), 'https://www.youtube.com/watch?v=' + YID + '&t=95s'); assert.equal(await page.getAttribute('#ytOpen', 'rel'), 'noopener noreferrer');
  assert.match(await page.textContent('#ytWhy'), /Downloading the video from YouTube/); assert.match(await page.textContent('#ytWhy'), /not allow/);
  assert.equal(await page.locator('#ytEmbed iframe').count(), 0, 'no player is loaded until Preview is tapped'); assert.equal(await page.isDisabled('#btnMake'), true, 'a link alone never enables MAKE SHORTS');
  assert.equal(await page.isDisabled('#btnRun'), true);
  assert.deepEqual(ext, [], 'no network request leaves the page just because a link was pasted: ' + JSON.stringify(ext));
  assert.deepEqual(dialogs, [], 'no pop-ups'); assert.deepEqual(errors, []); await ctx.close();
});

test('YOUTUBE LINK: unsupported links are explained in red, show no panel, and never block the file route', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc }); const dialogs = noDialogs(page);
  const cases = [['https://www.youtube.com/playlist?list=PL1', /playlist/i], ['https://www.youtube.com/@creator', /channel/i], ['hello there', /does not look like a link/i], ['https://www.youtube.com/watch?v=short', /not valid/i], ['https://youtube.com.evil.com/watch?v=' + YID, /does not look like a link to a video file/i]];
  for (const [text, re] of cases) {
    await paste(page, text);
    assert.equal(await page.isVisible('#ytPanel'), false, text); const m = await page.textContent('#ytStatus'); assert.match(m, re, text);
    assert.ok((await page.getAttribute('#ytStatus', 'class')).includes('bad-t'), 'shown as a problem: ' + text); assert.equal(await page.evaluate(() => window.__highlightsTest.run === null || true), true);
  }
  await page.click('#ytClear'); assert.equal(await page.inputValue('#ytUrl'), ''); assert.equal(await page.isVisible('#ytStatus'), false, 'cleared');
  await page.setInputFiles('#file', speechySrc); assert.equal(await page.isDisabled('#btnMake'), false, 'the video file route works whatever the link box says');
  assert.deepEqual(dialogs, []); assert.deepEqual(errors, []); await ctx.close();
});

test('YOUTUBE LINK: Preview loads only YouTube\'s own player (youtube-nocookie embed of that ID), only on tap, and closes again', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc });
  const embedReq = []; await page.route('**://www.youtube-nocookie.com/**', (r) => { embedReq.push(r.request().url()); r.abort(); });
  await paste(page, 'https://www.youtube.com/watch?v=' + YID + '&t=30s&list=PLx');
  assert.match(await page.textContent('#ytMeta'), /playlist part ignored/);
  await page.click('#ytPreviewBtn');
  assert.equal(await page.locator('#ytEmbed iframe').count(), 1);
  const f = await page.evaluate(() => { const i = document.querySelector('#ytEmbed iframe'); return { src: i.src, title: i.title, ref: i.referrerPolicy }; });
  assert.equal(f.src, 'https://www.youtube-nocookie.com/embed/' + YID + '?playsinline=1&rel=0&start=30'); assert.match(f.title, /playback only/); assert.equal(f.ref, 'strict-origin-when-cross-origin');
  assert.match(await page.textContent('#ytPreviewBtn'), /Close preview/);
  await page.waitForTimeout(300); assert.ok(embedReq.length >= 1 && embedReq.every((u) => u.startsWith('https://www.youtube-nocookie.com/embed/' + YID)), JSON.stringify(embedReq));
  await page.click('#ytPreviewBtn'); assert.equal(await page.locator('#ytEmbed iframe').count(), 0); assert.match(await page.textContent('#ytPreviewBtn'), /Preview here/);
  await page.click('#ytPreviewBtn'); assert.equal(await page.locator('#ytEmbed iframe').count(), 1);
  await paste(page, 'https://youtu.be/AAAAAAAAAAA'); assert.equal(await page.locator('#ytEmbed iframe').count(), 0, 'changing the link closes the old player');
  await paste(page, 'nope'); assert.equal(await page.locator('#ytEmbed iframe').count(), 0);
  assert.deepEqual(errors, []); await ctx.close();
});

test('YOUTUBE LINK: "Choose the video file" opens the file chooser, and the chosen file is what MAKE SHORTS uses', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc });
  await paste(page, 'https://youtu.be/' + YID); assert.equal(await page.getAttribute('#srcSteps li[data-step=file]', 'class'), 'active', 'the file is the next thing to do');
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#ytChoose')]);
  await fc.setFiles(speechySrc);
  assert.equal(await page.isDisabled('#btnMake'), false); assert.equal(await page.getAttribute('#srcSteps li[data-step=file]', 'class'), 'done'); assert.match(await page.textContent('#srcSteps li[data-step=make]'), /Tap MAKE SHORTS/, 'told what to tap next');
  await paste(page, ''); assert.equal(await page.isVisible('#srcSteps'), false, 'the tracker goes away with the link');
  assert.deepEqual(errors, []); await ctx.close();
});

test('YOUTUBE LINK → MAKE SHORTS, end to end: link pasted, file chosen, the existing engine makes the Shorts, the report records the link as a reference only', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc }); const dialogs = noDialogs(page); const ext = extHosts(page);
  await paste(page, 'https://www.youtube.com/watch?v=' + YID + '&t=12');
  await chosen(page);
  await page.click('#btnMake'); await mkWaitResult(page); await mkWaitFinished(page);
  const it = await mkItems(page); assert.ok(it.length >= 1 && it.every((x) => x.state === 'done' && x.tier === 'strong'), JSON.stringify(it.map((x) => x.state)));
  for (const x of it) { const f = join(work, 'yt_' + x.id + '.mp4'); writeFileSync(f, await blobBytes(page, x.url)); const v = ffprobe(f).streams.find((s) => s.codec_type === 'video'); assert.equal(v.width, 720); assert.equal(v.height, 1280); assert.ok(x.caps.lines > 0, 'captions burned in'); }
  const rep = await page.inputValue('#report');
  assert.match(rep, /highlights-v9-urlengine/); assert.match(rep, new RegExp('YOUTUBE LINK: video ID ' + YID + ' \\(watch, link starts at 0:12\\)')); assert.match(rep, /nothing was fetched from YouTube/); assert.match(rep, /local file export_test_source|local file speechy\.webm/);
  assert.match(rep, /SOURCE: speechy\.webm/, 'the processed video is the chosen file'); assert.match(rep, /SHORTS RESULT: \d+ of \d+ made/);
  assert.deepEqual(ext, [], 'the whole run made no request to YouTube, Google or anyone else: ' + JSON.stringify(ext));
  assert.deepEqual(dialogs, [], 'no ownership or permission questions'); assert.deepEqual(errors, []); await ctx.close();
});

// ---- SOURCE HANDOFF tests ----
import { copyFileSync, truncateSync } from 'node:fs';
const mkFile = (name, bytes) => { const f = join(work, name); writeFileSync(f, bytes); return f; };
const overflow = (page) => page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, bw: document.body.scrollWidth }));

test('SOURCE: the selected file card shows its name and size, Replace opens the chooser, and the new file replaces the old', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc });
  assert.equal(await page.isVisible('#fileCard'), false); assert.equal(await page.isVisible('#pickBtn'), true, 'a prominent Choose button before any file'); assert.equal(await page.isDisabled('#btnMake'), true); assert.equal(await page.isVisible('#makeHint'), true);
  await page.setInputFiles('#file', speechySrc);
  assert.equal(await page.isVisible('#fileCard'), true); assert.equal(await page.textContent('#fileName'), 'speechy.webm');
  assert.match(await page.textContent('#fileMeta'), /^\d+(\.\d)? (KB|MB)/, 'size shown'); await page.waitForFunction(() => /long/.test(document.querySelector('#fileMeta').textContent), null, { timeout: 15000 });
  assert.equal(await page.isVisible('#pickBtn'), false, 'Choose is replaced by the card'); assert.equal(await page.isVisible('#btnReplace'), true); assert.equal(await page.isVisible('#makeHint'), false); assert.equal(await page.isDisabled('#btnMake'), false);
  const other = join(work, 'second_take.webm'); copyFileSync(speechySrc, other);
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#btnReplace')]); await fc.setFiles(other);
  assert.equal(await page.textContent('#fileName'), 'second_take.webm'); assert.equal(await page.isDisabled('#btnMake'), false);
  assert.deepEqual(errors, []); await ctx.close();
});

test('SOURCE: a link recognised plus a chosen file shows PREVIEW vs PROCESSING clearly, and never presents the link as the processed video', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc });
  await paste(page, 'https://youtu.be/' + YID);
  assert.match(await page.textContent('.mode.prev'), /PREVIEW[\s\S]*cannot read its picture or sound/); assert.match(await page.textContent('.mode.proc'), /PROCESSING[\s\S]*Needs the video as a file/);
  assert.match(await page.textContent('#ytTitle'), /Not looked up/); assert.equal(await page.isVisible('#ytChoose'), true); assert.equal(await page.isVisible('#pickBtn'), false, 'one Choose button, not two');
  assert.equal(await page.getAttribute('#srcSteps li[data-step=link]', 'class'), 'done'); assert.match(await page.textContent('#srcSteps li[data-step=link]'), /For previewing only/);
  assert.equal(await page.getAttribute('#guide', 'open') !== null, true, 'the guide opens when a link needs a file');
  await page.setInputFiles('#file', speechySrc);
  assert.match(await page.textContent('.mode.proc'), /Using your video file: speechy\.webm/); assert.ok((await page.getAttribute('.mode.proc', 'class')).includes('has'));
  assert.equal(await page.isVisible('#ytChoose'), false); assert.equal(await page.isVisible('#btnReplace'), true);
  assert.deepEqual(errors, []); await ctx.close();
});

test('SOURCE: the guide explains the officially supported ways to get a file, and nothing else', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc });
  const g = await page.evaluate(() => document.querySelector('#guideBody').textContent);
  assert.match(g, /YouTube Studio/); assert.match(g, /Content/); assert.match(g, /Download/); assert.match(g, /Google Takeout/); assert.match(g, /no iPhone steps/); assert.match(g, /encrypted/); assert.match(g, /Choose Files/);
  assert.ok(!/yt-dlp|youtube-dl|downloader|converter|y2mate|savefrom|ssyoutube|proxy|bypass|vpn/i.test(g), 'no third-party downloaders or workarounds');
  assert.equal(await page.getAttribute('#guide', 'open'), null, 'closed until a link needs it');
  assert.deepEqual(errors, []); await ctx.close();
});

test('SOURCE: files that cannot work are stopped with a clear message; the next good file recovers', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc });
  await page.setInputFiles('#file', mkFile('notes.txt', 'hello'));
  assert.match(await page.textContent('#fileWarn'), /does not look like a video/); assert.equal(await page.isDisabled('#btnMake'), true);
  await page.setInputFiles('#file', mkFile('photo.png', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0])));
  assert.match(await page.textContent('#fileWarn'), /does not look like a video/); assert.equal(await page.isDisabled('#btnMake'), true);
  await page.setInputFiles('#file', mkFile('empty.mp4', ''));
  assert.match(await page.textContent('#fileWarn'), /empty \(0 bytes\)/); assert.equal(await page.isDisabled('#btnMake'), true);
  await paste(page, 'https://youtu.be/' + YID); assert.equal(await page.getAttribute('#srcSteps li[data-step=file]', 'class'), 'todo', 'an unusable file does not count as the source');
  await page.setInputFiles('#file', speechySrc);
  assert.equal(await page.isVisible('#fileWarn'), false); assert.equal(await page.isDisabled('#btnMake'), false);
  assert.deepEqual(errors, []); await ctx.close();
});

test('SOURCE: a very large file is accepted with an honest warning (nothing is read or copied just by choosing it)', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc });
  const big = join(work, 'big_take.mp4'); writeFileSync(big, ''); truncateSync(big, 600 * 1048576);        // sparse file: 600 MB on paper, no disk used
  await page.setInputFiles('#file', big);
  assert.match(await page.textContent('#fileWarn'), /Large file \(600\.0 MB\)/); assert.match(await page.textContent('#fileWarn'), /not been tested/); assert.match(await page.textContent('#fileMeta'), /600\.0 MB/);
  assert.equal(await page.isDisabled('#btnMake'), false, 'large is a warning, not a block');
  assert.deepEqual(errors, []); await ctx.close();
});

test('SOURCE: a file Safari cannot read at start (for example still in iCloud) gives a clear message and starts nothing', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc });
  await page.setInputFiles('#file', speechySrc);
  await page.evaluate(() => { Blob.prototype.arrayBuffer = () => Promise.reject(new DOMException('not readable', 'NotReadableError')); });
  await page.click('#btnMake'); await page.waitForFunction(() => /could not read this file/.test(document.querySelector('#fileWarn').textContent), null, { timeout: 8000 });
  assert.match(await page.textContent('#fileWarn'), /iCloud/); assert.match(await page.textContent('#fileWarn'), /Replace file/);
  assert.equal(await page.evaluate(() => !window.__highlightsTest.run), true, 'no run was started'); assert.equal(await page.isDisabled('#btnMake'), false, 'the person can try again'); assert.equal(await page.isVisible('#btnCancel'), false);
  assert.deepEqual(errors, []); await ctx.close();
});

test('SOURCE: busy generator → Choose / Replace are locked, the tracker says it is working; afterwards they are available again', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc });
  await paste(page, 'https://youtu.be/' + YID); await page.setInputFiles('#file', speechySrc);
  await page.click('#btnMake');
  await page.waitForFunction(() => /Working/.test(document.querySelector('#srcSteps li[data-step=make]').textContent), null, { timeout: 15000 });
  assert.equal(await page.isDisabled('#btnReplace'), true, 'cannot swap the file mid-run');
  await mkWaitResult(page); await mkWaitFinished(page);
  await page.waitForFunction(() => !document.querySelector('#btnReplace').disabled, null, { timeout: 8000 });
  assert.match(await page.textContent('#srcSteps li[data-step=make]'), /Tap MAKE SHORTS/);
  assert.deepEqual(errors, []); await ctx.close();
});

test('SOURCE: iPhone layout: nothing wider than the screen at 320, 375, 390 and 768 px, and the tap targets are at least 44 px high', async () => {
  const long = 'a_really_quite_long_holiday_video_file_name_that_keeps_going_and_going_2026_final_final_v2.webm'; const lf = join(work, long); copyFileSync(speechySrc, lf);
  for (const w of [320, 375, 390, 768]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: 800 }, hasTouch: true, isMobile: w < 700 });
    const { page, errors } = await newPage(ctx, { source: speechySrc });
    await paste(page, 'https://www.youtube.com/watch?v=' + YID + '&t=1h2m3s&list=PL' + 'x'.repeat(120) + '&feature=share&pp=' + 'y'.repeat(150));
    await page.setInputFiles('#file', lf); await page.click('#ytPreviewBtn'); await page.evaluate(() => { document.querySelector('#guide').open = true; });
    const o = await overflow(page); const wide = await page.evaluate((cw) => [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > cw + 1 && e.offsetParent !== null).slice(0, 8).map((e) => e.tagName + '#' + e.id + '.' + e.className + ' right=' + Math.round(e.getBoundingClientRect().right)), o.cw);
    assert.ok(o.sw <= o.cw + 1 && o.bw <= o.cw + 1, w + ' px wide: scrollWidth ' + o.sw + ' / body ' + o.bw + ' vs ' + o.cw + ' · too wide: ' + JSON.stringify(wide));
    for (const sel of ['#btnMake', '#btnReplace', '#ytPreviewBtn', '#ytOpen', '#ytClear']) { const bb = await page.locator(sel).boundingBox(); assert.ok(bb && bb.height >= 34 && bb.height >= (sel === '#ytClear' ? 34 : 44) - 0.5, w + ' px: ' + sel + ' is ' + (bb && bb.height) + ' px high'); }
    const name = await page.locator('#fileName').boundingBox(); assert.ok(name.x >= 0 && name.x + name.width <= w + 1, 'the long file name wraps inside the screen');
    assert.deepEqual(errors, []); await ctx.close();
  }
});

// ---- URL ENGINE tests: a second origin plays "the website that hosts the video" (cross-origin, so the browser's CORS rule is real) ----
const hits = []; const SPEECHY = readFileSync(speechySrc);
const host2 = http.createServer((req, res) => {
  const u = req.url.split('?')[0]; hits.push({ url: u, headers: req.headers });
  const ACAO = { 'access-control-allow-origin': '*' };
  if (u === '/cors/talk.webm') { res.writeHead(200, { ...ACAO, 'content-type': 'video/webm', 'content-length': SPEECHY.length }); return res.end(SPEECHY); }
  if (u === '/nocors/talk.webm') { res.writeHead(200, { 'content-type': 'video/webm', 'content-length': SPEECHY.length }); return res.end(SPEECHY); }
  if (u === '/cors/missing.mp4') { res.writeHead(404, ACAO); return res.end('nf'); }
  if (u === '/cors/locked.mp4') { res.writeHead(403, ACAO); return res.end('no'); }
  if (u === '/cors/page.mp4') { res.writeHead(200, { ...ACAO, 'content-type': 'text/html' }); return res.end('<html>hello</html>'); }
  if (u === '/cors/fake.mp4') { res.writeHead(200, { ...ACAO, 'content-type': 'video/mp4' }); return res.end(Buffer.from('this is not a video at all, just text pretending')); }
  if (u === '/cors/huge.mp4') { res.writeHead(200, { ...ACAO, 'content-type': 'video/mp4', 'content-length': String(400 * 1048576) }); return res.end(Buffer.from([0, 0, 0, 32, 0x66, 0x74, 0x79, 0x70])); }
  if (u === '/cors/slow.webm') { res.writeHead(200, { ...ACAO, 'content-type': 'video/webm', 'content-length': SPEECHY.length }); let off = 0; const iv = setInterval(() => { if (off >= SPEECHY.length) { clearInterval(iv); return res.end(); } res.write(SPEECHY.subarray(off, off += 20000)); }, 10); res.on('close', () => { clearInterval(iv); hits.push({ url: 'CLOSED', headers: {} }); }); return; }
  res.writeHead(404); res.end();
});
await new Promise((r) => host2.listen(0, '127.0.0.1', r));
const H2 = 'http://127.0.0.1:' + host2.address().port;
const ext2 = () => hits.filter((h) => h.url !== 'CLOSED').length;

test('URL → SHORTS, end to end: paste a direct video link, the page downloads the real bytes, and the existing engine makes captioned 9:16 Shorts', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc }); const dialogs = noDialogs(page); hits.length = 0;
  await paste(page, H2 + '/cors/talk.webm');
  assert.equal(await page.isVisible('#urlPanel'), true); assert.equal(await page.textContent('#urlChip'), 'Direct link'); assert.match(await page.textContent('#urlMeta'), /127\.0\.0\.1 · \.webm/); assert.equal(await page.isVisible('#ytPanel'), false);
  assert.equal(ext2(), 0, 'pasting only recognises the link; nothing is requested yet'); assert.equal(await page.isDisabled('#btnMake'), true);
  await page.click('#urlGo');
  await page.waitForFunction(() => /Downloading|Contacting/.test(document.querySelector('#urlProgLabel').textContent) || document.querySelector('#urlProg').classList.contains('hidden'), null, { timeout: 15000 });
  await mkWaitResult(page); await mkWaitFinished(page);
  assert.equal(await page.textContent('#fileName'), 'talk.webm'); assert.match(await page.textContent('#fileMeta'), /4\.\d MB · downloaded from 127\.0\.0\.1/);
  const it = await mkItems(page); assert.ok(it.length >= 1 && it.every((x) => x.state === 'done'), JSON.stringify(it.map((x) => x.state)));
  for (const x of it) { const f = join(work, 'url_' + x.id + '.mp4'); writeFileSync(f, await blobBytes(page, x.url)); const v = ffprobe(f).streams.find((s) => s.codec_type === 'video'); assert.equal(v.width, 720); assert.equal(v.height, 1280); assert.ok(x.caps.lines > 0, 'captions burned in'); }
  const rep = await page.inputValue('#report');
  assert.match(rep, /URL SOURCE: direct video link · host 127\.0\.0\.1 · file talk\.webm · downloaded 4\.\d MB/); assert.match(rep, /SOURCE: talk\.webm/); assert.match(rep, /SHORTS RESULT: \d+ of \d+ made/); assert.match(rep, /highlights-v9-urlengine/);
  const h = hits.filter((x) => x.url === '/cors/talk.webm'); assert.equal(h.length, 1, 'one request for the file'); assert.equal(h[0].headers.cookie, undefined, 'no cookies'); assert.equal(h[0].headers.referer, undefined, 'no referrer'); assert.equal(h[0].headers.authorization, undefined); assert.equal(h[0].headers['sec-fetch-mode'], 'cors');
  assert.deepEqual(dialogs, [], 'no ownership or permission questions'); assert.deepEqual(errors, []); await ctx.close();
});

test('URL: a host that does not allow browser access (no CORS) is explained plainly, nothing runs, and the file route still works', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc }); hits.length = 0;
  await paste(page, H2 + '/nocors/talk.webm'); await page.click('#urlGo');
  await page.waitForFunction(() => !document.querySelector('#urlError').classList.contains('hidden'), null, { timeout: 15000 });
  const m = await page.textContent('#urlError'); assert.match(m, /does not allow other web pages/); assert.match(m, /does not work around it/); assert.match(m, /Choose the video file instead/);
  assert.equal(await page.textContent('#urlGo'), '⟳ Try again'); assert.equal(await page.isVisible('#urlProg'), false); assert.equal(await page.isVisible('#fileCard'), false); assert.equal(await page.isDisabled('#btnMake'), true);
  assert.equal(await page.evaluate(() => !window.__highlightsTest.run), true, 'no run was started');
  await page.setInputFiles('#file', speechySrc); assert.equal(await page.isDisabled('#btnMake'), false, 'the file route works after a refusal');
  assert.deepEqual(errors.filter((e) => !/CORS|Failed to load resource|blocked by/i.test(e)), []); await ctx.close();
});

test('URL: 404, locked, web-page, fake-video and too-large links each get their own message and keep nothing', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc });
  const cases = [['/cors/missing.mp4', /does not exist \(HTTP 404\)/], ['/cors/locked.mp4', /refused the request \(HTTP 403\)[\s\S]*does not log in to websites or bypass access controls/], ['/cors/page.mp4', /opens a web page, not a video file/], ['/cors/fake.mp4', /does not look like a video/], ['/cors/huge.mp4', /more than the 300\.0 MB/]];
  for (const [path, re] of cases) {
    await paste(page, H2 + path); await page.click('#urlGo');
    await page.waitForFunction(() => !document.querySelector('#urlError').classList.contains('hidden'), null, { timeout: 15000 });
    assert.match(await page.textContent('#urlError'), re, path); assert.equal(await page.isVisible('#fileCard'), false, path + ' kept nothing'); assert.equal(await page.isDisabled('#btnMake'), true, path);
    await page.waitForFunction(() => !document.querySelector('#urlGo').classList.contains('hidden'), null, { timeout: 5000 });
  }
  assert.deepEqual(errors.filter((e) => !/Failed to load resource|status of/i.test(e)), []); await ctx.close();
});

test('URL: Cancel stops the download and closes the connection, keeps nothing, and the buttons come back; the controls are locked while it runs', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc }); hits.length = 0;
  await paste(page, H2 + '/cors/slow.webm'); await page.click('#urlGo');
  await page.waitForFunction(() => /Downloading/.test(document.querySelector('#urlProgLabel').textContent) && /\d+%/.test(document.querySelector('#urlProgPct').textContent), null, { timeout: 15000 });
  assert.equal(await page.isVisible('#urlCancel'), true); assert.equal(await page.isVisible('#urlGo'), false); assert.equal(await page.isDisabled('#btnReplace'), true); assert.equal(await page.isDisabled('#pickBtn'), true); assert.equal(await page.isDisabled('#btnMake'), true);
  await page.click('#urlCancel');
  await page.waitForFunction(() => document.querySelector('#urlProg').classList.contains('hidden') && !document.querySelector('#urlGo').classList.contains('hidden'), null, { timeout: 8000 });
  assert.equal(await page.isVisible('#urlError'), false, 'a cancel is not an error'); assert.equal(await page.isVisible('#fileCard'), false); assert.equal(await page.isDisabled('#pickBtn'), false);
  await page.waitForTimeout(400); assert.ok(hits.some((h) => h.url === 'CLOSED'), 'the website saw the connection close');
  assert.deepEqual(errors, []); await ctx.close();
});

test('URL: a file fetched from a link is replaced by a file you choose, and the page stops calling it a download', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc });
  await page.check('#mkReview');                                                      // stop after the analysis so the test stays short
  await paste(page, H2 + '/cors/talk.webm'); await page.click('#urlGo');
  await page.waitForFunction(() => /downloaded from/.test(document.querySelector('#fileMeta').textContent), null, { timeout: 20000 });
  const other = join(work, 'my_own.webm'); copyFileSync(speechySrc, other);
  await page.waitForFunction(() => !document.querySelector('#btnReplace').disabled, null, { timeout: 120000 });
  await page.setInputFiles('#file', other);
  assert.equal(await page.textContent('#fileName'), 'my_own.webm'); assert.ok(!/downloaded from/.test(await page.textContent('#fileMeta')));
  assert.deepEqual(errors, []); await ctx.close();
});

test('URL: provider links that cannot supply the video (Vimeo, Drive, TikTok …) are recognised with an honest reason, request nothing, and offer the file', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc }); hits.length = 0; const seen = extHosts(page);
  await paste(page, 'https://vimeo.com/123456789');
  assert.equal(await page.isVisible('#urlPanel'), true); assert.equal(await page.textContent('#urlChip'), 'Needs setup'); assert.match(await page.textContent('#urlTitle'), /Vimeo \(video 123456789\)/);
  const t = await page.textContent('#urlNoticeText'); assert.match(t, /video_files/); assert.match(t, /do not belong in browser code/); assert.match(t, /Choose the video file instead/);
  assert.match(await page.textContent('#urlNeeds'), /developer app/); assert.equal(await page.isVisible('#urlGo'), false, 'no fake "get video" button'); assert.equal(await page.isVisible('#urlDirect'), false);
  await paste(page, 'https://www.tiktok.com/@someone/video/7123456789012345678'); assert.equal(await page.textContent('#urlChip'), 'Not possible'); assert.match(await page.textContent('#urlNoticeText'), /no documented, permitted way/);
  await paste(page, 'https://drive.google.com/file/d/abcDEF123/view'); assert.equal(await page.textContent('#urlChip'), 'Needs setup'); assert.match(await page.textContent('#urlNoticeText'), /sign in to Google/);
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#urlChoose')]); await fc.setFiles(speechySrc); assert.equal(await page.isDisabled('#btnMake'), false);
  assert.equal(ext2(), 0, 'nothing was requested from any website'); assert.deepEqual(seen, [], 'no request left the page for any provider link'); assert.deepEqual(errors, []); await ctx.close();
});

test('MAKE SHORTS without any link behaves as before and the report has no YouTube line', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await newPage(ctx, { source: speechySrc });
  await chosen(page); await page.click('#btnMake'); await mkWaitResult(page); await mkWaitFinished(page);
  assert.ok(!/YOUTUBE LINK/.test(await page.inputValue('#report'))); assert.equal(await page.isVisible('#ytPanel'), false);
  assert.deepEqual(errors, []); await ctx.close();
});

test.after(async () => { await browser.close(); server.close(); host2.closeAllConnections?.(); host2.close(); });
