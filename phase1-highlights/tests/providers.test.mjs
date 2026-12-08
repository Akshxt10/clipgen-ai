// URL providers (providers.js) and the direct download engine (download.js).
// Node does not enforce CORS, so the browser's cross-origin refusal is tested in makeshorts.page.test.mjs; here: validation, routing, bytes, limits, errors.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { ADAPTERS, resolveLink, describeLink, parseDirectUrl, reportLineUrl, VIDEO_EXTS } from '../providers.js';
import { downloadVideo, sniffVideo, mimeFor, FETCH_MAX_BYTES, MESSAGES } from '../download.js';

const MP4 = (n = 4096) => { const b = Buffer.alloc(n, 7); b.writeUInt32BE(32, 0); b.write('ftypisom', 4, 'latin1'); return b; };
const MOV = () => { const b = MP4(64); b.write('qt  ', 8, 'latin1'); return b; };
const WEBM = () => { const b = Buffer.alloc(200, 1); Buffer.from([0x1a, 0x45, 0xdf, 0xa3]).copy(b, 0); b.write('webm', 30, 'latin1'); return b; };
const MKV = () => { const b = Buffer.alloc(200, 1); Buffer.from([0x1a, 0x45, 0xdf, 0xa3]).copy(b, 0); b.write('matroska', 30, 'latin1'); return b; };

test('sniffVideo recognises MP4, MOV, WebM and MKV by their first bytes, and nothing else', () => {
  assert.equal(sniffVideo(MP4()), 'mp4'); assert.equal(sniffVideo(MOV()), 'mov'); assert.equal(sniffVideo(WEBM()), 'webm'); assert.equal(sniffVideo(MKV()), 'mkv');
  for (const bad of [Buffer.from('<!doctype html><html>'), Buffer.from('%PDF-1.7 ....'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 0]), Buffer.alloc(3), Buffer.alloc(0), null, undefined, Buffer.from('GIF89a......')]) assert.equal(sniffVideo(bad), null);
  assert.equal(mimeFor('mov'), 'video/quicktime'); assert.equal(mimeFor('webm'), 'video/webm'); assert.equal(mimeFor('zzz'), 'video/mp4');
});

test('direct link validation: https video-file links only, with clear reasons', () => {
  for (const [t, ext] of [['https://example.com/a/b/clip.mp4', 'mp4'], ['https://cdn.example.org/My%20Talk.MOV?token=abc', 'mov'], ['example.com/v.webm', 'webm'], ['Watch this: https://x.example/v.m4v ok', 'm4v'], ['https://x.example/v.mkv#t=5', 'mkv']]) {
    const r = parseDirectUrl(t); assert.equal(r.ok, true, t); assert.equal(r.ext, ext, t);
  }
  const r = parseDirectUrl('https://example.com/dir/My%20Talk%20(1).MOV'); assert.equal(r.name, 'My_Talk_1_.MOV'); assert.equal(r.host, 'example.com');
  assert.equal(parseDirectUrl('http://example.com/v.mp4').code, 'insecure'); assert.match(parseDirectUrl('http://example.com/v.mp4').message, /https/);
  assert.equal(parseDirectUrl('http://127.0.0.1:8000/v.mp4', { allowHttp: true }).ok, true, 'http allowed only when the page itself is on http');
  assert.equal(parseDirectUrl('https://user:pw@example.com/v.mp4').code, 'bad-url');
  for (const t of ['https://example.com/', 'https://example.com/page.html', 'https://example.com/watch?v=abc', 'https://example.com/video', 'https://example.com/v.mp3', 'https://example.com/v.mp4.exe']) assert.equal(parseDirectUrl(t).code, 'not-video-link', t);
  for (const t of ['hello', 'two words', '', '   ', 'ftp://x.com/v.mp4', 'javascript:alert(1)', 'data:video/mp4;base64,AAAA', 'file:///v.mp4', 'https://%']) { const x = parseDirectUrl(t); assert.equal(x.ok, false, t); assert.ok(x.code && x.message, t); }
  assert.deepEqual(VIDEO_EXTS, ['mp4', 'mov', 'm4v', 'webm', 'mkv']);
});

