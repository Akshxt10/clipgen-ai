// STAND-INS for the YAMNet tests. Nothing here is the real model or the real class map.
//  • standInLabels(): 521 names. A few dozen are real AudioSet display names written from the ontology (so the name-matching can be exercised);
//    the rest are filler. It is NOT the real yamnet_class_map.csv.
//  • fakeEnv(): a fake network, cache, checksum and ONNX runtime so the loader's download / consent / cache / retry / cleanup logic runs in Node.
import { createHash } from 'node:crypto';
import { EXPECTED_CLASSES } from '../yamnet-labels.js';

export const NAMED = ['Speech', 'Child speech, kid speaking', 'Conversation', 'Narration, monologue', 'Babbling', 'Speech synthesizer', 'Shout', 'Whispering', 'Laughter', 'Music', 'Singing', 'Guitar', 'Piano', 'Song', 'Dog', 'Bark', 'Growling', 'Cat', 'Horse', 'Bird', 'Roaring cats (lions, tigers)', 'Wild animals', 'Animal', 'Wind', 'Rustling leaves', 'Wind noise (microphone)', 'Rain', 'Water', 'Thunder', 'Walk, footsteps', 'Chewing, mastication', 'Breathing', 'Run', 'Silence', 'White noise', 'Engine', 'Male speech, man speaking', 'Female speech, woman speaking', 'Musical instrument'];
export function standInLabels() {
  const out = []; let f = 0; const fillAt = new Set();
  for (let i = 0; i < EXPECTED_CLASSES; i++) out.push(null);
  NAMED.forEach((nm, k) => { out[k * 13 % EXPECTED_CLASSES] = nm; });               // scattered, so no test depends on indices
  for (let i = 0; i < EXPECTED_CLASSES; i++) if (out[i] === null) out[i] = 'Filler class ' + (f++);
  return out;
}
export const csvOf = (labels) => 'index,mid,display_name\n' + labels.map((n, i) => i + ',/m/' + String(i).padStart(4, '0') + ',' + (/[,"]/.test(n) ? '"' + n.replace(/"/g, '""') + '"' : n)).join('\n') + '\n';
export const idx = (labels, name) => labels.findIndex((n) => n === name);
/** scores for n windows: f(i) → {className: score} ; everything else 0 */
export function scoresFor(labels, n, f) { const C = labels.length, s = new Float32Array(n * C); for (let i = 0; i < n; i++) { const o = f(i) || {}; for (const [k, v] of Object.entries(o)) { const j = idx(labels, k); if (j < 0) throw new Error('no class ' + k); s[i * C + j] = v; } } return s; }

export const sha256 = (buf) => createHash('sha256').update(Buffer.from(buf)).digest('hex');

/** a tiny stand-in "model": N bytes, with the sha256 / size the loader is told to expect via `spec` */
export function standInModel(nBytes = 4096) { const b = new Uint8Array(nBytes); for (let i = 0; i < nBytes; i++) b[i] = (i * 31 + 7) & 255; return b.buffer; }
export const specFor = (model, labels, over) => Object.assign({ modelUrl: 'https://test.invalid/yamnet.onnx', labelsUrl: 'https://test.invalid/map.csv', modelBytes: model.byteLength, modelSha256: sha256(model), cacheName: 'test-cache-' + Math.random().toString(36).slice(2) }, over || {});

export function fakeCaches() {
  const stores = new Map(); const log = [];
  return { stores, log, async open(name) { if (!stores.has(name)) stores.set(name, new Map()); const m = stores.get(name); return { async match(u) { const v = m.get(u); return v ? new Response(v.slice(0)) : undefined; }, async put(u, r) { log.push('put ' + u); m.set(u, await r.arrayBuffer()); }, async delete(u) { log.push('delete ' + u); return m.delete(u); } }; }, async delete(name) { log.push('delete-cache ' + name); return stores.delete(name); } };
}
/** fake runtime. `out(n)` returns the scores data for n patches; override to make the self-test fail. */
export function fakeOrt({ C = EXPECTED_CLASSES, out = null, failCreate = false, dims = null } = {}) {
  const state = { created: 0, released: 0, runs: 0, tensors: [] };
  class Tensor { constructor(type, data, d) { this.type = type; this.data = data; this.dims = d; state.tensors.push(d.slice()); } dispose() {} }
  const session = { inputNames: ['patches'], outputNames: ['scores'], async run(feeds) { state.runs++; const n = feeds.patches.dims[0]; const data = out ? out(n, feeds.patches.data) : new Float32Array(n * C).fill(0.01); return { scores: { data, dims: dims ? dims(n) : [n, C], dispose() {} } }; }, async release() { state.released++; } };
  return { state, ort: { env: { wasm: {} }, Tensor, InferenceSession: { async create() { if (failCreate) throw new Error('wasm unavailable'); state.created++; return session; } } } };
}
/** fake network: url → { bytes|text, status, failTimes, chunk } */
export function fakeEnv({ model, labels, spec, ort, caches = fakeCaches(), failModel = 0, failLabels = 0, badBytes = null, noDigest = false, httpStatus = 0 } = {}) {
  const calls = []; let mf = failModel, lf = failLabels;
  const resp = (body, status = 200, len = null) => { const r = new Response(body, { status }); if (len !== null) Object.defineProperty(r.headers, 'get', { value: (k) => (k.toLowerCase() === 'content-length' ? String(len) : null) }); return r; };
  return {
    calls, caches,
    async fetch(u) {
      calls.push(u);
      if (u === spec.modelUrl) { if (mf-- > 0) throw new Error('network down'); if (httpStatus) return resp('', httpStatus); const b = badBytes || model; const s = new ReadableStream({ start(c) { const step = Math.max(1, Math.floor(b.byteLength / 4)); for (let a = 0; a < b.byteLength; a += step) c.enqueue(new Uint8Array(b.slice(a, Math.min(b.byteLength, a + step)))); c.close(); } }); return resp(s, 200, b.byteLength); }
      if (u === spec.labelsUrl) { if (lf-- > 0) throw new Error('network down'); return resp(csvOf(labels)); }
      return resp('', 404);
    },
    digest: noDigest ? null : async (b) => sha256(b),
    sleep: async () => {},
    loadOrt: async () => ort
  };
}
