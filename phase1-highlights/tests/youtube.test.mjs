// YouTube link logic (youtube.js). Pure functions: URL validation, ID/time extraction, and the honest "a link is not a source" decision.
// The page flow (link box → file → MAKE SHORTS) is tested in makeshorts.page.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseYouTubeUrl, parseTimestamp, canonicalUrl, embedUrl, resolveSource, ACCESS_METHODS, clockText, reportLine, YT_HOSTS } from '../youtube.js';

const ID = 'dQw4w9WgXcQ';

test('every normal YouTube video link form gives the same ID', () => {
  const forms = [
    ['https://www.youtube.com/watch?v=' + ID, 'watch'], ['https://youtube.com/watch?v=' + ID, 'watch'], ['http://www.youtube.com/watch?v=' + ID, 'watch'],
    ['https://m.youtube.com/watch?v=' + ID, 'watch'], ['https://music.youtube.com/watch?v=' + ID, 'watch'], ['https://youtu.be/' + ID, 'short-link'],
    ['https://youtu.be/' + ID + '?si=AbCdEf', 'short-link'], ['https://www.youtube.com/shorts/' + ID, 'shorts'], ['https://youtube.com/shorts/' + ID + '?feature=share', 'shorts'],
    ['https://www.youtube.com/live/' + ID, 'live'], ['https://www.youtube.com/embed/' + ID, 'embed'], ['https://www.youtube-nocookie.com/embed/' + ID, 'embed'],
    ['https://www.youtube.com/v/' + ID, 'embed'], ['https://www.youtube.com/watch?feature=share&v=' + ID, 'watch'], ['https://www.youtube.com/watch?v=' + ID + '&list=PLabc&index=2', 'watch'],
    ['www.youtube.com/watch?v=' + ID, 'watch'], ['youtu.be/' + ID, 'short-link'], ['  https://youtu.be/' + ID + '  \n', 'short-link'], ['HTTPS://WWW.YOUTUBE.COM/watch?v=' + ID, 'watch']
  ];
  for (const [text, kind] of forms) { const r = parseYouTubeUrl(text); assert.equal(r.ok, true, text); assert.equal(r.id, ID, text); assert.equal(r.kind, kind, text); }
});

test('a pasted share text with a title and the link in it still works (the iPhone Share sheet does this)', () => {
  const r = parseYouTubeUrl('Watch this amazing video!\nhttps://youtu.be/' + ID + '?si=xyz');
  assert.equal(r.ok, true); assert.equal(r.id, ID);
  assert.equal(parseYouTubeUrl('my video youtu.be/' + ID).ok, true);
});

test('start times: t=, start=, #t=, h/m/s and m:s forms; bad times are ignored, never trusted', () => {
  assert.equal(parseYouTubeUrl('https://youtu.be/' + ID + '?t=95').startSec, 95);
  assert.equal(parseYouTubeUrl('https://www.youtube.com/watch?v=' + ID + '&t=1m30s').startSec, 90);
  assert.equal(parseYouTubeUrl('https://www.youtube.com/watch?v=' + ID + '&t=1h2m3s').startSec, 3723);
  assert.equal(parseYouTubeUrl('https://www.youtube.com/embed/' + ID + '?start=12').startSec, 12);
  assert.equal(parseYouTubeUrl('https://www.youtube.com/watch?v=' + ID + '#t=45').startSec, 45);
  assert.equal(parseYouTubeUrl('https://www.youtube.com/watch?v=' + ID).startSec, null);
  assert.equal(parseYouTubeUrl('https://www.youtube.com/watch?v=' + ID + '&t=abc').startSec, null);
  assert.equal(parseYouTubeUrl('https://www.youtube.com/watch?v=' + ID + '&t=-5').startSec, null);
  assert.equal(parseYouTubeUrl('https://www.youtube.com/watch?v=' + ID + '&t=999999999').startSec, null);
  for (const [v, want] of [['90', 90], ['90s', 90], ['2m', 120], ['1:30', 90], ['1:02:03', 3723], ['', null], ['m', null], ['1.5', null], [null, null], [undefined, null], ['1e3', null]]) assert.equal(parseTimestamp(v), want, String(v));
});

