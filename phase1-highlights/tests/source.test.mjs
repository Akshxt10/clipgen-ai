// Source handoff logic (source.js + the title entry in youtube.js): file checks, size text, step tracker, guide content.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fmtSize, classifyFile, sourceSteps, GUIDE, guideText, LARGE_BYTES, HUGE_BYTES, UNREADABLE } from '../source.js';
import { ACCESS_METHODS, TITLE_TEXT, parseYouTubeUrl } from '../youtube.js';

test('fmtSize: KB, MB, GB and bad input', () => {
  assert.equal(fmtSize(0), '1 KB'); assert.equal(fmtSize(1500), '1 KB'); assert.equal(fmtSize(250 * 1024), '250 KB'); assert.equal(fmtSize(1048576), '1.0 MB'); assert.equal(fmtSize(12.34 * 1048576), '12.3 MB');
  assert.equal(fmtSize(600 * 1048576), '600.0 MB'); assert.equal(fmtSize(1073741824), '1.00 GB'); assert.equal(fmtSize(1.84 * 1073741824), '1.84 GB');
  for (const bad of [NaN, -1, undefined, null, 'abc', Infinity]) assert.equal(fmtSize(bad), 'unknown size', String(bad));
});

test('classifyFile: ok for ordinary videos by type or by ending', () => {
  for (const f of [{ name: 'a.mp4', type: 'video/mp4', size: 5e6 }, { name: 'IMG_1.MOV', type: 'video/quicktime', size: 5e6 }, { name: 'x.mkv', type: '', size: 5e6 }, { name: 'x.webm', type: 'application/octet-stream', size: 5e6 }, { name: 'noext', type: 'video/mp4', size: 5e6 }]) {
    const c = classifyFile(f); assert.equal(c.level, 'ok', f.name); assert.equal(c.text, '');
  }
  assert.equal(classifyFile(null), null); assert.equal(classifyFile(undefined), null);
});

test('classifyFile: empty and clearly-not-video files are blocked with a reason', () => {
  assert.equal(classifyFile({ name: 'a.mp4', type: 'video/mp4', size: 0 }).level, 'block'); assert.match(classifyFile({ name: 'a.mp4', type: 'video/mp4', size: 0 }).text, /empty/);
  for (const f of [{ name: 'n.txt', type: 'text/plain', size: 5 }, { name: 'p.png', type: 'image/png', size: 900 }, { name: 'a.mp3', type: 'audio/mpeg', size: 900 }, { name: 'd.pdf', type: 'application/pdf', size: 900 }]) {
    const c = classifyFile(f); assert.equal(c.level, 'block', f.name); assert.match(c.text, /does not look like a video/);
  }
  assert.equal(classifyFile({ name: 'weird.mp4', type: 'text/plain', size: 900 }).level, 'ok', 'a known video ending is trusted over an odd type');
});

test('classifyFile: unknown types warn but are allowed; large files warn with honest wording', () => {
  const u = classifyFile({ name: 'clip.xyz', type: '', size: 5e6 }); assert.equal(u.level, 'warn'); assert.match(u.text, /cannot tell whether this is a video/);
  const l = classifyFile({ name: 'a.mp4', type: 'video/mp4', size: LARGE_BYTES }); assert.equal(l.level, 'warn'); assert.match(l.text, /Large file \(500\.0 MB\)/); assert.match(l.text, /not been tested/);
  const h = classifyFile({ name: 'a.mp4', type: 'video/mp4', size: HUGE_BYTES + 1 }); assert.equal(h.level, 'warn'); assert.match(h.text, /Very large file/); assert.match(h.text, /First 1 minute/);
  assert.equal(classifyFile({ name: 'a.mp4', type: 'video/mp4', size: LARGE_BYTES - 1 }).level, 'ok');
  assert.ok(!/will (work|succeed)|guarantee|fast/i.test(l.text + h.text), 'no unmeasured promises');
});

