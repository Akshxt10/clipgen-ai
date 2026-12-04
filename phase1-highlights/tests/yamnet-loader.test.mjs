// YAMNet loader: consent, download progress, integrity checks, caching, retry, failure paths, cleanup.
// Runs with a STAND-IN network, cache and ONNX runtime (tests/yamnet-fakes.mjs). It tests our logic around the model, NOT the real model
// and NOT onnxruntime-web on a phone — neither is available in this sandbox.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadYamnet, YamnetError, isStored, clearStored, YAMNET } from '../yamnet.js';
import { standInLabels, standInModel, specFor, fakeEnv, fakeOrt, fakeCaches } from './yamnet-fakes.mjs';

const labels = standInLabels(), model = standInModel(4096);
function setup(over = {}, ortOpts = {}) { const spec = specFor(model, labels), o = fakeOrt(ortOpts); const env = fakeEnv(Object.assign({ model, labels, spec, ort: o.ort }, over)); return { spec, o, env }; }
const rejects = (p, code) => assert.rejects(p, (e) => e instanceof YamnetError && e.code === code, 'expected YamnetError ' + code);

test('the real model facts the page checks are the published ones (size, checksum, licence note) — and the default download is ≈7.5 MB', () => {
  assert.equal(YAMNET.modelBytes, 7495175); assert.match(YAMNET.modelSha256, /^[0-9a-f]{64}$/); assert.equal(YAMNET.approxModelMB, 7.5); assert.match(YAMNET.licence, /Apache/);
});
test('NO consent → nothing is fetched, nothing is cached', async () => {
  for (const consent of [undefined, false, 'yes', 1]) { const { spec, env } = setup(); await rejects(loadYamnet({ consent, env, spec }), 'consent'); assert.equal(env.calls.length, 0); assert.equal(env.caches.stores.size, 0); }
});
test('first use: downloads labels + model with progress, verifies, caches, starts the engine, passes the self-test', async () => {
  const { spec, o, env } = setup(); const prog = [], status = [];
  const m = await loadYamnet({ consent: true, env, spec, onProgress: (p) => prog.push(p), onStatus: (s) => status.push(s) });
  assert.equal(m.labels.length, 521); assert.equal(m.info.fromCache, false); assert.equal(m.info.cached, true); assert.equal(m.info.downloadedBytes, model.byteLength);
  assert.ok(prog.length >= 3 && prog.every((p) => p.phase === 'model'), 'progress events'); assert.ok(prog[prog.length - 1].loadedMB >= prog[0].loadedMB); assert.ok(Math.abs(prog[prog.length - 1].loadedMB - model.byteLength / 1048576) < 1e-9);
  assert.ok(status.some((s) => /Downloading the sound model/.test(s)));
  assert.equal(o.state.created, 1); assert.equal(m.info.inputName, 'patches'); assert.equal(m.info.outputName, 'scores'); assert.deepEqual(o.ort.env.wasm.numThreads, 1);
  await m.dispose();
});
test('second use: served from the cache, no network, checksum re-verified', async () => {
  const { spec, env } = setup(); const a = await loadYamnet({ consent: true, env, spec }); await a.dispose();
  const before = env.calls.length; const b = await loadYamnet({ consent: true, env, spec }); assert.equal(env.calls.length, before, 'no network on the second load'); assert.equal(b.info.fromCache, true); await b.dispose();
});
test('a damaged cached copy is deleted and downloaded again', async () => {
  const { spec, env } = setup(); await (await loadYamnet({ consent: true, env, spec })).dispose();
  const store = env.caches.stores.get(spec.cacheName); const bad = new Uint8Array(store.get(spec.modelUrl)); bad[10] ^= 255; store.set(spec.modelUrl, bad.buffer);
  const n = env.calls.length; const m = await loadYamnet({ consent: true, env, spec }); assert.ok(env.calls.length > n, 're-downloaded'); assert.equal(m.info.fromCache, false); await m.dispose();
});
test('wrong size → rejected, not cached, nothing started', async () => {
  const { spec, o, env } = setup({ badBytes: standInModel(4000) }); await rejects(loadYamnet({ consent: true, env, spec, retries: 1 }), 'size');
  assert.equal(o.state.created, 0); assert.ok(!env.caches.stores.get(spec.cacheName) || !env.caches.stores.get(spec.cacheName).has(spec.modelUrl));
});
test('right size but wrong checksum → rejected as "integrity", not cached', async () => {
  const bad = new Uint8Array(model.slice(0)); bad[5] ^= 1; const { spec, o, env } = setup({ badBytes: bad.buffer }); await rejects(loadYamnet({ consent: true, env, spec, retries: 0 }), 'integrity');
  assert.equal(o.state.created, 0); assert.ok(!env.caches.stores.get(spec.cacheName) || !env.caches.stores.get(spec.cacheName).has(spec.modelUrl));
});
test('network failures are retried (with backoff), then succeed; the status says which try it is', async () => {
  const { spec, env } = setup({ failModel: 2 }); const status = []; const m = await loadYamnet({ consent: true, env, spec, retries: 2, onStatus: (s) => status.push(s) });
  assert.equal(env.calls.filter((u) => u === spec.modelUrl).length, 3); assert.ok(status.some((s) => /try 3/.test(s))); await m.dispose();
});
test('persistent failure → a clear "network" error after the retries; a later attempt can still succeed (retry path)', async () => {
  const { spec, env } = setup({ failModel: 99 }); await rejects(loadYamnet({ consent: true, env, spec, retries: 1 }), 'network'); assert.equal(env.calls.filter((u) => u === spec.modelUrl).length, 2);
  const env2 = fakeEnv({ model, labels, spec, ort: fakeOrt().ort, caches: env.caches }); const m = await loadYamnet({ consent: true, env: env2, spec }); assert.equal(m.labels.length, 521); await m.dispose();
});
test('HTTP error → "network" error that names the status', async () => {
  const { spec, env } = setup({ httpStatus: 503 }); await assert.rejects(loadYamnet({ consent: true, env, spec, retries: 0 }), (e) => e.code === 'network' && /503/.test(e.message));
});
test('class names with the wrong count or shape are refused ("labels"), so scores can never be matched to the wrong names', async () => {
  const short = labels.slice(0, 300), spec = specFor(model, short), o = fakeOrt(), env = fakeEnv({ model, labels: short, spec, ort: o.ort }); await rejects(loadYamnet({ consent: true, env, spec }), 'labels'); assert.equal(o.state.created, 0);
  const odd = labels.map((n) => (/speech/i.test(n) ? 'Thing ' + n.length : n)), spec2 = specFor(model, odd), env2 = fakeEnv({ model, labels: odd, spec: spec2, ort: fakeOrt().ort }); await rejects(loadYamnet({ consent: true, env: env2, spec: spec2 }), 'labels');
});
test('runtime that cannot start / open the model → "runtime" error with the reason; nothing left behind', async () => {
  const { spec, env } = setup({}, { failCreate: true }); await assert.rejects(loadYamnet({ consent: true, env, spec }), (e) => e.code === 'runtime' && /wasm unavailable/.test(e.message));
  const { spec: s2, env: e2 } = setup(); e2.loadOrt = async () => { throw new Error('script blocked'); }; await assert.rejects(loadYamnet({ consent: true, env: e2, spec: s2 }), (e) => e.code === 'runtime' && /script blocked/.test(e.message));
});
test('self-test failures: wrong output shape, scores outside 0–1, NaN → "selftest" error AND the session is released', async () => {
  for (const [name, opts] of [['shape', { dims: (n) => [n, 100] }], ['range', { out: (n) => new Float32Array(n * 521).fill(3) }], ['nan', { out: (n) => new Float32Array(n * 521).fill(NaN) }]]) {
    const { spec, o, env } = setup({}, opts); await rejects(loadYamnet({ consent: true, env, spec }), 'selftest'); assert.equal(o.state.released, 1, name + ': session released');
  }
});
test('scores(): batches the patches, returns n×521 in order, reports progress, supports cancel; dispose() releases once and blocks further use', async () => {
  const { spec, o, env } = setup({}, { out: (n, data) => { const d = new Float32Array(n * 521); for (let i = 0; i < n; i++) d[i * 521] = Math.min(1, Math.max(0, data[i * 96 * 64])); return d; } });
  const m = await loadYamnet({ consent: true, env, spec }); const n = 19, per = 96 * 64, patches = new Float32Array(n * per); for (let i = 0; i < n; i++) patches[i * per] = i / 100;
  const seen = []; const out = await m.scores(patches, n, { onBatch: (a, b) => seen.push([a, b]) });
  assert.equal(out.length, n * 521); for (let i = 0; i < n; i++) assert.ok(Math.abs(out[i * 521] - i / 100) < 1e-6, 'order kept at ' + i);
  assert.deepEqual(seen[seen.length - 1], [19, 19]); assert.ok(o.state.tensors.every((d) => d[1] === 96 && d[2] === 64 && d[0] <= YAMNET.batch));
  let stop = false; await assert.rejects(m.scores(patches, n, { onBatch: () => { stop = true; }, isCancelled: () => stop }), (e) => e.code === 'cancelled');
  await m.dispose(); await m.dispose(); assert.equal(o.state.released, 1, 'released exactly once');
  await assert.rejects(m.scores(patches, 1), (e) => e.code === 'runtime');
});
test('cancelling during the download stops it with code "cancelled" and caches nothing', async () => {
  const { spec, env } = setup(); let n = 0; await rejects(loadYamnet({ consent: true, env, spec, isCancelled: () => ++n > 4 }), 'cancelled'); assert.ok(!env.caches.stores.get(spec.cacheName) || !env.caches.stores.get(spec.cacheName).has(spec.modelUrl));
});
test('a cache that throws or does not exist does not break loading (it just means no caching)', async () => {
  const { spec, env } = setup(); env.caches = { async open() { throw new Error('storage disabled'); } }; const m = await loadYamnet({ consent: true, env, spec }); assert.equal(m.info.cached, false); await m.dispose();
  const s2 = setup(); s2.env.caches = null; const m2 = await loadYamnet({ consent: true, env: s2.env, spec: s2.spec }); assert.equal(m2.info.cached, false); await m2.dispose();
});
test('isStored / clearStored work on the cache the page really uses, and clearing removes both files', async () => {
  const caches = fakeCaches(), env = { caches }; assert.equal(await isStored(env), false);
  const c = await caches.open(YAMNET.cacheName); await c.put(YAMNET.modelUrl, new Response(new Uint8Array(3))); await c.put(YAMNET.labelsUrl, new Response('x')); assert.equal(await isStored(env), true);
  await clearStored(env); assert.ok(caches.log.includes('delete-cache ' + YAMNET.cacheName), 'the whole cache was removed'); assert.equal(await isStored(env), false);
});
