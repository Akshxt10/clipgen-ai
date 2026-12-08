/*
  ClipGen AI · Phase 1 · YOUTUBE LINK (pure logic, no browser APIs, no network).

  What this file does:   reads a pasted text, decides whether it is a YouTube video link, and extracts the video ID (and a start time, if the link has one).
  What this file never does:   fetch anything. It makes no request to YouTube, to any API, or to any other site.

  WHY A LINK CANNOT BE A SOURCE (checked against YouTube's own documentation, December 2026; see README "YouTube link"):
    • The IFrame Player embed only PLAYS a video inside YouTube's player. The page gets play / pause / time, never the picture or the sound.
    • The Data API (videos.list …) returns metadata only (title, length, thumbnails). It carries no media, and it needs an API key from a Google Cloud project.
    • captions.download needs OAuth permission to edit that video's captions, so it works for the video's owner only, and it is text, not video.
    • Downloading, caching or storing YouTube audio/video with any other technology, scraping, or undocumented endpoints are prohibited by the
      YouTube API Services Developer Policies (III.E.1, III.E.6, III.D.7, III.I.7, III.I.14). A server that fetches the video would be exactly that.
  So `resolveSource` answers, truthfully, "this link cannot be processed; use the video file". If YouTube ever offers a permitted way, this is the one
  place to change. Until then a link is only recognised, previewed (in YouTube's own player) and passed along as a reference in the report.
*/

const ID_RE = /^[A-Za-z0-9_-]{11}$/;
export const YT_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'www.youtu.be', 'youtube-nocookie.com', 'www.youtube-nocookie.com']);
const SHORT_HOSTS = new Set(['youtu.be', 'www.youtu.be']);
const ID_PATHS = new Set(['shorts', 'live', 'embed', 'v']);
const CHANNEL_PATHS = new Set(['channel', 'c', 'user']);

const fail = (code, message) => ({ ok: false, code, message });