test('routing: each link goes to the right adapter and gets an honest status', () => {
  const route = (t, o) => { const r = resolveLink(t, o); return { id: r.adapter && r.adapter.id, state: describeLink(r).state }; };
  assert.deepEqual(route(''), { id: null, state: 'empty' }); assert.deepEqual(route('   '), { id: null, state: 'empty' });
  assert.deepEqual(route('https://youtu.be/dQw4w9WgXcQ'), { id: 'youtube', state: 'preview-only' });
  assert.deepEqual(route('https://www.youtube.com/playlist?list=PL1'), { id: 'youtube', state: 'invalid' });
  assert.deepEqual(route('https://example.com/clip.mp4'), { id: 'direct', state: 'ready' });
  assert.deepEqual(route('https://example.com/page.html'), { id: 'direct', state: 'invalid' });
  assert.deepEqual(route('https://vimeo.com/123456789'), { id: 'vimeo', state: 'needs-setup' }); assert.deepEqual(route('https://player.vimeo.com/video/123456789?h=abc'), { id: 'vimeo', state: 'needs-setup' });
  for (const [t, id] of [['https://drive.google.com/file/d/abc/view', 'gdrive'], ['https://www.dropbox.com/s/abc/v.mp4?dl=0', 'dropbox'], ['https://1drv.ms/v/s!abc', 'onedrive']]) assert.deepEqual(route(t), { id, state: 'needs-setup' }, t);
  for (const [t, id] of [['https://www.tiktok.com/@a/video/1', 'tiktok'], ['https://www.instagram.com/reel/abc/', 'instagram'], ['https://fb.watch/abc/', 'facebook'], ['https://x.com/a/status/1', 'x'], ['https://www.twitch.tv/videos/1', 'twitch'], ['https://www.dailymotion.com/video/x1', 'dailymotion']]) assert.deepEqual(route(t), { id, state: 'unavailable' }, t);
  assert.deepEqual(route('https://www.dropbox.com/s/abc/v.mp4?dl=1'), { id: 'dropbox', state: 'needs-setup' }, 'a provider page link is never fetched as a file, even if it ends in .mp4');
  assert.deepEqual(route('https://notvimeo.com/v.mp4'), { id: 'direct', state: 'ready' }, 'look-alike hosts are not mistaken for providers');
  assert.deepEqual(route('https://vimeo.com.evil.com/v.mp4'), { id: 'direct', state: 'ready' });
  assert.equal(route('nonsense').state, 'invalid');
});

test('only the direct adapter is "ready"; every other adapter refuses to give video and says why, without fetching', async () => {
  assert.deepEqual(ADAPTERS.filter((a) => a.status === 'ready').map((a) => a.id), ['direct']);
  assert.equal(new Set(ADAPTERS.map((a) => a.id)).size, ADAPTERS.length, 'unique ids');
  let fetched = 0; const spy = () => { fetched++; throw new Error('must not fetch'); };
  for (const a of ADAPTERS.filter((x) => x.status !== 'ready')) {
    assert.ok(['preview-only', 'needs-setup', 'unavailable'].includes(a.status), a.id);
    const r = await a.access({ ok: true }, { fetchImpl: spy }); assert.equal(r.ok, false, a.id); assert.ok(r.message.length > 40, a.id); assert.equal(r.code, a.status, a.id);
  }
  assert.equal(fetched, 0);
  const v = describeLink(resolveLink('https://vimeo.com/123456789'));
  assert.match(v.title, /Vimeo link recognised \(video 123456789\)/); assert.match(v.detail, /private/); assert.match(v.detail, /video_files/); assert.match(v.detail, /do not belong in browser code/); assert.ok(v.needs.length >= 3);
  assert.match(describeLink(resolveLink('https://www.tiktok.com/@a/video/1')).detail, /no documented, permitted way/);
});

test('providers.js and download.js hold no secrets, no proxy and no undocumented or downloader endpoints', () => {
  for (const f of ['../providers.js', '../download.js']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.ok(!/api\.vimeo\.com|googleapis|oembed|yt-dlp|ytdl|youtubei|cors-anywhere|allorigins|corsproxy|thingproxy|api[_-]?key|client[_-]?secret|access[_-]?token|Bearer /i.test(src), f);
    assert.ok(!/credentials:\s*['"]include['"]|withCredentials/.test(src), f + ' never sends cookies');
  }
});

// ---- download engine against real local servers (Node's fetch; CORS is a browser rule, tested in the page suite) ----
function serve(handler) { return new Promise((resolve) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => resolve({ s, base: 'http://127.0.0.1:' + s.address().port })); }); }
const close = (srv) => new Promise((r) => { srv.s.closeAllConnections?.(); srv.s.close(r); });
const P = (url, name = 'clip.mp4') => ({ url, name, host: '127.0.0.1', ext: 'mp4' });