test('a playlist part of a video link is ignored and said so; a playlist-only link is refused', () => {
  const r = parseYouTubeUrl('https://www.youtube.com/watch?v=' + ID + '&list=PL123'); assert.equal(r.ok, true); assert.equal(r.listIgnored, true);
  assert.equal(parseYouTubeUrl('https://www.youtube.com/watch?v=' + ID).listIgnored, false);
  for (const t of ['https://www.youtube.com/playlist?list=PL123', 'https://www.youtube.com/watch?list=PL123', 'https://www.youtube.com/embed/videoseries?list=PL123']) { const f = parseYouTubeUrl(t); assert.equal(f.ok, false, t); assert.equal(f.code, 'playlist', t); }
});

test('unsupported YouTube pages get their own clear reason (channel, clip, no video)', () => {
  for (const t of ['https://www.youtube.com/@somechannel', 'https://www.youtube.com/channel/UC1234567890123456789012', 'https://www.youtube.com/c/Name', 'https://www.youtube.com/user/name']) assert.equal(parseYouTubeUrl(t).code, 'channel', t);
  assert.equal(parseYouTubeUrl('https://www.youtube.com/clip/UgkxABCDEFGHIJK').code, 'clip');
  for (const t of ['https://www.youtube.com/', 'https://www.youtube.com', 'https://www.youtube.com/results?search_query=cats', 'https://www.youtube.com/feed/subscriptions', 'https://www.youtube.com/watch', 'https://youtu.be/', 'https://www.youtube.com/shorts/', 'https://www.youtube.com/embed/']) { const f = parseYouTubeUrl(t); assert.equal(f.ok, false, t); assert.equal(f.code, 'no-video', t); }
});

test('malformed video IDs are refused, never put into a URL', () => {
  for (const id of ['short', 'waytoolongvideoid123', 'dQw4w9WgXc!', 'dQw4w9 WgXc', '<script>aa', 'dQw4w9WgXc%', '../../etc/p']) {
    const f = parseYouTubeUrl('https://www.youtube.com/watch?v=' + id); assert.equal(f.ok, false, id); assert.ok(['bad-id', 'not-a-link'].includes(f.code), id + ' → ' + f.code);
  }
  assert.equal(canonicalUrl('bad', 0), null); assert.equal(embedUrl('<img src=x>', 0), null); assert.equal(embedUrl('a"b' + 'c'.repeat(8), 0), null);
});

test('non-YouTube and look-alike addresses are refused (no host trickery)', () => {
  const bad = ['https://vimeo.com/123456789', 'https://example.com/watch?v=' + ID, 'https://youtube.com.evil.com/watch?v=' + ID, 'https://evilyoutube.com/watch?v=' + ID, 'https://notyoutu.be/' + ID,
    'https://youtube.com@evil.com/watch?v=' + ID, 'https://evil.com/?u=https://www.youtube.com/watch?v=' + ID, 'https://www.google.com/url?q=https://youtu.be/' + ID, 'https://youtube.co/watch?v=' + ID,
    'https://youtube.com:8443/watch?v=' + ID, 'https://user:pw@www.youtube.com/watch?v=' + ID, 'https://xn--youtube-3ya.com/watch?v=' + ID, 'https://video.example.org/clip.mp4', 'example.com/video.mp4'];
  for (const t of bad) { const f = parseYouTubeUrl(t); assert.equal(f.ok, false, t); assert.ok(['not-youtube', 'not-a-link'].includes(f.code), t + ' → ' + f.code); }
  assert.equal(parseYouTubeUrl('https://vimeo.com/123456789').code, 'not-youtube');
  assert.match(parseYouTubeUrl('https://vimeo.com/123456789').message, /choose the video file/i);
});

test('a direct media link is not treated as a media file either: it is just "not YouTube"', () => {
  const f = parseYouTubeUrl('https://cdn.example.com/video.mp4'); assert.equal(f.ok, false); assert.equal(f.code, 'not-youtube');
});

test('empty, junk and odd input never throws and always explains itself', () => {
  assert.equal(parseYouTubeUrl('').code, 'empty'); assert.equal(parseYouTubeUrl('   \n ').code, 'empty'); assert.equal(parseYouTubeUrl(null).code, 'empty'); assert.equal(parseYouTubeUrl(undefined).code, 'empty');
  assert.equal(parseYouTubeUrl('hello').code, 'not-a-link'); assert.equal(parseYouTubeUrl('just some words here').code, 'not-a-link');
  assert.equal(parseYouTubeUrl('javascript:alert(1)').code, 'unsupported-scheme'); assert.equal(parseYouTubeUrl('ftp://youtube.com/watch?v=' + ID).code, 'unsupported-scheme');
  assert.equal(parseYouTubeUrl('data:text/html,hi').code, 'unsupported-scheme'); assert.equal(parseYouTubeUrl('file:///etc/passwd').code, 'unsupported-scheme');
  for (const x of [123, {}, [], true, NaN, 'http://', 'https://%', 'http://[', '://', 'https:///watch?v=' + ID, '\u0000', 'a'.repeat(5000), 'https://www.youtube.com/watch?v=' + ID + '%']) { const r = parseYouTubeUrl(x); assert.equal(typeof r.ok, 'boolean'); if (!r.ok) assert.ok(r.code && r.message, String(x).slice(0, 30)); }
});

