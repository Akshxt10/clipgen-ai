/*
  ClipGen AI · Phase 1 · YAMNet loader and runner (browser; everything it touches can be replaced in tests).

  What it does: after the user has allowed the one-time download, it fetches the YAMNet model and its class-name list, checks them,
  keeps them in this browser's cache (so the download happens once), starts ONNX Runtime Web (WebAssembly, one thread, no WebGPU),
  runs a self-test, and hands back an object that scores log-mel patches and can be thrown away to give the memory back.

  Nothing is uploaded: the audio never leaves the phone. The only network traffic is downloading the model files and the runtime.

  UNVERIFIED IN THE SANDBOX (no network there): that the model URL answers with the right CORS headers, that onnxruntime-web 1.17.1 can
  run this exact fp16-weight model on iOS 18.7, and the size of the runtime's .wasm file. The page reports exactly what happened.
*/
import { parseClassMap, groupLabels, EXPECTED_CLASSES } from './yamnet-labels.js';
import { YF } from './yamnet-frontend.js';

export const YAMNET = {
  name: 'YAMNet (audiojs/yamnet, fp16 weights)',
  modelUrl: 'https://huggingface.co/audiojs/yamnet/resolve/main/yamnet.fp16.onnx',
  modelBytes: 7495175,                                     // from the model page; the download is rejected if the size differs
  modelSha256: '0a1f3b050ebfdfa651e78fb12714c3c1fe750ceebd58529818a1ddddec515688',   // from the model page; the download is rejected if it differs
  labelsUrl: 'https://raw.githubusercontent.com/tensorflow/models/master/research/audioset/yamnet/yamnet_class_map.csv',
  ort: { version: '1.17.1', base: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.17.1/dist/', script: 'ort.min.js' },
  cacheName: 'clipgen-yamnet-v1', approxModelMB: 7.5, approxRuntimeMB: 10, approxTotalMB: 17.5,   // runtime ≈10 MB: a copy of ort-wasm-simd.wasm is listed as 10 MB on Hugging Face; the exact size for 1.17.1 was NOT measured
  licence: 'Apache-2.0 (weights); class names CC BY-SA 4.0', batch: 8
};

export class YamnetError extends Error {
  constructor(code, message, extra) { super(message); this.name = 'YamnetError'; this.code = code; Object.assign(this, extra || {}); }
}
const mbOf = (b) => b / 1048576;
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

/** the real browser environment; tests pass their own */
export function browserEnv() {
  return {
    fetch: (u, o) => fetch(u, o),
    caches: typeof caches !== 'undefined' ? caches : null,
    digest: (buf) => crypto.subtle.digest('SHA-256', buf).then(hex),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    loadOrt: () => new Promise((resolve, reject) => {
      if (window.ort) return resolve(window.ort);
      const s = document.createElement('script'); s.src = YAMNET.ort.base + YAMNET.ort.script; s.async = true;
      s.onload = () => (window.ort ? resolve(window.ort) : reject(new Error('the runtime script loaded but defined no “ort”')));
      s.onerror = () => reject(new Error('could not download the ONNX runtime from ' + YAMNET.ort.base));
      document.head.appendChild(s);
    })
  };
}

async function cacheGet(env, url, name = YAMNET.cacheName) { try { if (!env.caches) return null; const c = await env.caches.open(name), r = await c.match(url); return r || null; } catch (_) { return null; } }
async function cachePut(env, url, buf, type, name = YAMNET.cacheName) { try { if (!env.caches) return false; const c = await env.caches.open(name); await c.put(url, new Response(buf, { headers: { 'content-type': type } })); return true; } catch (_) { return false; } }
async function cacheDel(env, url, name = YAMNET.cacheName) { try { if (!env.caches) return; const c = await env.caches.open(name); await c.delete(url); } catch (_) { /* ignore */ } }

/** is the model already stored in this browser? (both files present) */
export async function isStored(env = browserEnv()) { return !!((await cacheGet(env, YAMNET.modelUrl)) && (await cacheGet(env, YAMNET.labelsUrl))); }
/** remove the stored model files */
export async function clearStored(env = browserEnv()) { await cacheDel(env, YAMNET.modelUrl); await cacheDel(env, YAMNET.labelsUrl); try { if (env.caches) await env.caches.delete(YAMNET.cacheName); } catch (_) { /* ignore */ } }

async function readBody(resp, total, onBytes, isCancelled) {
  if (resp.body && resp.body.getReader) {
    const rd = resp.body.getReader(), parts = []; let got = 0;
    for (;;) { if (isCancelled()) { try { await rd.cancel(); } catch (_) { /* ignore */ } throw new YamnetError('cancelled', 'Cancelled'); } const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; onBytes(got, total); }
    const out = new Uint8Array(got); let p = 0; for (const x of parts) { out.set(x, p); p += x.length; } return out.buffer;
  }
  const b = await resp.arrayBuffer(); onBytes(b.byteLength, total); return b;
}

async function withRetry(env, retries, what, isCancelled, fn) {
  let last;
  for (let a = 0; a <= retries; a++) {
    if (isCancelled()) throw new YamnetError('cancelled', 'Cancelled');
    try { return await fn(a); } catch (e) { last = e; if (e && (e.code === 'cancelled' || e.code === 'consent')) throw e; if (a < retries) await env.sleep(700 * (a + 1)); }
  }
  throw last instanceof YamnetError ? last : new YamnetError('network', 'Could not download the ' + what + ': ' + (last && last.message ? last.message : last), { cause: last });
}

/**
 * loadYamnet({ consent, onProgress, onStatus, env, retries, isCancelled }) → model
 *   model = { labels, info, scores(patches, n, {onBatch, isCancelled}) → Float32Array(n × labels.length), dispose() }
 * Throws YamnetError with a code: consent | network | size | integrity | labels | runtime | selftest | cancelled.
 * Without consent === true it does not touch the network at all.
 */
export async function loadYamnet({ consent, onProgress = () => {}, onStatus = () => {}, env = browserEnv(), retries = 2, isCancelled = () => false, spec = null } = {}) {
  const Y = Object.assign({}, YAMNET, spec || {});            // `spec` exists so tests can use a tiny stand-in model; the page never passes it
  if (consent !== true) throw new YamnetError('consent', 'The sound model was not downloaded because download was not allowed.');
  const info = { source: Y.name, modelUrl: Y.modelUrl, fromCache: false, cached: false, downloadedMB: 0, ms: {}, attempts: 0 };
  const t0 = Date.now();
  // ---- class names (small) ----
  onStatus('Getting the sound-class names …');
  let labels = null;
  const cl = await cacheGet(env, Y.labelsUrl, Y.cacheName);
  if (cl) { try { labels = parseClassMap(await cl.text()); } catch (_) { labels = null; } if (!labels || labels.length !== EXPECTED_CLASSES) { labels = null; await cacheDel(env, Y.labelsUrl, Y.cacheName); } }
  if (!labels) {
    const csv = await withRetry(env, retries, 'sound-class names', isCancelled, async () => { info.attempts++; const r = await env.fetch(Y.labelsUrl); if (!r.ok) throw new YamnetError('network', 'HTTP ' + r.status + ' for the class names'); return r.text(); });
    labels = parseClassMap(csv);
    if (labels.length !== EXPECTED_CLASSES) throw new YamnetError('labels', 'The class-name file did not have ' + EXPECTED_CLASSES + ' names (got ' + labels.length + '), so it cannot be matched to the model.');
    await cachePut(env, Y.labelsUrl, csv, 'text/csv', Y.cacheName);
  }
  const gi = groupLabels(labels);
  if (!gi.ok) throw new YamnetError('labels', 'The class names do not look like YAMNet’s: ' + gi.problems.join('; ') + '.');
  info.groupCounts = gi.counts;
  // ---- model file ----
  let bytes = null;
  const cm = await cacheGet(env, Y.modelUrl, Y.cacheName);
  if (cm) {
    onStatus('Reading the stored sound model …');
    try { const b = await cm.arrayBuffer(); const okSize = b.byteLength === Y.modelBytes, okHash = okSize && (!env.digest || (await env.digest(b)) === Y.modelSha256); if (okSize && okHash) { bytes = b; info.fromCache = true; info.cached = true; } } catch (_) { /* fall through to download */ }
    if (!bytes) await cacheDel(env, Y.modelUrl, Y.cacheName);                 // damaged or outdated copy: remove it and download again
  }
  if (!bytes) {
    const td = Date.now();
    bytes = await withRetry(env, retries, 'sound model', isCancelled, async (attempt) => {
      info.attempts++;
      onStatus('Downloading the sound model (one time, ≈' + Y.approxModelMB + ' MB)' + (attempt ? ' — try ' + (attempt + 1) : '') + ' …');
      const r = await env.fetch(Y.modelUrl);
      if (!r.ok) throw new YamnetError('network', 'HTTP ' + r.status + ' for the sound model');
      const total = Number(r.headers && r.headers.get && r.headers.get('content-length')) || Y.modelBytes;
      const b = await readBody(r, total, (got, tot) => onProgress({ phase: 'model', loadedMB: mbOf(got), totalMB: mbOf(tot) }), isCancelled);
      if (b.byteLength !== Y.modelBytes) throw new YamnetError('size', 'The sound model download had ' + b.byteLength + ' bytes; expected ' + Y.modelBytes + '. It was rejected.');
      if (env.digest) { const h = await env.digest(b); if (h !== Y.modelSha256) throw new YamnetError('integrity', 'The sound model download did not match its published SHA-256 checksum. It was rejected.'); }
      return b;
    });
    info.downloadedBytes = bytes.byteLength; info.downloadedMB = +mbOf(bytes.byteLength).toFixed(2); info.ms.download = Date.now() - td;
    info.cached = await cachePut(env, Y.modelUrl, bytes, 'application/octet-stream', Y.cacheName);
  }
  // ---- runtime ----
  onStatus('Getting and starting the sound engine (one time, about ' + Y.approxRuntimeMB + ' MB; kept by Safari\'s own cache) …');
  const tr = Date.now(); let ort, session;
  try {
    ort = await env.loadOrt();
    if (ort.env && ort.env.wasm) { ort.env.wasm.wasmPaths = Y.ort.base; ort.env.wasm.numThreads = 1; ort.env.wasm.proxy = false; }
    session = await ort.InferenceSession.create(new Uint8Array(bytes), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  } catch (e) { throw new YamnetError('runtime', 'The sound engine (ONNX Runtime Web) could not start or could not open the model on this browser: ' + (e && e.message ? e.message : e), { cause: e }); }
  bytes = null;                                                       // the session has its own copy; drop ours
  info.ms.runtime = Date.now() - tr; info.ort = Y.ort.version;
  const inName = session.inputNames && session.inputNames[0] ? session.inputNames[0] : 'patches';
  const outName = session.outputNames && session.outputNames.includes('scores') ? 'scores' : (session.outputNames && session.outputNames[0]) || 'scores';
  info.inputName = inName; info.outputName = outName;
  let disposed = false;
  const dispose = async () => {
    if (disposed) return; disposed = true;
    try { if (session && session.release) await session.release(); } catch (_) { /* ignore */ }
    session = null; ort = null;
  };
  const run = async (data, n) => {
    const input = new ort.Tensor('float32', data, [n, YF.patchFrames, YF.bands]);
    const out = await session.run({ [inName]: input });
    const t = out[outName]; const d = t.data instanceof Float32Array ? t.data : Float32Array.from(t.data);
    const copy = new Float32Array(d); try { if (t.dispose) t.dispose(); if (input.dispose) input.dispose(); } catch (_) { /* ignore */ }
    return { data: copy, dims: Array.from(t.dims || []) };
  };
  // ---- self-test: the model must really return [n, 521] scores in 0..1 for a blank patch ----
  try {
    const r = await run(new Float32Array(YF.patchFrames * YF.bands).fill(Math.log(YF.logOffset)), 1);
    if (r.dims.length !== 2 || r.dims[0] !== 1 || r.dims[1] !== labels.length) throw new Error('the model returned scores of shape [' + r.dims.join(', ') + '], expected [1, ' + labels.length + ']');
    for (const v of r.data) if (!Number.isFinite(v) || v < -1e-4 || v > 1 + 1e-4) throw new Error('the model returned a score outside 0–1 (' + v + ')');
  } catch (e) { await dispose(); throw new YamnetError('selftest', 'The sound model loaded but failed its self-test: ' + (e && e.message ? e.message : e), { cause: e }); }
  info.ms.total = Date.now() - t0;
  return {
    labels, info,
    async scores(patches, n, { onBatch = () => {}, isCancelled: stop = () => false } = {}) {
      if (disposed) throw new YamnetError('runtime', 'The sound model was already released.');
      const C = labels.length, out = new Float32Array(n * C), per = YF.patchFrames * YF.bands;
      for (let a = 0; a < n; a += Y.batch) {
        if (stop()) throw new YamnetError('cancelled', 'Cancelled');
        const b = Math.min(Y.batch, n - a), r = await run(patches.subarray(a * per, (a + b) * per), b);
        if (r.dims[0] !== b || r.dims[1] !== C) throw new YamnetError('runtime', 'The model returned scores of shape [' + r.dims.join(', ') + '] for ' + b + ' patch(es).');
        out.set(r.data, a * C); onBatch(a + b, n);
        await new Promise((res) => setTimeout(res, 0));              // let the page breathe
      }
      return out;
    },
    dispose
  };
}
