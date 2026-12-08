/*
  ClipGen AI · Phase 1 · URL PROVIDERS (pure logic, no browser APIs, no network).

  One pasted link → which provider adapter owns it → what ClipGen can honestly do with it.

  Every adapter has the same shape:
      id, name
      status    'ready'         the adapter can fetch the real video bytes in the browser (direct video-file links)
                'preview-only'  recognised, can be previewed in the provider's own player, but its media cannot be read (YouTube)
                'needs-setup'   an official route exists but needs an account / token / app that is not set up here (Vimeo, Drive, Dropbox, OneDrive)
                'unavailable'   no documented, permitted way for a web page to get the file from this kind of link (social platforms)
      match(text, opts) → null (not mine) | { ok:true, … } | { ok:false, code, message }
      access(match, ctx) → Promise<{ ok:true, file, … } | { ok:false, code, message }>      (only 'ready' adapters can succeed)

  RESEARCH BEHIND THE STATUSES (December 2026, provider documentation; see README "URL providers"):
    • Direct file URL: the link is the file. The browser may read it only if the host sends CORS headers. ClipGen never works around that.
    • Vimeo: download/file links come from the API with a token that has the public, private and video_files scopes (a developer app is needed);
      Vimeo's own help says tokens do not belong in browser code; free members cannot enable downloads. Not set up here.
    • Google Drive: files.get?alt=media needs an OAuth scope such as drive.readonly (a restricted scope). Not set up here.
    • YouTube: the embed only plays; the Data API is metadata; downloading is prohibited by the developer policies. Preview only.
    • Social platforms: no documented, permitted way for a web page to get the file from a post link.
  Nothing here fetches anything. `access` of a 'ready' adapter delegates to download.js; the others never fetch.
*/
import { parseYouTubeUrl } from './youtube.js';
import { downloadVideo } from './download.js';

export const VIDEO_EXTS = ['mp4', 'mov', 'm4v', 'webm', 'mkv'];
const YT_LIKE_FAILS = new Set(['playlist', 'channel', 'clip', 'no-video', 'bad-id']);

const fail = (code, message) => ({ ok: false, code, message });

/** The part of a pasted text that is meant to be the link. */
function candidate(text) {
  const t = String(text == null ? '' : text).trim();
  if (!t) return '';
  const tokens = t.split(/\s+/);
  const http = tokens.find((x) => /^https?:\/\//i.test(x));
  if (http) return http;
  const hostish = tokens.find((x) => /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/|$)/i.test(x));
  if (hostish) return hostish;
  return tokens.length === 1 ? tokens[0] : '';
}