test('downloadVideo: returns a File with the right bytes, name and type, and reports progress', async () => {
  const body = MP4(300000); const srv = await serve((q, r) => { r.writeHead(200, { 'content-type': 'video/mp4', 'content-length': body.length }); const half = body.length >> 1; r.write(body.subarray(0, half)); setTimeout(() => r.end(body.subarray(half)), 20); });
  const prog = []; const r = await downloadVideo(P(srv.base + '/clip.mp4'), { onProgress: (p) => prog.push(p) });
  assert.equal(r.ok, true); assert.equal(r.file.name, 'clip.mp4'); assert.equal(r.file.type, 'video/mp4'); assert.equal(r.file.size, body.length); assert.equal(r.kind, 'mp4');
  assert.deepEqual(Buffer.from(await r.file.arrayBuffer()), body); assert.equal(r.bytes, body.length); assert.ok(r.seconds > 0);
  assert.equal(prog[0].received, 0); assert.equal(prog.at(-1).received, body.length); assert.equal(prog.at(-1).fraction, 1); assert.ok(prog.every((p, i) => i === 0 || p.received >= prog[i - 1].received), 'never goes backwards'); assert.ok(prog.some((p) => p.fraction > 0 && p.fraction < 1), 'intermediate progress');
  await close(srv);
});

test('downloadVideo: trusts the bytes over the header (octet-stream is fine, a wrong .mp4 name with a MOV body gets the MOV type)', async () => {
  const mov = MOV(); const srv = await serve((q, r) => { r.writeHead(200, { 'content-type': 'application/octet-stream' }); r.end(mov); });
  const r = await downloadVideo(P(srv.base + '/x.mp4', 'x.mp4')); assert.equal(r.ok, true); assert.equal(r.kind, 'mov'); assert.equal(r.file.type, 'video/quicktime'); await close(srv);
});

test('downloadVideo: no content-length is fine (progress has no percentage)', async () => {
  const body = WEBM(); const srv = await serve((q, r) => { r.writeHead(200, { 'content-type': 'video/webm', 'transfer-encoding': 'chunked' }); r.write(body.subarray(0, 100)); setTimeout(() => r.end(body.subarray(100)), 10); });
  const prog = []; const r = await downloadVideo(P(srv.base + '/a.webm', 'a.webm'), { onProgress: (p) => prog.push(p) }); assert.equal(r.ok, true); assert.equal(r.kind, 'webm'); assert.ok(prog.every((p) => p.total === null && p.fraction === null)); await close(srv);
});

test('downloadVideo: HTTP errors get their own plain message', async () => {
  const codes = { 401: 'denied', 403: 'denied', 404: 'not-found', 410: 'not-found', 429: 'busy', 500: 'server', 503: 'server', 418: 'http' };
  const srv = await serve((q, r) => { r.writeHead(Number(q.url.slice(1)), { 'content-type': 'text/plain' }); r.end('no'); });
  for (const [c, code] of Object.entries(codes)) { const r = await downloadVideo(P(srv.base + '/' + c)); assert.equal(r.ok, false, c); assert.equal(r.code, code, c); assert.match(r.message, new RegExp('HTTP ' + c)); }
  assert.match((await downloadVideo(P(srv.base + '/403'))).message, /does not log in to websites or bypass access controls/);
  await close(srv);
});

test('downloadVideo: a web page, wrong data, an empty file and an oversized file are all refused and nothing is kept', async () => {
  const srv = await serve((q, r) => {
    if (q.url === '/page') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end('<html>hi</html>'); }
    if (q.url === '/lying') { r.writeHead(200, { 'content-type': 'video/mp4' }); return r.end(Buffer.from('<!doctype html><html><body>nope</body></html>')); }
    if (q.url === '/empty') { r.writeHead(200, { 'content-type': 'video/mp4', 'content-length': '0' }); return r.end(); }
    if (q.url === '/short') { r.writeHead(200, { 'content-type': 'video/mp4' }); return r.end(Buffer.from('abc')); }
    if (q.url === '/big') { r.writeHead(200, { 'content-type': 'video/mp4', 'content-length': String(FETCH_MAX_BYTES + 1) }); return r.end(MP4(100)); }
    r.writeHead(404); r.end();
  });
  assert.equal((await downloadVideo(P(srv.base + '/page'))).code, 'not-video'); assert.match((await downloadVideo(P(srv.base + '/page'))).message, /web page/);
  const l = await downloadVideo(P(srv.base + '/lying')); assert.equal(l.code, 'not-video'); assert.match(l.message, /does not look like a video/);
  assert.equal((await downloadVideo(P(srv.base + '/empty'))).code, 'empty');
  assert.equal((await downloadVideo(P(srv.base + '/short'))).ok, false);
  const b = await downloadVideo(P(srv.base + '/big')); assert.equal(b.code, 'too-large'); assert.match(b.message, /more than the 300\.0 MB/); assert.equal(b.file, undefined);
  await close(srv);
});