test('classifyFile never throws on odd input', () => {
  for (const f of [{}, { name: 5 }, { size: 'x' }, { name: 'a.mp4', size: NaN }, { name: '.mp4', type: null }]) assert.doesNotThrow(() => classifyFile(f));
});

test('sourceSteps: link → file → MAKE SHORTS, and a link is never the source', () => {
  const link = parseYouTubeUrl('https://youtu.be/dQw4w9WgXcQ'), file = { name: 'talk.mp4', size: 12 * 1048576 };
  let s = sourceSteps({ link, file: null, fileLevel: null, busy: false });
  assert.deepEqual(s.map((x) => x.id), ['link', 'file', 'make']); assert.deepEqual(s.map((x) => x.state), ['done', 'active', 'wait']);
  assert.match(s[0].detail, /previewing only/); assert.match(s[1].detail, /Not chosen yet/); assert.match(s[2].detail, /Waiting for the video file/);
  s = sourceSteps({ link, file, fileLevel: 'ok', busy: false }); assert.deepEqual(s.map((x) => x.state), ['done', 'done', 'active']); assert.match(s[1].detail, /talk\.mp4 · 12\.0 MB/); assert.match(s[2].detail, /Tap MAKE SHORTS/);
  s = sourceSteps({ link, file, fileLevel: 'warn', busy: false }); assert.equal(s[1].state, 'done', 'a warning still counts as usable');
  s = sourceSteps({ link, file, fileLevel: 'block', busy: false }); assert.deepEqual(s.map((x) => x.state), ['done', 'todo', 'wait']); assert.match(s[1].detail, /cannot be used/);
  s = sourceSteps({ link, file, fileLevel: 'ok', busy: true }); assert.match(s[2].detail, /Working/);
  s = sourceSteps({ link: null, file: null, busy: false }); assert.equal(s[0].state, 'todo');
  assert.doesNotThrow(() => sourceSteps(null)); assert.doesNotThrow(() => sourceSteps(undefined));
});

test('guide: only officially supported ways, with the limits YouTube states, and no workaround or downloader', () => {
  const t = guideText();
  assert.deepEqual(GUIDE.map((g) => g.id), ['own', 'phone', 'app']);
  assert.match(t, /YouTube Studio/); assert.match(t, /“Content”/); assert.match(t, /“Download”/); assert.match(t, /Google Takeout/);
  assert.match(t, /gives no iPhone steps/); assert.match(t, /720p or 360p/); assert.match(t, /five times per day/); assert.match(t, /only your own videos/);
  assert.match(t, /encrypted/); assert.match(t, /play only inside the YouTube app/); assert.match(t, /Photo Library/);
  assert.ok(!/yt-dlp|youtube-dl|downloader|converter|y2mate|savefrom|ssyoutube|proxy|bypass|vpn|screen record|rip\b/i.test(t), 'no third-party tools or workarounds');
  assert.ok(!/do you own|have permission|confirm that you|rights to/i.test(t), 'no ownership or permission questions');
  for (const g of GUIDE) assert.ok(g.steps.length >= 1 && g.title, g.id);
});

test('title: never looked up; the card says so and the explanation lists why; no title fetch exists in the code', () => {
  assert.match(TITLE_TEXT, /Not looked up/);
  const m = ACCESS_METHODS.find((x) => x.id === 'title'); assert.ok(m); assert.equal(m.readsMedia, false); assert.equal(m.use, 'none'); assert.match(m.why, /API key/); assert.match(m.why, /oEmbed/);
  for (const f of ['../youtube.js', '../source.js']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.ok(!/\bfetch\s*\(|XMLHttpRequest|sendBeacon|oembed\?|googleapis|ytimg|youtubei/i.test(src), f + ' makes no request');
  }
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  assert.ok(!/youtube\.com\/oembed|googleapis\.com\/youtube|img\.youtube\.com|i\.ytimg\.com|get_video_info|youtubei/i.test(app), 'app.js has no title/thumbnail/undocumented request');
});

test('unreadable-file message tells what to do', () => { assert.match(UNREADABLE, /iCloud/); assert.match(UNREADABLE, /Replace file/); });