/** Text → URL object (adding https:// when the person left it off) or { error }. */
function toUrl(text) {
  const c = candidate(text);
  if (!c) return { error: fail('not-a-link', 'That does not look like a link. Paste the full address (it starts with https://).') };
  if (/^[a-z][a-z0-9+.-]*:/i.test(c) && !/^https?:\/\//i.test(c)) return { error: fail('unsupported-scheme', 'Only web links (https://) can be used here.') };
  if (!/[./]/.test(c)) return { error: fail('not-a-link', 'That does not look like a link. Paste the full address (it starts with https://).') };
  try { return { url: new URL(/^https?:\/\//i.test(c) ? c : 'https://' + c) }; } catch (_) { return { error: fail('not-a-link', 'That link is not valid. Copy the address again.') }; }
}

const hostOf = (u) => u.hostname.toLowerCase().replace(/\.$/, '');
const safeName = (s) => { const n = String(s || '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').slice(0, 80); return n || 'video'; };

/** Direct video-file link. https only (a plain http:// link is blocked by the browser on an https page); no login in the address; the path must end in a video extension. */
export function parseDirectUrl(text, opts) {
  const r = toUrl(text); if (r.error) return r.error;
  const u = r.url, allowHttp = !!(opts && opts.allowHttp);
  if (u.username || u.password) return fail('bad-url', 'A link with a user name or password in it cannot be used. ClipGen does not log in to websites.');
  if (u.protocol === 'http:' && !allowHttp) return fail('insecure', 'This link starts with http://. This page can only read secure https:// links. If the website has an https:// version of the same address, paste that.');
  const last = decodeURIComponentSafe(u.pathname.split('/').filter(Boolean).pop() || '');
  const m = /\.([A-Za-z0-9]{2,5})$/.exec(last), ext = m ? m[1].toLowerCase() : '';
  if (!VIDEO_EXTS.includes(ext)) return fail('not-video-link', 'This does not look like a link to a video file. A direct link ends in .mp4, .mov, .m4v, .webm or .mkv. Web pages and streaming-site links cannot be read.');
  return { ok: true, url: u.href, host: hostOf(u), name: safeName(last), ext };
}
function decodeURIComponentSafe(s) { try { return decodeURIComponent(s); } catch (_) { return s; } }

/* ---- adapters that are recognised but cannot supply the video (honest messages, never a fetch) ---- */
const SETUP = {
  vimeo: { name: 'Vimeo', hosts: ['vimeo.com', 'www.vimeo.com', 'player.vimeo.com'],
    detail: 'Vimeo hands out the actual video file only through its API, with an access token that has the “private” and “video_files” scopes from a Vimeo developer app. Vimeo’s own help says such tokens do not belong in browser code, and free Vimeo members cannot enable downloads. ClipGen is not set up for that, so it cannot get this video from the link.',
    needs: ['A Vimeo developer app and an access token with the public, private and video_files scopes', 'A safe place to keep that token that is not this web page (for example a small free server)', 'A video your Vimeo account is allowed to download'] },
  gdrive: { name: 'Google Drive', hosts: ['drive.google.com', 'docs.google.com'],
    detail: 'Google Drive gives a web page the file only after you sign in to Google through an app registered for ClipGen, and the permission needed is one Google treats as restricted. ClipGen is not set up for that.',
    needs: ['A Google Cloud project with an OAuth client for this page', 'Your sign-in to Google each time', 'Google’s review for the Drive permission if the app is ever shared'] },
  dropbox: { name: 'Dropbox', hosts: ['dropbox.com', 'www.dropbox.com'],
    detail: 'Dropbox gives a web page the file only after you sign in through an app registered for ClipGen. ClipGen is not set up for that.',
    needs: ['A Dropbox app registered for this page', 'Your sign-in to Dropbox'] },
  onedrive: { name: 'OneDrive', hosts: ['1drv.ms', 'onedrive.live.com'],
    detail: 'OneDrive gives a web page the file only after you sign in through an app registered for ClipGen. ClipGen is not set up for that.',
    needs: ['A Microsoft app registration for this page', 'Your sign-in to Microsoft'] }
};
const SOCIAL = {
  tiktok: { name: 'TikTok', hosts: ['tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com'] },
  instagram: { name: 'Instagram', hosts: ['instagram.com', 'www.instagram.com'] },
  facebook: { name: 'Facebook', hosts: ['facebook.com', 'www.facebook.com', 'm.facebook.com', 'fb.watch'] },
  x: { name: 'X (Twitter)', hosts: ['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'] },
  twitch: { name: 'Twitch', hosts: ['twitch.tv', 'www.twitch.tv', 'm.twitch.tv', 'clips.twitch.tv'] },
  dailymotion: { name: 'Dailymotion', hosts: ['dailymotion.com', 'www.dailymotion.com', 'dai.ly'] }
};
const NO_ROUTE = 'ClipGen has no documented, permitted way to get the video file from this kind of link, so it cannot process it. A link to a post or page can only be opened in that service’s own player.';

function refused(id, name, status, detail, needs) {
  return {
    id, name, status,
    access: async () => ({ ok: false, code: status, message: detail }),
    info: { detail, needs: needs || [] }
  };
}

function hostAdapter(id, spec, status, detail, needs, extra) {
  const a = refused(id, spec.name, status, detail, needs);
  a.match = (text) => {
    const r = toUrl(text); if (r.error) return null;
    const h = hostOf(r.url);
    if (!spec.hosts.includes(h)) return null;
    const vid = extra && extra.videoId ? extra.videoId(r.url) : null;
    return { ok: true, host: h, name: spec.name, id: vid, url: r.url.href };
  };
  return a;
}
const vimeoId = (u) => { const m = /(?:\/video)?\/(\d{5,})(?:\/|$)/.exec(u.pathname); return m ? m[1] : null; };

const youtubeAdapter = {
  id: 'youtube', name: 'YouTube', status: 'preview-only',
  match: (text) => { const r = parseYouTubeUrl(text); return r.ok || YT_LIKE_FAILS.has(r.code) ? r : null; },
  access: async () => ({ ok: false, code: 'preview-only', message: 'YouTube does not give a web page the video’s picture and sound, so a YouTube link can only be previewed. Choose the video file instead.' }),
  info: { detail: 'Preview only.', needs: [] }
};

const directAdapter = {
  id: 'direct', name: 'Direct video link', status: 'ready',
  match: (text, opts) => parseDirectUrl(text, opts),
  access: (m, ctx) => downloadVideo(m, ctx),
  info: { detail: 'The page downloads the file itself, in the browser, if the website allows it.', needs: [] }
};

export const ADAPTERS = [
  youtubeAdapter,
  hostAdapter('vimeo', SETUP.vimeo, 'needs-setup', SETUP.vimeo.detail, SETUP.vimeo.needs, { videoId: vimeoId }),
  hostAdapter('gdrive', SETUP.gdrive, 'needs-setup', SETUP.gdrive.detail, SETUP.gdrive.needs),
  hostAdapter('dropbox', SETUP.dropbox, 'needs-setup', SETUP.dropbox.detail, SETUP.dropbox.needs),
  hostAdapter('onedrive', SETUP.onedrive, 'needs-setup', SETUP.onedrive.detail, SETUP.onedrive.needs),
  ...Object.entries(SOCIAL).map(([id, spec]) => hostAdapter(id, spec, 'unavailable', NO_ROUTE, [])),
  directAdapter
];

/**
 * Pasted text → { adapter, match } for the first adapter that owns it; { empty:true } for blank text;
 * { adapter:null, match:{ ok:false, … } } when nothing can use it (not a link, or a web page rather than a video file).
 */
export function resolveLink(text, opts) {
  if (!String(text == null ? '' : text).trim()) return { empty: true, adapter: null, match: null };
  for (const a of ADAPTERS) {
    const m = a.match(text, opts);
    if (m) return { adapter: a, match: m };
  }
  return { adapter: null, match: fail('not-a-link', 'That does not look like a link.') };
}

/** Plain facts for the page: what can be done with this link right now. */
export function describeLink(res) {
  if (!res || res.empty) return { state: 'empty' };
  const a = res.adapter, m = res.match;
  if (!m || !m.ok) return { state: 'invalid', provider: a ? a.id : null, message: m && m.message ? m.message : 'That link cannot be used.' };
  if (a.status === 'ready') return { state: 'ready', provider: a.id, host: m.host, name: m.name, ext: m.ext, url: m.url };
  if (a.status === 'preview-only') return { state: 'preview-only', provider: a.id };
  return { state: a.status, provider: a.id, title: a.name + ' link recognised' + (m.id ? ' (video ' + m.id + ')' : ''), detail: a.info.detail, needs: a.info.needs };
}

/** One line for the report. */
export function reportLineUrl(info) {
  if (!info) return null;
  return 'URL SOURCE: direct video link · host ' + info.host + ' · file ' + info.name + ' · downloaded ' + (info.bytes / 1048576).toFixed(1) + ' MB in ' + info.seconds.toFixed(1) + ' s by this browser (the website allowed browser access; no login, cookies or workaround) · then processed as a local file';
}
