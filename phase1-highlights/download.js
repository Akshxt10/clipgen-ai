/*
  ClipGen AI · Phase 1 · DIRECT VIDEO DOWNLOAD (the 'ready' adapter's access step).

  Downloads the bytes of a direct video-file link in the browser and returns a File for the existing MAKE SHORTS engine.

  What it does:  one plain GET (no cookies, no login, no referrer), read as a stream with progress, cancellable, size-capped, and checked by the
                 file's own first bytes (MP4/MOV/WebM/MKV signature) rather than by what the server claims.
  What it never does:  work around the browser's cross-origin rule (CORS), use a proxy, send credentials, or try another address. If the website
                 does not allow this page to read the file, the browser refuses and the person is told so and offered the file route.

  The fetch function is injected so the logic is tested with local servers and fakes. The CORS refusal itself can only be seen in a real browser
  (tests/makeshorts.page.test.mjs does that with a second origin).
*/
export const FETCH_MAX_BYTES = 300 * 1048576;            // held in memory while downloading; larger files are untested on a phone

const MIME = { mp4: 'video/mp4', m4v: 'video/x-m4v', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska' };
export const mimeFor = (kindOrExt) => MIME[String(kindOrExt || '').toLowerCase()] || 'video/mp4';

/** What the first bytes say: 'mp4' | 'mov' | 'webm' | 'mkv' | null. (MP4/MOV: "ftyp" at byte 4; WebM/MKV: EBML header 1A 45 DF A3.) */
export function sniffVideo(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (b.length >= 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
    const brand = String.fromCharCode(b[8], b[9], b[10], b[11]);
    return brand === 'qt  ' ? 'mov' : 'mp4';
  }
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
    const head = new TextDecoder('latin1').decode(b.subarray(0, Math.min(b.length, 64)));
    return head.includes('webm') ? 'webm' : head.includes('matroska') ? 'mkv' : 'webm';
  }
  return null;
}

const mb = (n) => (n / 1048576).toFixed(1) + ' MB';
const fail = (code, message, extra) => Object.assign({ ok: false, code, message }, extra || {});

export const MESSAGES = {
  blocked: 'The page could not read this link. Either you are offline, or the website does not allow other web pages (like this one) to read its files, which most websites do not. That is a browser safety rule; ClipGen does not work around it. Choose the video file instead.',
  denied: (s) => 'The website refused the request (HTTP ' + s + '). The file needs a login or is not open to everyone. ClipGen does not log in to websites or bypass access controls. Choose the video file instead.',
  notFound: (s) => 'The website says this file does not exist (HTTP ' + s + '). Check the address.',
  busy: 'The website says it is too busy right now (HTTP 429). Wait a little and try again.',
  server: (s) => 'The website had a problem (HTTP ' + s + '). Try again later.',
  http: (s) => 'The website answered with an error (HTTP ' + s + ').',
  page: 'This link opens a web page, not a video file. Paste a direct link that ends in .mp4, .mov or .webm.',
  notVideo: 'The downloaded data does not look like a video (it is not an MP4, MOV, WebM or MKV file). Nothing was kept.',
  empty: 'The website sent an empty file. Nothing was kept.',
  tooLarge: (got, max) => 'This file is ' + got + ', more than the ' + max + ' this page will download into a phone’s memory. Nothing was kept. Choose a smaller file, or choose the video file from your phone.',
  interrupted: (got) => 'The download stopped after ' + got + ' (the connection was lost or the website closed it). Nothing was kept. Try again.',
  cancelled: 'Download cancelled. Nothing was kept.'
};

/**
 * Downloads a direct video link.
 *   parsed   { url, name, ext }      (from providers.parseDirectUrl)
 *   o        { fetchImpl, signal, onProgress({received,total,fraction}), maxBytes, now }
 * → { ok:true, file, bytes, seconds, host, kind, redirected } | { ok:false, code, message }
 */