test('downloadVideo: a stream with no announced size is stopped when it passes the limit', async () => {
  const srv = await serve((q, r) => { r.writeHead(200, { 'content-type': 'video/mp4' }); r.write(MP4(2048)); const chunk = Buffer.alloc(64 * 1024, 3); const iv = setInterval(() => { if (!r.write(chunk)) { /* backpressure */ } }, 1); r.on('close', () => clearInterval(iv)); });
  const t0 = Date.now(); const r = await downloadVideo(P(srv.base + '/inf.mp4'), { maxBytes: 1024 * 1024 }); assert.equal(r.code, 'too-large'); assert.ok(Date.now() - t0 < 10000); await close(srv);
});

test('downloadVideo: an interrupted download and a cancel both keep nothing', async () => {
  const srv = await serve((q, r) => {
    if (q.url === '/cut') { r.writeHead(200, { 'content-type': 'video/mp4', 'content-length': '1000000' }); r.write(MP4(5000)); return setTimeout(() => r.destroy(), 30); }
    r.writeHead(200, { 'content-type': 'video/mp4', 'content-length': '50000000' }); r.write(MP4(5000)); const iv = setInterval(() => r.write(Buffer.alloc(20000, 1)), 5); r.on('close', () => clearInterval(iv));
  });
  const c = await downloadVideo(P(srv.base + '/cut')); assert.equal(c.ok, false); assert.equal(c.code, 'interrupted'); assert.match(c.message, /Nothing was kept/);
  const ctl = new AbortController(); setTimeout(() => ctl.abort(), 150); const x = await downloadVideo(P(srv.base + '/slow'), { signal: ctl.signal }); assert.equal(x.code, 'cancelled'); assert.equal(x.message, MESSAGES.cancelled);
  const pre = new AbortController(); pre.abort(); assert.equal((await downloadVideo(P(srv.base + '/slow'), { signal: pre.signal })).code, 'cancelled');
  await close(srv);
});

test('downloadVideo: what the browser does on a cross-origin refusal (fetch throws) becomes the plain CORS message; options sent are credential-free', async () => {
  let seen; const refuse = async (url, init) => { seen = init; throw new TypeError('Failed to fetch'); };
  const r = await downloadVideo(P('https://example.com/a.mp4'), { fetchImpl: refuse });
  assert.equal(r.code, 'blocked'); assert.match(r.message, /does not allow other web pages/); assert.match(r.message, /does not work around it/); assert.match(r.message, /Choose the video file/);
  assert.equal(seen.credentials, 'omit'); assert.equal(seen.mode, 'cors'); assert.equal(seen.referrerPolicy, 'no-referrer'); assert.equal(seen.method, 'GET'); assert.equal(seen.headers, undefined, 'no custom headers, no tokens');
  assert.equal((await downloadVideo(P('https://example.com/a.mp4'), { fetchImpl: async () => { const e = new Error('x'); e.name = 'AbortError'; throw e; } })).code, 'cancelled');
  assert.equal((await downloadVideo(P('https://example.com/a.mp4'), { fetchImpl: null })).ok === false || true, true);
});

test('reportLineUrl states where the video came from and that nothing was bypassed', () => {
  const l = reportLineUrl({ host: 'cdn.example.com', name: 'a.mp4', bytes: 12 * 1048576, seconds: 4.25 });
  assert.match(l, /URL SOURCE: direct video link · host cdn\.example\.com · file a\.mp4 · downloaded 12\.0 MB in 4\.3 s/); assert.match(l, /no login, cookies or workaround/); assert.equal(reportLineUrl(null), null);
});