/** "90", "90s", "1m30s", "1h2m3s", "1:30" → seconds; anything else → null. Capped at 24 h. */
export function parseTimestamp(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (!s) return null;
  let sec = null, m;
  if (/^\d+$/.test(s)) sec = Number(s);
  else if ((m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(s)) && (m[1] || m[2] || m[3])) sec = (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
  else if ((m = /^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/.exec(s))) sec = m[3] !== undefined ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : Number(m[1]) * 60 + Number(m[2]);
  return sec !== null && Number.isFinite(sec) && sec >= 0 && sec <= 86400 ? sec : null;
}

/** The part of a pasted text that is meant to be the link (iPhone "Share" often pastes a title and the link together). */
function candidate(text) {
  const t = String(text == null ? '' : text).trim();
  if (!t) return '';
  const tokens = t.split(/\s+/);
  const http = tokens.find((x) => /^https?:\/\//i.test(x));
  if (http) return http;
  const bare = tokens.find((x) => /^(?:(?:www|m|music)\.)?(?:youtube|youtu|youtube-nocookie)\.[a-z]/i.test(x));
  if (bare) return bare;
  return tokens.length === 1 ? tokens[0] : '';
}

/**
 * Pasted text → { ok:true, id, kind, startSec, listIgnored, canonicalUrl, embedUrl } or { ok:false, code, message }.
 * kind: 'watch' | 'short-link' | 'shorts' | 'live' | 'embed'.
 * Failure codes: empty · not-a-link · unsupported-scheme · not-youtube · playlist · channel · clip · no-video · bad-id.
 */
export function parseYouTubeUrl(input) {
  const raw = String(input == null ? '' : input).trim();
  if (!raw) return fail('empty', 'Paste a YouTube link, or choose a video file below.');
  const c = candidate(raw);
  if (!c) return fail('not-a-link', 'That does not look like a link. Paste the full YouTube address (it starts with https://).');
  if (/^[a-z][a-z0-9+.-]*:/i.test(c) && !/^https?:\/\//i.test(c)) return fail('unsupported-scheme', 'Only web links (https://) can be recognised here.');
  if (!/[./]/.test(c)) return fail('not-a-link', 'That does not look like a link. Paste the full YouTube address (it starts with https://).');
  let u;
  try { u = new URL(/^https?:\/\//i.test(c) ? c : 'https://' + c); } catch (_) { return fail('not-a-link', 'That link is not valid. Copy the address again from YouTube.'); }
  if (u.username || u.password || (u.port && u.port !== '80' && u.port !== '443')) return fail('not-a-link', 'That link is not valid. Copy the address again from YouTube.');
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!YT_HOSTS.has(host)) return fail('not-youtube', 'Only YouTube video links are recognised. For any other video, choose the video file below.');

  const seg = u.pathname.split('/').filter(Boolean).map((x) => { try { return decodeURIComponent(x); } catch (_) { return x; } });
  const q = u.searchParams, hash = new URLSearchParams(u.hash.replace(/^#/, ''));
  const hasList = !!q.get('list');
  let id = null, kind = null;
  if (SHORT_HOSTS.has(host)) {
    if (!seg.length) return fail('no-video', 'This link has no video in it. Open the video on YouTube and copy its link.');
    id = seg[0]; kind = 'short-link';
  } else {
    const first = (seg[0] || '').toLowerCase();
    if (first === 'watch') { id = q.get('v'); kind = 'watch'; if (!id) return hasList ? fail('playlist', 'This is a playlist link, not a single video. Open one video and copy its link.') : fail('no-video', 'This link has no video in it. Open the video on YouTube and copy its link.'); }
    else if (ID_PATHS.has(first)) {
      if (first === 'embed' && (seg[1] || '').toLowerCase() === 'videoseries') return fail('playlist', 'This is a playlist link, not a single video. Open one video and copy its link.');
      id = seg[1]; kind = first === 'v' ? 'embed' : first;
      if (!id) return fail('no-video', 'This link has no video in it. Open the video on YouTube and copy its link.');
    }
    else if (first === 'playlist') return fail('playlist', 'This is a playlist link, not a single video. Open one video and copy its link.');
    else if (CHANNEL_PATHS.has(first) || first.startsWith('@')) return fail('channel', 'This is a channel link, not a video. Open one video and copy its link.');
    else if (first === 'clip') return fail('clip', 'This is a YouTube “clip” link, which has no video ID that can be used here. Open the full video and copy its link.');
    else return fail('no-video', 'This link has no video in it. Open the video on YouTube and copy its link.');
  }
  if (!ID_RE.test(String(id))) return fail('bad-id', 'The video ID in this link is not valid (it should be 11 letters, digits, “-” or “_”). Copy the address again from YouTube.');

  const startSec = [q.get('t'), q.get('start'), hash.get('t')].map(parseTimestamp).find((x) => x !== null);
  const start = startSec === undefined ? null : startSec;
  return { ok: true, id, kind, startSec: start, listIgnored: hasList, canonicalUrl: canonicalUrl(id, start), embedUrl: embedUrl(id, start) };
}

/** The normal YouTube page of a video (a plain link the person can open). Only a validated 11-character ID is ever put in a URL. */
export function canonicalUrl(id, startSec) {
  if (!ID_RE.test(String(id))) return null;
  return 'https://www.youtube.com/watch?v=' + id + (Number.isFinite(startSec) && startSec > 0 ? '&t=' + Math.floor(startSec) + 's' : '');
}

/** YouTube's own privacy-enhanced embed (documented, playback only). Used only for the "Preview" button. */
export function embedUrl(id, startSec) {
  if (!ID_RE.test(String(id))) return null;
  return 'https://www.youtube-nocookie.com/embed/' + id + '?playsinline=1&rel=0' + (Number.isFinite(startSec) && startSec > 0 ? '&start=' + Math.floor(startSec) : '');
}

/** What each official YouTube mechanism can and cannot do for ClipGen. `readsMedia` is true only if it hands the page the video's picture AND sound. */
/** What the title row of the source card says. The title is never fetched; see the 'title' entry below. */
export const TITLE_TEXT = 'Not looked up. The preview player normally shows it.';
export const ACCESS_METHODS = [
  { id: 'iframe-embed', name: 'YouTube player (embed)', readsMedia: false, allowed: true, use: 'preview', why: 'It plays the video inside YouTube’s own player. The page never receives the picture or the sound, so nothing can be analysed.' },
  { id: 'data-api', name: 'YouTube Data API', readsMedia: false, allowed: true, use: 'none', why: 'It returns information about a video (title, length), not the video. It also needs an API key from a Google Cloud project.' },
  { id: 'captions-api', name: 'YouTube captions API', readsMedia: false, allowed: true, use: 'none', why: 'It needs the video owner’s sign-in and returns text, not video.' },
  { id: 'title', name: 'Reading the video title', readsMedia: false, allowed: true, use: 'none', why: 'The title is not looked up. The documented way (the Data API) needs a Google Cloud API key, and the oEmbed address is not part of the YouTube developer documentation we found. The preview player normally shows the title itself.' },
  { id: 'download', name: 'Downloading the video from YouTube', readsMedia: true, allowed: false, use: 'none', why: 'YouTube’s developer policies do not allow downloading, storing or separating YouTube video or audio outside its own player.' }
];

/**
 * parsed link → how ClipGen can use it. Today the answer for every valid link is the same and honest:
 * the link cannot be processed, the video FILE is the source. Nothing here pretends metadata or an embed is the video.
 */
export function resolveSource(parsed) {
  if (!parsed || !parsed.ok) return { route: 'none', canProcess: false, code: parsed && parsed.code ? parsed.code : 'empty', headline: parsed && parsed.message ? parsed.message : '', detail: '', methods: ACCESS_METHODS, canPreview: false };
  return {
    route: 'upload', canProcess: false, code: 'no-official-media-access', canPreview: true, methods: ACCESS_METHODS,
    headline: 'Link recognised — now choose the video file',
    detail: 'YouTube does not offer a way for a web page to read a video’s picture and sound from its link, so ClipGen cannot make Shorts straight from the link. Choose the video as a file on this phone; MAKE SHORTS then works exactly as usual.',
    tips: [
      'A video you uploaded yourself can be saved from YouTube Studio on the web: Content → ⋮ → Download.',
      'Any video file already on your phone works: choose it with “Choose Files”.'
    ]
  };
}

/** m:ss or h:mm:ss */
export function clockText(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? h + ':' + String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0') : m + ':' + String(r).padStart(2, '0');
}

/** One line for the report. */
export function reportLine(parsed, fileName) {
  if (!parsed || !parsed.ok) return null;
  return 'YOUTUBE LINK: video ID ' + parsed.id + ' (' + parsed.kind + (parsed.startSec ? ', link starts at ' + clockText(parsed.startSec) : '') + ') · reference only: nothing was fetched from YouTube · the video processed was the local file ' + (fileName || '(none chosen)');
}