export async function downloadVideo(parsed, o) {
  const opt = o || {}, doFetch = opt.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null), max = opt.maxBytes || FETCH_MAX_BYTES, now = opt.now || (() => Date.now());
  if (!doFetch) return fail('unsupported', 'This browser cannot download files from a link. Choose the video file instead.');
  const t0 = now(), signal = opt.signal;
  const gone = () => !!(signal && signal.aborted);
  let res;
  try {
    res = await doFetch(parsed.url, { method: 'GET', mode: 'cors', credentials: 'omit', redirect: 'follow', referrerPolicy: 'no-referrer', cache: 'no-store', signal });
  } catch (e) {
    if (gone() || (e && e.name === 'AbortError')) return fail('cancelled', MESSAGES.cancelled);
    return fail('blocked', MESSAGES.blocked);
  }
  if (!res.ok) {
    const s = res.status; try { if (res.body && res.body.cancel) await res.body.cancel(); } catch (_) { /* ignore */ }
    if (s === 401 || s === 403) return fail('denied', MESSAGES.denied(s), { status: s });
    if (s === 404 || s === 410) return fail('not-found', MESSAGES.notFound(s), { status: s });
    if (s === 429) return fail('busy', MESSAGES.busy, { status: s });
    if (s >= 500) return fail('server', MESSAGES.server(s), { status: s });
    return fail('http', MESSAGES.http(s), { status: s });
  }
  const ctype = String(res.headers.get('content-type') || '').toLowerCase();
  if (/^(text\/html|application\/xhtml|application\/json|text\/xml|application\/xml|text\/plain)/.test(ctype)) { try { if (res.body && res.body.cancel) await res.body.cancel(); } catch (_) { /* ignore */ } return fail('not-video', MESSAGES.page); }
  const declared = Number(res.headers.get('content-length'));
  const total = Number.isFinite(declared) && declared > 0 ? declared : null;
  if (total !== null && total > max) { try { if (res.body && res.body.cancel) await res.body.cancel(); } catch (_) { /* ignore */ } return fail('too-large', MESSAGES.tooLarge(mb(total), mb(max)), { bytes: total }); }
  const report = (received) => { if (opt.onProgress) { try { opt.onProgress({ received, total, fraction: total ? Math.min(1, received / total) : null }); } catch (_) { /* a progress callback must not break the download */ } } };

  const chunks = []; let received = 0, kind = null;
  const check = async (reader) => {                                                  // returns a failure, or null while fine
    if (kind === null && received >= 12) { const head = new Uint8Array(12); let off = 0; for (const c of chunks) { const take = Math.min(c.length, 12 - off); head.set(c.subarray(0, take), off); off += take; if (off >= 12) break; } kind = sniffVideo(head); if (!kind) { try { await reader.cancel(); } catch (_) { /* ignore */ } return fail('not-video', MESSAGES.notVideo); } }
    if (received > max) { try { await reader.cancel(); } catch (_) { /* ignore */ } return fail('too-large', MESSAGES.tooLarge(mb(received), mb(max)), { bytes: received }); }
    return null;
  };
  try {
    if (res.body && res.body.getReader) {
      const reader = res.body.getReader(); report(0);
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value); received += value.length; report(received);
        const bad = await check(reader); if (bad) return bad;
      }
    } else {                                                                         // very old engines: no streaming, so no progress
      const buf = new Uint8Array(await res.arrayBuffer()); chunks.push(buf); received = buf.length; report(received);
      if (received > max) return fail('too-large', MESSAGES.tooLarge(mb(received), mb(max)), { bytes: received });
      if (received >= 12) { kind = sniffVideo(buf.subarray(0, 12)); if (!kind) return fail('not-video', MESSAGES.notVideo); }
    }
  } catch (e) {
    if (gone() || (e && e.name === 'AbortError')) return fail('cancelled', MESSAGES.cancelled);
    return fail('interrupted', MESSAGES.interrupted(mb(received)), { bytes: received });
  }
  if (gone()) return fail('cancelled', MESSAGES.cancelled);
  if (received === 0) return fail('empty', MESSAGES.empty);
  if (kind === null) kind = sniffVideo(chunks[0]);
  if (!kind) return fail('not-video', MESSAGES.notVideo);
  if (total !== null && received < total) return fail('interrupted', MESSAGES.interrupted(mb(received)), { bytes: received });
  const file = new File(chunks, parsed.name || 'video.' + kind, { type: mimeFor(kind) });
  let host = ''; try { host = new URL(res.url || parsed.url).hostname; } catch (_) { host = ''; }
  report(received);
  return { ok: true, file, bytes: received, seconds: Math.max(0.001, (now() - t0) / 1000), host: host || parsed.host || '', kind, redirected: !!res.redirected };
}