test('canonical and embed URLs are built only from a validated ID, only on YouTube hosts, with the start time', () => {
  const r = parseYouTubeUrl('https://youtu.be/' + ID + '?t=1m30s');
  assert.equal(r.canonicalUrl, 'https://www.youtube.com/watch?v=' + ID + '&t=90s');
  assert.equal(r.embedUrl, 'https://www.youtube-nocookie.com/embed/' + ID + '?playsinline=1&rel=0&start=90');
  const plain = parseYouTubeUrl('https://youtu.be/' + ID); assert.equal(plain.canonicalUrl, 'https://www.youtube.com/watch?v=' + ID); assert.ok(!/start=/.test(plain.embedUrl));
  for (const u of [r.canonicalUrl, r.embedUrl]) assert.ok(YT_HOSTS.has(new URL(u).hostname), u);
});

test('resolveSource: a recognised link is NEVER offered as a processable source; the video file is the route', () => {
  const res = resolveSource(parseYouTubeUrl('https://youtu.be/' + ID));
  assert.equal(res.canProcess, false); assert.equal(res.route, 'upload'); assert.equal(res.code, 'no-official-media-access'); assert.equal(res.canPreview, true);
  assert.match(res.detail, /cannot make Shorts straight from the link/); assert.match(res.detail, /Choose the video as a file/);
  assert.ok(!/\b(download(ed|ing)? complete|fetched|imported|ready to process|processing the link)\b/i.test(res.headline + ' ' + res.detail + ' ' + (res.tips || []).join(' ')), 'no wording that pretends the link was fetched');
});

test('resolveSource: an invalid link gives no route and no preview', () => {
  for (const bad of [parseYouTubeUrl('nope'), parseYouTubeUrl(''), parseYouTubeUrl('https://vimeo.com/1'), null, undefined]) { const res = resolveSource(bad); assert.equal(res.canProcess, false); assert.equal(res.route, 'none'); assert.equal(res.canPreview, false); }
});

test('the access-method table never marks metadata, an embed or captions as media, and never offers the prohibited download', () => {
  for (const m of ACCESS_METHODS) {
    if (m.id === 'download') { assert.equal(m.allowed, false); assert.equal(m.use, 'none'); } else assert.equal(m.readsMedia, false, m.id + ' does not hand the page the picture and sound');
    assert.ok(m.why.length > 20, m.id);
  }
  assert.equal(ACCESS_METHODS.filter((m) => m.readsMedia && m.allowed).length, 0, 'no permitted method gives the page the video');
  assert.equal(ACCESS_METHODS.find((m) => m.id === 'iframe-embed').use, 'preview');
});

test('youtube.js makes no network request and uses no browser or fetch API', () => {
  const src = readFileSync(new URL('../youtube.js', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|\bimport\s*\(|require\s*\(|document\.|window\./.test(src), 'pure logic only');
  assert.ok(!/googleapis\.com|youtubei|get_video_info|ytimg|yt-dlp|ytdl|innertube/i.test(src), 'no undocumented endpoints or downloader names');
});

test('clock text and the report line', () => {
  assert.equal(clockText(95), '1:35'); assert.equal(clockText(3723), '1:02:03'); assert.equal(clockText(-4), '0:00'); assert.equal(clockText('x'), '0:00');
  const l = reportLine(parseYouTubeUrl('https://youtu.be/' + ID + '?t=95'), 'talk.mp4');
  assert.match(l, /video ID dQw4w9WgXcQ/); assert.match(l, /link starts at 1:35/); assert.match(l, /nothing was fetched from YouTube/); assert.match(l, /local file talk\.mp4/);
  assert.equal(reportLine(null, 'x'), null); assert.equal(reportLine(parseYouTubeUrl('nope'), 'x'), null);
  assert.match(reportLine(parseYouTubeUrl('https://youtu.be/' + ID), undefined), /\(none chosen\)/);
});
