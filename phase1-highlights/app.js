/*
  ClipGen AI · Phase 1 · step 1 · automatic highlight detection.

  Pipeline (everything on this device):
    open the video (mounted, never copied) → extract 16 kHz mono audio with FFmpeg.wasm (same call as the speech-caption test)
    → loudness curve → Whisper speech recognition with word timestamps (same recognizer files as the speech-caption test)
    → analyze.js (the backend's tested scoring/selection code, unchanged) → ranked clips → automatic checks → preview.

  The video engine and the recognizer are imported from ../phase0-speech/ and are NOT modified.
  Scores are heuristics (loudness, speech rate, hook/question/emotion cues, sentence boundaries). They are not human judgement.

  Export (step 2): chosen clips are cut from the original video, made 9:16 (720×1280) with the recognized words burned in, using the
  same crop/encoder/caption code as the speech-caption test (see export.js). One clip at a time, a fresh video engine per clip.
*/
import { createEngine } from '../phase0-speech/ffmpeg-engine.js';
import { createRecognizer, MODELS } from '../phase0-speech/speech.js';
import { normalizeWords, syncCheck, rmsDb } from '../phase0-speech/captions.js';
import { analyzeVideo, normalizeSettings } from './analyze.js';
import { loudnessFromPcm } from './loudness.js';
import { sampleVideo, summarize } from './scenes.js';
import { checkClips } from './checks.js';
import { classifyAudio, decideAsr, soundLine } from './audio-class.js';
import { filterTranscript, noSpeechResult } from './speech-gate.js';
import { loadYamnet, isStored as yamnetStored, clearStored as yamnetClear, YAMNET } from './yamnet.js';
import { logMel, patchCount, patchBatch } from './yamnet-frontend.js';
import { analyseScores, mergeSound, groupLine } from './sound-evidence.js';
import { buildDiagnostics, diagSummaryLines, diagDetailText } from './yamnet-diagnostics.js';
import { planChunks, checkpointKey, transcribeChunked } from './asr-chunks.js';
import { MAKE, pickShorts, overallProgress, analysisLength } from './shorts.js';
import { parseYouTubeUrl, resolveSource, reportLine, clockText, TITLE_TEXT } from './youtube.js';
import { classifyFile, sourceSteps, fmtSize, GUIDE, UNREADABLE } from './source.js';
import { resolveLink, describeLink, reportLineUrl } from './providers.js';
import { FETCH_MAX_BYTES } from './download.js';
import { clipWindow, buildClipCaptions, exportArgs, parseProbe, judgeOutput, progressFromLog, safeFileName, runExportQueue, captionVisibility, BAND, VF_BASE, OUT_W, OUT_H } from './export.js';

const VERSION = 'highlights-v9-urlengine';
const CONSENT_KEY = 'clipgen-yamnet-consent';
const FLAG_KEY = 'clipgen-highlights-run';
const CKPT_KEY = 'clipgen-highlights-ckpt';
const RATE = 16000;
const MAX_WINDOW = 600;
const FONT_URL = '../phase0-speech/font/Poppins-Bold.ttf';      // the caption font of the passed speech-caption export

const STEPS = [
  ['env', 'Check this phone', 2],
  ['engine', 'Load the video engine', 10],
  ['source', 'Open your video', 2],
  ['audio', 'Extract the audio', 6],
  ['loud', 'Measure loudness', 2],
  ['sound', 'Check what the sound is', 6],
  ['scenes', 'Look for scene changes', 5],
  ['model', 'Load the speech model', 22],
  ['asr', 'Recognize your speech', 40],
  ['analyze', 'Find and rank highlights', 4],
  ['verify', 'Check the clips', 4]
];
const TOTAL_W = STEPS.reduce((a, s) => a + s[2], 0);

const $ = (s) => document.querySelector(s);
const msg = (e) => { try { return (e && e.message) ? e.message : String(e); } catch (_) { return 'unknown error'; } };
const sec = (ms) => (ms / 1000).toFixed(1) + ' s';
const mb = (b) => (b / 1048576).toFixed(1) + ' MB';
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clock = (s) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');

const st = { yt: null, url: null, urlFile: null, urlInfo: null, fetching: null, engine: null, rec: null, running: false, exporting: false, xEngine: null, urls: [], timer: null, videoDuration: null, videoUrl: null };
let run = null;

/* ---------------- UI ---------------- */
function buildSteps() {
  $('#steps').innerHTML = STEPS.map((s) => '<li id="s_' + s[0] + '"><span class="ic">○</span><span class="t">' + esc(s[1]) + '<div class="d"></div></span></li>').join('');
}
function setStep(id, status, note) {
  const li = $('#s_' + id); if (!li) return;
  li.className = status;
  li.querySelector('.ic').textContent = { run: '●', ok: '✓', warn: '!', fail: '✕' }[status] || '○';
  if (note !== undefined) li.querySelector('.d').textContent = note;
}
function analysisFraction() {
  if (!run) return 0;
  let done = 0;
  for (const s of STEPS) { if (run.steps[s[0]] === 'done') done += s[2]; else if (s[0] === run.current) done += s[2] * clamp(run.frac || 0, 0, 0.98); }
  return clamp(done / TOTAL_W, 0, 1);
}
function paint() {
  if (!run) return;
  $('#pfill').style.width = (analysisFraction() * 100).toFixed(1) + '%';
  $('#plabel').textContent = run.label || '';
  $('#pelapsed').textContent = run.t0 ? sec(performance.now() - run.t0) : '';
  paintMake();
}
/* MAKE SHORTS: one progress bar over "analyse" (first 60 %) and "make the videos" (last 40 %), shown next to the big button */
function makeItems() { return run && run.make && run.exp ? run.make.picked.map((c) => run.exp.items[c.id]).filter(Boolean) : []; }
function paintMake() {
  syncSource();
  const box = $('#mkProg'); if (!box || !run || !run.opts || !run.opts.make) return;
  box.classList.remove('hidden');
  let frac, label;
  const items = makeItems(), n = items.length, done = items.filter((it) => it.state === 'done').length, failed = items.filter((it) => it.state === 'failed').length;
  if (st.running) { frac = overallProgress({ phase: 'analysis', analysisFrac: analysisFraction() }); label = 'Step 1 of 2 · ' + (run.label || 'working …'); }
  else if (run.ok === false) { frac = overallProgress({ phase: 'analysis', analysisFrac: analysisFraction() }); label = run.cancelled ? 'Cancelled before any Short was made.' : 'Stopped before any Short was made. See the message below; tap MAKE SHORTS to try again (finished speech parts are reused).'; }
  else if (!n) { frac = 1; label = 'Finished: no Shorts were made. The reason is shown below.'; }
  else {
    const fr = items.map((it) => (it.state === 'done' ? 1 : it.state === 'working' || it.state === 'queued' ? it.frac || 0 : 0));
    if (st.exporting) {
      frac = overallProgress({ phase: 'export', fracs: fr });
      const w = items.findIndex((it) => it.state === 'working');
      label = 'Step 2 of 2 · ' + (w >= 0 ? (items[w].label || 'making Short ' + (w + 1) + ' of ' + n) : 'making the Shorts …') + ' · ' + done + ' of ' + n + ' ready';
    } else if (run.make.reviewing && !done && !failed) { frac = overallProgress({ phase: 'export', fracs: fr }); label = 'Step 1 of 2 finished. Review the moments below, then tap “Make the Shorts”.'; }
    else if (done === n) { frac = 1; label = 'Done: ' + done + ' of ' + n + ' Short(s) ready. Download or share them below.'; }
    else { frac = overallProgress({ phase: 'export', fracs: fr }); label = done + ' of ' + n + ' Short(s) ready' + (failed ? ', ' + failed + ' failed' : '') + '. Tap “Retry the remaining Shorts” — the finished ones are kept.'; }
  }
  $('#mkFill').style.width = (clamp(frac, 0, 1) * 100).toFixed(1) + '%';
  $('#mkLabel').textContent = label; $('#mkPct').textContent = Math.round(clamp(frac, 0, 1) * 100) + '%';
}
function addLog(line) {
  const el = $('#log'); if (!el) return;
  el.textContent += line + '\n';
  if (el.textContent.length > 60000) el.textContent = el.textContent.slice(-40000);
}
function banner(el, kind, title, body) {
  el.className = 'banner ' + kind;
  el.innerHTML = '<b>' + esc(title) + '</b>' + (body ? esc(body).replace(/\n/g, '<br>') : '');
}
/* Breadcrumbs for crash recovery. If Safari kills the tab no code runs, so everything the NEXT page load needs to explain what happened
   (which step, which speech part, whether the page was in the background) is written down as we go. */
let flag = {};
const writeFlag = () => { try { localStorage.setItem(FLAG_KEY, JSON.stringify(flag)); } catch (_) { /* private mode */ } };
const patchFlag = (o) => { flag = Object.assign({}, flag, o, { t: Date.now() }); writeFlag(); };
const setFlag = (step) => patchFlag({ step });
const clearFlag = () => { flag = {}; try { localStorage.removeItem(FLAG_KEY); } catch (_) { /* ignore */ } };
const readFlag = () => { try { const v = localStorage.getItem(FLAG_KEY); return v ? JSON.parse(v) : null; } catch (_) { return null; } };
/* finished speech parts survive a crash here, so a retry does not start from zero */
const ckptStore = {
  load: () => { try { const v = localStorage.getItem(CKPT_KEY); return v ? JSON.parse(v) : null; } catch (_) { return null; } },
  save: (o) => { localStorage.setItem(CKPT_KEY, JSON.stringify(o)); },
  clear: () => { try { localStorage.removeItem(CKPT_KEY); } catch (_) { /* ignore */ } }
};

/* ---------------- engine helpers ---------------- */
async function runExec(label, args) {
  const lines = [];
  run.collector = lines; run.label = label; run.frac = 0;
  addLog('$ ffmpeg ' + args.join(' '));
  const t0 = performance.now();
  let ret;
  try { ret = await st.engine.exec(args); } finally { run.collector = null; }
  if (run.cancelled) throw new Error('Cancelled');
  return { ret, ms: performance.now() - t0, lines };
}
class ExecError extends Error {
  constructor(label, ret, lines) {
    const tail = (lines || []).filter((l) => l && l.trim()).slice(-6).join('\n');
    super(label + ' — FFmpeg exited with code ' + ret + (tail ? '\n' + tail : ''));
  }
}
async function memSnap(tag) {
  const o = { tag };
  if (!st.engine) { o.note = 'video engine already released'; run.mem.push(o); return; }
  try { const b = await st.engine.memInfo(); if (typeof b === 'number') o.wasmMB = +(b / 1048576).toFixed(0); } catch (_) { /* n/a */ }
  run.mem.push(o);
}
async function doStep(id, fn) {
  if (run.cancelled) throw new Error('Cancelled');
  run.current = id; run.frac = 0; run.stepT0 = performance.now();
  setStep(id, 'run', '');
  setFlag(id);
  try {
    const r = (await fn()) || {};
    run.steps[id] = 'done';
    run.timing[id] = Math.round(performance.now() - run.stepT0);
    setStep(id, r.status === 'warn' ? 'warn' : 'ok', (r.note ? r.note + '\n' : '') + sec(performance.now() - run.stepT0));
    paint();
    return r;
  } catch (e) {
    run.timing[id] = Math.round(performance.now() - run.stepT0);
    setStep(id, 'fail', msg(e));
    const err = e instanceof Error ? e : new Error(msg(e));
    err.step = id;
    throw err;
  }
}

/* ---------------- pipeline steps ---------------- */
function collectEnv() {
  const ua = navigator.userAgent || '';
  const ios = /OS (\d+)[_.](\d+)/.exec(ua);
  return {
    userAgent: ua, iosVersion: ios ? ios[1] + '.' + ios[2] : null, cores: navigator.hardwareConcurrency || null,
    secureContext: !!window.isSecureContext, webassembly: typeof WebAssembly === 'object', worker: typeof Worker === 'function',
    crossOriginIsolated: !!window.crossOriginIsolated, webgpu: !!navigator.gpu, screen: screen.width + 'x' + screen.height + ' @' + (window.devicePixelRatio || 1) + 'x'
  };
}
async function stepEnv() {
  const env = run.rec.env = collectEnv();
  const bad = [];
  if (!env.secureContext) bad.push('This page is not served over HTTPS.');
  if (!env.webassembly) bad.push('WebAssembly is not available.');
  if (!env.worker) bad.push('Web Workers are not available.');
  if (bad.length) throw new Error(bad.join('\n'));
  try { if ('wakeLock' in navigator) run.wake = await navigator.wakeLock.request('screen'); } catch (_) { /* optional */ }
  return { note: (env.iosVersion ? 'iOS ' + env.iosVersion + ' · ' : '') + (env.cores || '?') + ' cores' };
}
async function stepEngine() {
  st.engine = await createEngine({
    onLog: (l) => { addLog(l); if (run && run.collector) run.collector.push(l); },
    onProgress: () => {},
    onStatus: (s) => { if (run) { run.label = s.text; if (typeof s.fraction === 'number') run.frac = s.fraction * 0.8; } }
  });
  await memSnap('after-engine');
  return { note: st.engine.name };
}
async function stepSource() {
  const file = run.opts.file, eng = st.engine;
  run.rec.source = { name: file.name, sizeMB: +(file.size / 1048576).toFixed(1), type: file.type || 'unknown', durationSec: st.videoDuration };
  let how = 'opened without copying';
  try {
    await eng.mkdir('/mnt');
    await eng.mount('/mnt', { blobs: [{ name: 'input_media', data: file }] });
    run.input = '/mnt/input_media';
  } catch (e) {
    addLog('[highlights] WORKERFS mount failed: ' + msg(e));
    if (file.size > 600 * 1048576) throw new Error('Could not open the file without copying it, and it is ' + mb(file.size) + ' — copying would likely crash Safari. Try a smaller clip.');
    await eng.writeFile('input_media', new Uint8Array(await file.arrayBuffer()));
    run.input = 'input_media'; how = 'copied into memory (mount failed: ' + msg(e) + ')';
  }
  run.rec.source.how = how;
  await memSnap('after-source');
  return { note: file.name + ' · ' + mb(file.size) + ' · ' + how };
}
async function stepAudio() {
  const { start, len } = run.opts;
  const r = await runExec('Extracting the audio …', ['-hide_banner', '-ss', String(start), '-i', run.input, '-t', String(len), '-map', '0:a:0', '-vn', '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-y', 'speech.pcm']);
  if (r.ret !== 0) {
    const noAudio = r.lines.some((l) => /matches no streams|does not contain any stream|Stream map/i.test(l));
    throw new ExecError(noAudio ? 'This video has no audio track' : 'Audio extraction failed', r.ret, r.lines);
  }
  const bytes = await st.engine.readFile('speech.pcm');
  try { await st.engine.deleteFile('speech.pcm'); } catch (_) { /* ignore */ }
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength - (bytes.byteLength % 4));
  run.pcm = new Float32Array(buf);
  const seconds = run.pcm.length / RATE;
  if (seconds < 3) throw new Error('Only ' + seconds.toFixed(2) + ' s of audio was found at that start time. Is the video shorter than ' + (start + 3) + ' s?');
  run.dur = seconds;
  const level = rmsDb(run.pcm);
  run.rec.audio = { seconds: +seconds.toFixed(2), rmsDb: level, ms: Math.round(r.ms) };
  await memSnap('after-audio');
  const quiet = level < -55;
  return { status: quiet ? 'warn' : 'ok', note: seconds.toFixed(1) + ' s · level ' + level + ' dBFS' + (quiet ? '\n! almost silent — highlights will not mean much' : '') };
}
async function stepLoud() {
  run.loud = loudnessFromPcm(run.pcm, RATE, 0.25);
  const v = run.loud.rmsDb;
  run.rec.loudness = { windows: v.length, minDb: Math.min.apply(null, v), maxDb: Math.max.apply(null, v) };
  // The video engine is not needed again. Release it NOW so its memory is free before the speech model loads
  // (on a phone, both side by side is the most likely reason Safari closes the tab).
  try { if (st.engine) st.engine.terminate(); } catch (_) { /* ignore */ }
  st.engine = null; run.engineReleased = true; run.rec.engineReleasedBeforeSpeech = true;
  addLog('[highlights] video engine released before speech recognition');
  return { note: v.length + ' windows · ' + run.rec.loudness.minDb + ' to ' + run.rec.loudness.maxDb + ' dB\nvideo engine released to free memory' };
}
/* Sound check. Always: the plain signal measurements (audio-class.js). If you allowed the one-time download: YAMNet too (yamnet*.js, sound-evidence.js).
   The result decides whether speech recognition runs at all (decideAsr): only CREDIBLE speech starts it, doubt skips it, and the
   "Always run speech recognition" box overrides. The sound model is loaded here, used, and released BEFORE the speech model loads. */
async function stepSound() {
  const o = run.opts, T = window.__CLIPGEN_TEST__ || {};
  run.dsp = classifyAudio(run.pcm, RATE);
  let sound = run.dsp;
  run.rec.soundModel = { requested: !!o.useYamnet, used: false };
  if (o.useYamnet) {
    let model = null;
    try {
      run.label = 'Loading the sound model …';
      const loader = T.yamnet && T.yamnet.load ? T.yamnet.load : loadYamnet;
      model = await loader({
        consent: true, isCancelled: () => run.cancelled,
        onStatus: (t) => { if (run.current === 'sound') run.label = t; addLog('[sound-model] ' + t); },
        onProgress: (p) => { if (run.current !== 'sound') return; run.label = 'Downloading the sound model … ' + p.loadedMB.toFixed(1) + (p.totalMB ? ' / ' + p.totalMB.toFixed(1) : '') + ' MB'; if (p.totalMB) run.frac = clamp(p.loadedMB / p.totalMB, 0, 0.98) * 0.7; }
      });
      run.label = 'Listening to the sound …';
      const { mel, frames } = logMel(run.pcm), n = patchCount(frames);
      if (!n) throw new Error('the audio is shorter than one 0.96 s sound-model window');
      const C = model.labels.length, scores = new Float32Array(n * C);
      for (let a = 0; a < n; a += 64) {                                  // 64 patches (≈1.5 MB) at a time: the full set is never built
        const b = Math.min(64, n - a);
        scores.set(await model.scores(patchBatch(mel, frames, a, b), b, { isCancelled: () => run.cancelled }), a * C);
        run.frac = 0.7 + 0.3 * ((a + b) / n);
      }
      const ev = analyseScores({ scores, n, labels: model.labels, duration: run.dur });
      sound = mergeSound(run.dsp, ev);
      run.rec.soundModel = { requested: true, used: true, info: model.info, patches: n, groupCounts: ev.groupCounts, labelProblems: ev.labelProblems };
      // DIAGNOSTICS ONLY (yamnet-diagnostics.js): reads the scores, audio and log-mel; changes nothing and nothing below depends on it.
      // Its own try/catch, so a diagnostics problem can never change or stop the sound check. The long tables go to run.diagText (Copy report only).
      try {
        const d = buildDiagnostics({ scores, n, labels: model.labels, pcm: run.pcm, rate: RATE, mel, frames, groupWindows: ev.windows });
        run.diag = d; run.diagText = diagDetailText(d);
      } catch (e2) { run.diag = { ok: false, error: msg(e2) }; run.diagText = ''; addLog('[sound-model] diagnostics failed (decisions unaffected): ' + msg(e2)); }
    } catch (e) {
      if (run.cancelled) throw e;
      run.rec.soundModel = { requested: true, used: false, failure: { code: e && e.code ? e.code : 'error', message: msg(e) } };
      addLog('[sound-model] FAILED: ' + msg(e));
    } finally {
      if (model) { try { await model.dispose(); } catch (_) { /* ignore */ } run.rec.soundModel.released = true; }
      await memSnap('after-sound-model');
    }
  }
  run.sound = sound;
  const d = run.soundDecision = decideAsr(sound, { force: !!o.forceAsr });
  const k = sound, sm = run.rec.soundModel;
  run.rec.sound = { method: k.method, overall: k.overall, confidence: k.confidence, confidenceValue: k.confidenceValue, shares: k.shares, speechSeconds: k.speechSeconds, speechLikeSeconds: k.speechLikeSeconds, maxSpeechScore: k.maxSpeechScore, features: k.features, evidence: k.evidence, caveat: k.caveat, decision: d, speech: k.speech, groups: k.groups || null, dsp: k.dsp || { method: k.method, overall: k.overall, speech: k.speech } };
  addLog('[sound] ' + k.overall + ' (' + k.confidence + ') · ' + d.reason);
  const modelNote = !o.useYamnet ? '\nSound model not used (you have not allowed the one-time download), so the simple built-in check decided.'
    : sm.used ? '' : '\n! The sound model could not be used (' + (sm.failure && sm.failure.code) + '): ' + (sm.failure && sm.failure.message.split('\n')[0]) + '\nThe simple built-in check decided instead. Tap Find highlights again to retry the download.';
  return { status: d.runAsr && (o.useYamnet ? sm.used : true) ? 'ok' : 'warn', note: soundLine(k, d) + modelNote };
}
async function stepModel() {
  if (run.soundDecision && !run.soundDecision.runAsr) return { status: 'warn', note: 'skipped — not needed: ' + run.soundDecision.reason };
  const spec = MODELS[run.opts.model];
  run.label = 'Loading the speech model …';
  run.makeRec = () => (st.rec = createRecognizer({
    model: run.opts.model, language: 'auto',
    onStatus: (t) => { if (run.current === 'model') run.label = t; addLog('[speech] ' + t); },
    onProgress: (p) => { if (run.current !== 'model') return; run.label = 'Downloading the speech model … ' + p.loadedMB.toFixed(0) + (p.totalMB ? ' / ' + p.totalMB.toFixed(0) : '') + ' MB'; if (p.totalMB) run.frac = clamp(p.loadedMB / p.totalMB, 0, 0.98); }
  }));
  run.makeRec();
  const r = await st.rec.init();
  run.rec.model = { id: spec.id, lib: r.lib };
  await memSnap('after-model');
  return { note: spec.id + ' · ' + r.lib };
}
async function stepAsr() {
  if (run.soundDecision && !run.soundDecision.runAsr) {
    run.words = []; run.raw = null; run.rec.asrSkipped = { reason: run.soundDecision.reason };
    return { status: 'warn', note: 'skipped — no credible speech, so nothing could be invented.\nYou can force it on with “Always run speech recognition”.' };
  }
  // Recognize in parts of ~20 s (cut at pauses), one after another. Each finished part is saved, the speech engine is rebuilt
  // every 4 parts to return its memory, and a retry after a crash continues from the saved parts.
  const o = run.opts;
  const plan = run.plan = planChunks(run.loud, run.dur);
  const key = checkpointKey(o.file, o.start, o.len, o.model, plan);
  patchFlag({ chunk: { k: 0, n: plan.length } });
  const first = st.rec; let firstUsed = false;
  const makeRecognizer = () => {
    if (!firstUsed) { firstUsed = true; return { init: async () => {}, recognize: (a) => first.recognize(a), dispose: () => first.dispose() }; }   // already loaded in the previous step
    return run.makeRec();
  };
  let r;
  try {
    r = await transcribeChunked({
      pcm: run.pcm, rate: RATE, plan, makeRecognizer, key, store: ckptStore, recycleEvery: 4, isCancelled: () => run.cancelled,
      onPart: (p) => {
        run.frac = p.k / p.n;
        run.label = 'Recognizing speech: part ' + (p.k + 1) + ' of ' + p.n + ' (' + Math.round(p.s) + '–' + Math.round(p.e) + ' s)' + (p.resumed ? ' — reusing saved result' : '');
        patchFlag({ chunk: { k: p.k, n: p.n } });
        addLog('[speech] ' + run.label);
      }
    });
  } catch (e) {
    if (run.cancelled) throw e;
    const done = e.partsDone || 0, total = e.partsTotal || plan.length;
    run.rec.asrFailure = { failedPart: e.failedPart, partsDone: done, partsTotal: total };
    const hint = done > 0
      ? '\nNothing is lost: ' + done + ' of ' + total + ' speech parts were saved. Choose the same video again, keep the same settings and tap Find highlights to continue from part ' + (done + 1) + '.'
      : '\nTap Find highlights to try again. If it keeps stopping, pick “English · fast” as the speech model, close other apps and tabs, and keep Safari open on this page.';
    const err = new Error(msg(e) + hint); err.step = 'asr'; throw err;
  }
  run.raw = r;
  // Whisper writes sound tags (split over several word chunks) and stock phrases over non-speech sound: remove them BEFORE the words are built
  const gate = run.gate = filterTranscript(r.chunks, run.sound);
  run.rec.gate = { before: gate.before, after: gate.after, tags: gate.removed.tags, stock: gate.removed.stock, claims: gate.claims, lines: gate.lines };
  gate.lines.forEach((l) => addLog('[gate] ' + l));
  // raw recogniser output is kept for the report, apart from the transcript that is trusted and used for scoring
  const forcedOver = !!(run.soundDecision && run.soundDecision.forced && run.sound && run.sound.speech && run.sound.speech.verdict !== 'credible');
  run.rec.raw = { chunks: (r.chunks || []).length, text: (r.chunks || []).map((c) => String((c && c.text) || '').trim()).join(' ').replace(/\s+/g, ' ').slice(0, 1500), trust: forcedOver ? 'forced-unverified' : 'trusted-after-gate' };
  run.words = normalizeWords(gate.chunks, run.dur);
  run.rec.asr = { timing: r.timing || 'word', ms: Math.round(r.ms), lib: (st.rec && run.rec.model && run.rec.model.lib) || null, rawChunks: (r.chunks || []).length, words: run.words.length, parts: r.parts.length, resumedParts: r.resumed, recycles: r.recycles, plan: plan.map((p) => p.s + '-' + p.e), partMs: r.parts.map((p) => Math.round(p.ms)) };
  await memSnap('after-asr');
  const rtf = r.ms ? (run.dur * 1000) / r.ms : 0;
  const partsNote = r.parts.length + ' part(s)' + (r.resumed ? ', ' + r.resumed + ' reused from the saved run' : '') + (r.recycles ? ', speech engine rebuilt ' + r.recycles + '×' : '');
  if (run.words.length < 5) {
    // not fatal: analyze.js falls back to audio-only scoring and the page says so
    return { status: 'warn', note: '! only ' + run.words.length + ' word(s) recognized — highlights will use loudness only (no transcript)\n' + partsNote };
  }
  const approx = r.timing === 'phrase';
  return { status: approx ? 'warn' : 'ok', note: (approx ? '! word times are estimated from phrase times\n' : '') + run.words.length + ' words · ' + partsNote + ' · ' + sec(r.ms) + ' of recognition' + (rtf ? ' (' + rtf.toFixed(2) + '× real-time)' : '') + '\n“' + run.words.slice(0, 18).map((x) => x.w).join(' ') + (run.words.length > 18 ? ' …' : '') + '”' };
}
/* Scene detection from the real picture (scenes.js): a few small frames, strict limits, never fatal. The result says exactly what happened. */
async function stepScenes() {
  const o = run.opts, T = window.__CLIPGEN_TEST__ || {};
  if (!o.useScenes) {
    run.scene = summarize('skipped', { reason: 'you turned it off' });
    run.rec.scene = { status: run.scene.status, ran: false };
    return { status: 'warn', note: 'skipped — you turned it off. The picture is not used.' };
  }
  const url = URL.createObjectURL(o.file);
  try {
    run.scene = await sampleVideo({
      url, start: o.start, duration: run.dur, limits: T.sceneLimits,
      onProgress: (f, t) => { run.frac = f; run.label = t; }, isCancelled: () => run.cancelled
    }, T.sceneEnv);
  } finally { try { URL.revokeObjectURL(url); } catch (_) { /* ignore */ } }
  if (run.cancelled) throw new Error('Cancelled');
  const sc = run.scene;
  run.rec.scene = { status: sc.status, ran: sc.ran, samples: sc.samples, planned: sc.planned, stepSec: sc.stepSec, coveredSec: sc.coveredSec, cuts: sc.cuts, shifts: sc.shifts, activityStats: sc.activityStats, ms: sc.ms, reason: sc.reason };
  addLog('[scenes] ' + sc.text);
  return { status: sc.status === 'ok' ? 'ok' : 'warn', note: (sc.status === 'ok' ? '' : '! ') + sc.text };
}
async function stepAnalyze() {
  const o = run.opts;
  const settings = normalizeSettings({ numClips: o.numClips, minDuration: o.minLen, maxDuration: o.maxLen, intensity: o.intensity, platform: 'custom' }, run.dur);
  run.settings = settings;
  // Scene cuts are passed only if scene detection really ran. The settings are used exactly as chosen: nothing is relaxed to reach the requested count.
  const cuts = run.scene && run.scene.ran ? run.scene.cuts : [];
  const visual = run.scene && run.scene.ran ? run.scene : null;     // picture activity is used only if the picture was really read
  // No speech to build on and the sound is silence / steady ambient noise: nothing is listed (a "loudness-only guess" from wind or room tone would mean nothing)
  const noSpeech = run.words.length < 5 && run.sound && ((run.soundDecision && !run.soundDecision.runAsr) || run.sound.overall === 'silence' || run.sound.overall === 'ambient');
  const res = noSpeech
    ? noSpeechResult({ sound: run.sound, decision: run.soundDecision, scenes: cuts.length, gate: run.gate, asrRan: !!run.rec.asr })
    : analyzeVideo({ words: run.words, loudness: run.loud, scenes: cuts, visual, duration: run.dur, settings, asr: run.rec.model ? { model: run.rec.model.id } : null });
  const want = o.numClips;
  run.analysis = res;
  run.clips = res.clips;                                  // strong highlights (or, with no transcript, loudness-only guesses)
  run.coherent = res.coherent || [];                      // best coherent segments (fallback when nothing is strong), kept apart and labelled
  // a weaker candidate lying on top of a coherent segment is the same passage with fewer checks passed: only the vetted segment is listed
  run.weak = (res.weak || []).filter((w) => !run.coherent.some((g) => Math.min(g.end, w.end) > Math.max(g.start, w.start)));
  run.all = res.clips.concat(run.weak, run.coherent);
  run.shortfall = res.clips.length < want ? { found: res.clips.length, weak: run.weak.length, asked: want } : null;
  run.rec.analysis = { weakClips: run.weak.length, coherentSegments: run.coherent.length, asked: want, mode: res.mode, clips: res.clips.length, tier: res.clips[0] ? res.clips[0].tier : null, stats: res.stats, settings: run.settings, scenesPassed: cuts.length, pictureActivityUsed: !!(res.stats.evidence && res.stats.evidence.visual && res.stats.evidence.visual.used) };
  if (!res.clips.length) return { status: 'warn', note: '! no strong highlights found' + (run.weak.length ? ' (' + run.weak.length + ' weaker candidate(s) listed separately)' : '') + (run.coherent.length ? '\n' + run.coherent.length + ' best coherent segment(s) listed separately (not highlights)' : res.stats.coherentWhy && res.stats.coherentWhy.length ? '\nno coherent segment either: ' + res.stats.coherentWhy[0] : '') + '\n' + ((res.stats.why && res.stats.why[0]) || res.stats.note || '') };
  const loudOnly = res.mode !== 'transcript';
  const notes = [res.clips.length + (loudOnly ? ' loudness-only guess(es)' : ' strong clip(s)') + (run.weak.length ? ' + ' + run.weak.length + ' weaker' : '') + ' · mode: ' + (loudOnly ? 'loudness only (no usable transcript)' : 'speech + loudness' + (cuts.length ? ' + scene cuts' : '') + (res.stats.evidence && res.stats.evidence.visual && res.stats.evidence.visual.used ? ' + picture activity' : ''))];
  if (run.shortfall) notes.push('only ' + res.clips.length + ' of ' + want + ' met the quality bar; the list was not padded');
  return { status: loudOnly ? 'warn' : 'ok', note: notes.join('\n') };
}
async function stepVerify() {
  const chk = run.check = checkClips(run.all, run.words, run.dur);
  run.sync = syncCheck(run.pcm, RATE, run.words);
  run.rec.checks = { clipChecks: chk, sync: run.sync };
  const notes = [];
  notes.push(chk.ok ? '✓ all clips in range, no overlaps, cut between words, text matches' : '✕ ' + chk.problems.slice(0, 3).join('; '));
  if (run.sync.onSpeech !== null) notes.push(Math.round(run.sync.onSpeech * 100) + '% of recognized words sit on audible sound');
  return { status: chk.ok ? 'ok' : 'warn', note: notes.join('\n') };
}

/* ---------------- results ---------------- */
function drawWave() {
  const cv = $('#wave'); if (!cv || !run.loud) return;
  const ctx = cv.getContext('2d'), W = cv.width, H = cv.height, v = run.loud.rmsDb, n = v.length;
  ctx.clearRect(0, 0, W, H);
  const lo = -70, hi = Math.max(-10, Math.max.apply(null, v));
  const cols = ['#8b7bff', '#2fd4f0', '#38d39f', '#ffc857', '#ff8fb1', '#9ad0ff'];
  run.all.forEach((c, k) => { ctx.fillStyle = cols[k % cols.length] + '44'; ctx.fillRect((c.start / run.dur) * W, 0, ((c.end - c.start) / run.dur) * W, H); });
  ctx.fillStyle = '#c9cfe6';
  for (let x = 0; x < W; x++) {
    const a = Math.floor((x / W) * n), b = Math.max(a + 1, Math.floor(((x + 1) / W) * n));
    let m = -120; for (let i = a; i < b && i < n; i++) if (v[i] > m) m = v[i];
    const h = clamp((m - lo) / (hi - lo), 0, 1) * (H - 4);
    ctx.fillRect(x, H - h, 1, h);
  }
}
function renderClips(only) {
  const cols = ['#8b7bff', '#2fd4f0', '#38d39f', '#ffc857', '#ff8fb1', '#9ad0ff'];
  const loudOnly = run.analysis && run.analysis.mode !== 'transcript';
  const heads = {
    strong: '<h3>Strong highlights</h3><p class="note">Each has real evidence (wording, delivery or scene changes), starts and ends on a full sentence and a pause, and is a focused moment.' + (run.shortfall ? ' <b>You asked for ' + run.shortfall.asked + '; only ' + run.shortfall.found + ' met this bar.</b> The list was not padded with weaker clips.' : '') + '</p>',
    'loudness-only': '<h3>Loudness-only guesses</h3><p class="note">There is no usable transcript, so these are only the parts with sound activity. Nothing is known about what is said or shown. They are guesses, not highlights.</p>',
    coherent: '<h3>Best coherent segments</h3><p class="note"><b>These are not highlights.</b> Nothing in this video is unusually emotional, surprising or emphatic, so no strong highlight was found. These are the passages that are most complete and self-contained, chosen from the transcript only (whole sentences, one thread, something actually told or described, no intro or sign-off). Loudness and picture were not used as evidence. Each shows its confidence and why it was picked. Check the words and preview before posting.</p>',
    weak: '<h3>Weaker candidates (not recommended)</h3><p class="note">Some evidence, but each failed a quality check (see its ⚠ notes). They are listed only so you can judge for yourself, and are not ticked for export.</p>'
  };
  let lastTier = null;
  const mk = !!only, mkHead = run.make && run.make.source === 'coherent' ? 'Your Shorts (best coherent segments, not highlights)' : 'Your Shorts';
  $('#clips').innerHTML = run.all.map((c, k) => {
    if (mk && !only.has(k)) return '';
    const head = mk ? (lastTier === null ? '<h3>' + mkHead + '</h3><p class="note">' + esc((run.make.notes || []).join(' ')) + (run.opts.review ? ' Untick a moment to leave it out.' : '') + ' “Preview” plays the moment from your video; the finished vertical video appears under it.</p>' : '') : (c.tier !== lastTier ? heads[c.tier] || '' : ''); lastTier = c.tier;
    const weak = c.tier === 'weak', coh = c.tier === 'coherent';
    return head +
    '<div class="clip' + (weak ? ' weakclip' : '') + (coh ? ' cohclip' : '') + '" style="border-left:4px solid ' + (weak ? '#7a809a' : cols[k % cols.length]) + '">' +
      '<label class="pick"><input type="checkbox" id="pick_' + k + '" data-pick="' + k + '"' + (weak ? '' : ' checked') + '> Export this clip</label>' +
      '<div class="top"><span class="ti">#' + c.rank + (weak ? ' (weaker) ' : coh ? ' (segment) ' : loudOnly ? ' (guess) ' : ' ') + '· ' + esc(c.title) + '</span><span class="sc">' + (coh ? (c.confidence === 'medium' ? 'Medium' : 'Low') + ' confidence' : Math.round(c.score)) + '</span></div>' +
      '<div class="note" style="margin:0">' + clock(c.start + run.opts.start) + ' – ' + clock(c.end + run.opts.start) + ' in your video (' + (c.start + run.opts.start).toFixed(1) + '–' + (c.end + run.opts.start).toFixed(1) + ' s) · ' + c.duration.toFixed(1) + ' s · ' + (coh ? 'confidence is a rough guide, not a judgement' + (c.confidenceWhy && c.confidenceWhy.length ? ' (' + esc(c.confidenceWhy.join('; ')) + ')' : '') : 'score is a heuristic, not a judgement') + '</div>' +
      '<div>' + c.categories.map((t) => '<span class="tag">' + esc(t) + '</span>').join('') + '</div>' +
      '<ul>' + c.reasons.map((r) => '<li>' + esc(r) + '</li>').join('') + '</ul>' +
      (c.caveats && c.caveats.length ? '<ul class="warnl">' + c.caveats.map((r) => '<li>⚠ ' + esc(r) + '</li>').join('') + '</ul>' : '') +
      (c.transcript ? '<div class="tx">“' + esc(c.transcript) + '”</div>' : '<div class="note">No transcript for this clip (loudness only).</div>') +
      '<button class="btn small" data-play="' + k + '">▶ Preview</button>' +
      '<div class="xstat" id="x_' + k + '"></div>' +
    '</div>';
  }).join('');
  document.querySelectorAll('[data-play]').forEach((b) => b.addEventListener('click', () => playClip(Number(b.dataset.play))));
  document.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('change', syncExportUi));
  initExport();
}
let stopAt = null;
function playClip(k) {
  const c = run.all[k]; if (!c) return;
  const vid = $('#vid');
  if (!st.videoUrl) { st.videoUrl = URL.createObjectURL(run.opts.file); st.urls.push(st.videoUrl); }
  const t0 = run.opts.start + c.start; stopAt = run.opts.start + c.end;
  const go = () => { try { vid.currentTime = t0; } catch (_) { /* ignore */ } vid.play().catch(() => {}); };
  vid.classList.remove('hidden');
  if (vid.getAttribute('src') !== st.videoUrl) { vid.src = st.videoUrl; vid.addEventListener('loadedmetadata', go, { once: true }); vid.load(); } else go();
  vid.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
function sceneLine() { return run.scene ? 'Scene detection ' + run.scene.text + '.' : 'Scene detection did not run.'; }
function verdictFor(ok, err) {
  if (!ok) return { kind: 'bad', title: 'NOT FINISHED', body: err || 'The run did not finish.' };
  const why = (run.analysis.stats.why || []).slice();
  if (!run.clips.length && run.coherent && run.coherent.length) {
    const n = run.coherent.length, low = run.coherent.filter((c) => c.confidence !== 'medium').length;
    return { kind: 'warn', title: 'No strong highlights — ' + n + ' best coherent segment' + (n === 1 ? '' : 's') + ' found', body: 'No passage here is unusually emotional, surprising or emphatic, so nothing is called a highlight. The segment' + (n === 1 ? ' below is' : 's below are') + ' the most complete, self-contained passage' + (n === 1 ? '' : 's') + ' from the transcript (confidence: ' + (low === n ? 'low' : low ? 'mixed' : 'medium') + ').\n' + why.join('\n') + '\n' + sceneLine() + '\nThese are not guaranteed to do well. Preview each one and check the words.' };
  }
  if (!run.clips.length) {
    return { kind: 'bad', title: 'No strong highlights found', body: (run.sound ? soundLine(run.sound, run.soundDecision) + '\n' : '') + (run.gate && run.gate.lines.length ? run.gate.lines.join('\n') + '\n' : '') + why.join('\n') + '\n' + sceneLine() + (run.weak.length ? '\n' + run.weak.length + ' weaker candidate(s) are listed below. They failed a quality check, so treat them as maybes, not highlights.' : run.analysis.mode === 'no-speech' ? '' : '\nNothing is listed because forcing weak clips would not help you. Try a longer part of the video, or a video with more varied speech.') + ((run.analysis.stats.coherentWhy || []).length ? '\nNo coherent segment either: ' + run.analysis.stats.coherentWhy.join(' ') : '') };
  }
  const issues = [];
  if (!run.check.ok) issues.push('Some automatic checks failed: ' + run.check.problems.slice(0, 3).join('; '));
  if (run.analysis.mode !== 'transcript') issues.push('No usable transcript, so these are loudness-only guesses. Nothing is known about what is said.');
  if (run.analysis.mode !== 'transcript' && run.sound && (run.sound.overall === 'music' || run.sound.overall === 'unclear')) issues.push(soundLine(run.sound, run.soundDecision) + ' Loudness peaks in ' + (run.sound.overall === 'music' ? 'music' : 'sound like this') + ' are not highlights, so treat these guesses with extra suspicion.');
  if (run.gate && run.gate.lines.length) issues.push(run.gate.lines.join(' '));
  if (run.shortfall) issues.push('You asked for ' + run.shortfall.asked + '; only ' + run.shortfall.found + ' met the quality bar, so the list was not padded.' + (run.weak.length ? ' ' + run.weak.length + ' weaker candidate(s) are listed separately.' : ''));
  const warned = run.clips.filter((c) => c.caveats && c.caveats.length).length;
  if (warned) issues.push(warned + ' of the clips carry a ⚠ warning — see the cards.');
  if (run.sync && run.sync.onSpeech !== null && run.sync.onSpeech < 0.6) issues.push('Only ' + Math.round(run.sync.onSpeech * 100) + '% of word times line up with audible sound.');
  issues.push(sceneLine());
  const loudOnly = run.analysis.mode !== 'transcript';
  const title = run.clips.length + (loudOnly ? ' loudness-only guess(es)' : ' strong highlight(s)') + ' found';
  return { kind: loudOnly || run.shortfall || warned || !run.check.ok ? 'warn' : 'ok', title, body: issues.join('\n') + '\nScores are heuristics. Preview each clip and judge it yourself.' };
}
function showResult(ok, errMsg) {
  $('#resultCard').classList.remove('hidden');
  const v = verdictFor(ok, errMsg);
  banner($('#verdict'), v.kind, v.title, v.body);
  $('#vid').classList.add('hidden');
  $('#resultTitle').textContent = run.opts.make ? '3 · Your Shorts' : '3 · Highlights';
  if (ok && run.opts.make) pickMake(); else run.make = null;
  if (ok && run.all.length) { drawWave(); renderClips(run.make && run.make.only); $('#wave').classList.remove('hidden'); }
  else { $('#clips').innerHTML = ''; $('#wave').classList.add('hidden'); $('#exportBar').classList.add('hidden'); $('#exportCheck').classList.add('hidden'); }
  const m = [];
  const row = (k, val) => m.push('<tr><td>' + esc(k) + '</td><td>' + esc(val) + '</td></tr>');
  if (run.rec.soundModel && run.rec.soundModel.requested) row('Sound model', run.rec.soundModel.used ? 'YAMNet · ' + (run.rec.soundModel.info.fromCache ? 'stored copy' : run.rec.soundModel.info.downloadedMB + ' MB downloaded') : 'failed (' + (run.rec.soundModel.failure && run.rec.soundModel.failure.code) + ') — simple check used');
  if (run.sound) row('Sound check', run.sound.overall + ' · ' + run.sound.confidence + ' confidence' + (run.soundDecision && !run.soundDecision.runAsr ? ' · speech recognition skipped' : ''));
  if (run.rec.model) row('Speech model', run.rec.model.id + ' · ' + run.rec.model.lib);
  if (run.rec.asr) row('Recognition', run.rec.asr.words + ' words · ' + sec(run.rec.asr.ms) + ' · ' + ((run.dur * 1000) / run.rec.asr.ms).toFixed(2) + '× real-time');
  row('Scene detection', run.scene ? run.scene.text : 'not run (stopped before this step)');
  if (run.rec.analysis) row('Analysis mode', run.rec.analysis.mode + ' · ' + run.rec.analysis.stats.candidates + ' candidates');
  if (run.sync && run.sync.onSpeech !== null) row('Words on audible sound', Math.round(run.sync.onSpeech * 100) + '%');
  const last = run.mem[run.mem.length - 1];
  row('Video-engine memory', last && last.wasmMB ? last.wasmMB + ' MB' : 'not measurable');
  row('Total time', sec(performance.now() - run.t0));
  $('#metrics').innerHTML = m.join('');
  buildReport(ok, errMsg);
}
function buildReport(ok, errMsg) {
  const r = run.rec, L = [];
  L.push('ClipGen AI highlights report · ' + VERSION);
  L.push('When: ' + new Date().toISOString() + ' · model: ' + run.opts.model + ' · start ' + run.opts.start + ' s · analysed ' + run.opts.len + ' s · clips ' + run.opts.numClips + ' · length ' + run.opts.minLen + '–' + run.opts.maxLen + ' s · ' + run.opts.intensity);
  if (run.opts.make) L.push('MODE: MAKE SHORTS · wanted ' + run.opts.numClips + ' · review before making: ' + (run.opts.review ? 'yes' : 'no') + ' · only strong highlights (or, if there are none, vetted coherent segments) are made; weaker candidates and loudness-only guesses never');
  L.push('VERDICT: ' + (ok ? verdictFor(true).title : 'NOT FINISHED — ' + (errMsg || '').split('\n')[0]));
  if (r.env) L.push('DEVICE: ' + (r.env.iosVersion ? 'iOS ' + r.env.iosVersion : 'non-iOS') + ' · cores ' + r.env.cores + ' · screen ' + r.env.screen);
  { const ul = reportLineUrl(run.urlInfo); if (ul) L.push(ul); }
  { const yl = reportLine(run.yt, run.opts && run.opts.file && run.opts.file.name); if (yl) L.push(yl); }
  if (r.source) L.push('SOURCE: ' + r.source.name + ' · ' + r.source.sizeMB + ' MB · duration ' + r.source.durationSec + ' s · ' + r.source.how);
  if (r.audio) L.push('AUDIO: ' + r.audio.seconds + ' s · level ' + r.audio.rmsDb + ' dBFS · extracted in ' + sec(r.audio.ms));
  if (r.loudness) L.push('LOUDNESS: ' + JSON.stringify(r.loudness));
  if (r.sound) {
    L.push('SOUND CHECK: ' + r.sound.overall + ' · ' + r.sound.confidence + ' confidence (' + r.sound.confidenceValue + ') · method ' + r.sound.method + ' · shares ' + JSON.stringify(r.sound.shares) + ' · speech seconds ' + r.sound.speechSeconds + ' (speech-like ' + r.sound.speechLikeSeconds + ', best score ' + r.sound.maxSpeechScore + ')');
    L.push('SOUND EVIDENCE: ' + r.sound.evidence.join(' ') + ' · medians ' + JSON.stringify(r.sound.features));
    L.push('SOUND CAVEAT: ' + r.sound.caveat);
    const sm = r.soundModel || {}, sp = r.sound.speech || {};
    L.push('SOUND MODEL: ' + (!sm.requested ? 'NOT USED — you have not allowed the one-time download (the simple built-in check decided)' : sm.used ? 'YAMNet used · ' + (sm.info.fromCache ? 'from this browser\'s stored copy' : 'downloaded ' + sm.info.downloadedMB + ' MB (stored: ' + (sm.info.cached ? 'yes' : 'no') + ')') + ' · runtime onnxruntime-web ' + sm.info.ort + ' (wasm, 1 thread) · input “' + sm.info.inputName + '” output “' + sm.info.outputName + '” · ' + sm.patches + ' windows · load ' + (sm.info.ms.total || 0) + ' ms · released afterwards: ' + (sm.released ? 'yes' : 'no') + ' · matched class names ' + JSON.stringify(sm.groupCounts) : 'REQUESTED BUT FAILED (' + (sm.failure && sm.failure.code) + '): ' + (sm.failure && sm.failure.message) + ' — the simple built-in check decided instead'));
    L.push('SPEECH EVIDENCE: verdict ' + (sp.verdict || 'n/a') + ' (' + (sp.method || r.sound.method) + ') · CREDIBLE speech ' + (sp.credibleSeconds === undefined ? 'n/a' : sp.credibleSeconds + ' s') + (sp.runs && sp.runs.length ? ' in ' + sp.runs.map((x) => x.s + '–' + x.e + ' s').slice(0, 8).join(', ') : '') + ' · speech-LIKE by the signal check ' + (r.sound.dsp && r.sound.dsp.speechLikeSeconds !== undefined ? r.sound.dsp.speechLikeSeconds : r.sound.speechLikeSeconds) + ' s (rhythm/pitch only — not proof of speech) · ' + (sp.reason || ''));
    if (r.sound.groups) L.push('OTHER SOUNDS (YAMNet, reported separately, never used as speech evidence): ' + ['animal', 'environment', 'movement', 'music', 'otherVoice'].map((g) => groupLine(g, r.sound.groups[g])).join(' · '));
    if (sm.requested && sm.used) L.push(...diagSummaryLines(run.diag));
    L.push('SPEECH RECOGNITION: ' + (r.sound.decision.runAsr ? 'ran' : 'SKIPPED') + ' · ' + r.sound.decision.reason + (run.opts.forceAsr ? ' · forced on by the user' : ''));
  }
  if (r.gate) {
    L.push('SPEECH GATE: ' + r.gate.before + ' recognised chunk(s) → ' + r.gate.after + ' kept · sound tags removed ' + r.gate.tags.length + (r.gate.tags.length ? ' [' + r.gate.tags.map((t) => t.text).join(' | ') + ']' : '') + ' · stock phrases removed ' + r.gate.stock.length + (r.gate.stock.length ? ' [' + r.gate.stock.map((t) => t.text + ' (speech score ' + t.speechScore + ')').join(' | ') + ']' : ''));
    if (r.gate.claims.musicTags) L.push('RECOGNISER CLAIMED MUSIC ' + r.gate.claims.musicTags + '× — UNVERIFIED (not used). The sound check says: ' + (r.sound ? r.sound.overall : 'not run') + '.');
  }
  if (r.asr) L.push('ASR: timing=' + r.asr.timing + ' · ' + r.asr.words + ' words in ' + sec(r.asr.ms) + ' · ' + r.model.id + ' · ' + r.asr.lib);
  if (r.asr) L.push('ASR PARTS: ' + r.asr.parts + ' (reused ' + r.asr.resumedParts + ', engine rebuilt ' + r.asr.recycles + '×) · plan ' + r.asr.plan.join(' ') + ' · ms per part ' + r.asr.partMs.join(','));
  if (r.asrFailure) L.push('ASR FAILURE: stopped in part ' + (r.asrFailure.failedPart + 1) + ' of ' + r.asrFailure.partsTotal + ' · parts saved ' + r.asrFailure.partsDone);
  L.push('VIDEO ENGINE RELEASED BEFORE SPEECH: ' + (r.engineReleasedBeforeSpeech ? 'yes' : 'no') + ' · page in background during run: ' + (flag.hiddenCount || 0) + '× / ' + Math.round((flag.hiddenMs || 0) / 1000) + ' s');
  if (r.raw) L.push('RAW RECOGNISER OUTPUT (NOT TRUSTED — exactly what the speech model wrote, before any filtering; ' + r.raw.chunks + ' chunk(s)): “' + r.raw.text + '”');
  if (run.words && run.words.length) L.push((r.raw && r.raw.trust === 'forced-unverified' ? 'UNVERIFIED TRANSCRIPT (speech recognition was forced over audio the sound check did not find credible speech; treat as possibly invented): ' : 'TRUSTED TRANSCRIPT (after the gate; this is what scoring used): ') + run.words.map((x) => x.w).join(' ').slice(0, 1200));
  else if (r.raw) L.push('TRUSTED TRANSCRIPT: none — nothing the recogniser wrote survived the gate, so nothing was used for scoring.');
  if (r.analysis) L.push('ANALYSIS: mode=' + r.analysis.mode + ' strong/loudness-only=' + r.analysis.clips + ' weaker=' + r.analysis.weakClips + ' asked=' + r.analysis.asked + ' scene cuts passed to scoring=' + r.analysis.scenesPassed + ' stats=' + JSON.stringify(r.analysis.stats));
  if (r.analysis && r.analysis.stats.evidence) L.push('EVIDENCE: ' + JSON.stringify(r.analysis.stats.evidence));
  if (run.analysis && run.analysis.stats.why && run.analysis.stats.why.length) L.push('WHY NO STRONG HIGHLIGHT: ' + run.analysis.stats.why.join(' | '));
  L.push('SCENE DETECTION: ' + (run.scene ? run.scene.text : 'did not run (the run stopped before this step)') + (run.scene && run.scene.ran ? ' · step ' + run.scene.stepSec + ' s · ' + run.scene.ms + ' ms · cuts at ' + (run.scene.cuts.length ? run.scene.cuts.slice(0, 40).join(', ') + ' s' : 'none') + ' · gradual changes at ' + (run.scene.shifts.length ? run.scene.shifts.slice(0, 40).join(', ') + ' s' : 'none') : '') + '; it measures pixel change only (cuts, gradual changes, how much of the picture changes over time); it does not recognise or understand what is shown. Per-word recognizer confidence: not provided by this recognizer (none is invented).');
  if (run.analysis && run.analysis.stats.coherent) L.push('COHERENT SEGMENTS (fallback, not highlights): ' + JSON.stringify(run.analysis.stats.coherent) + (run.analysis.stats.coherentWhy ? ' WHY NONE: ' + run.analysis.stats.coherentWhy.join(' | ') : ''));
  if (run.shortfall) L.push('SHORTFALL: asked ' + run.shortfall.asked + ', ' + run.shortfall.found + ' met the quality bar, ' + run.shortfall.weak + ' weaker candidate(s) listed separately; the list was not padded');
  if (run.all) for (const c of run.all) L.push((c.tier === 'weak' ? 'WEAKER CLIP #' : c.tier === 'coherent' ? 'COHERENT SEGMENT (' + c.confidence + ' confidence) #' : c.tier === 'loudness-only' ? 'LOUDNESS-ONLY GUESS #' : 'STRONG CLIP #') + c.rank + ' ' + c.start.toFixed(1) + '–' + c.end.toFixed(1) + ' s (video ' + clock(c.start + run.opts.start) + '–' + clock(c.end + run.opts.start) + ') score ' + c.score + (c.confidenceWhy && c.confidenceWhy.length ? ' confidence-because: ' + c.confidenceWhy.join('; ') : '') + ' [' + c.categories.join(', ') + '] FULL TEXT: “' + (c.transcript || '') + '” reasons: ' + c.reasons.join(' | ') + (c.caveats && c.caveats.length ? ' CAVEATS: ' + c.caveats.join(' | ') : '') + ' reliability=' + (c.signals.reliability !== undefined ? c.signals.reliability : 'n/a'));
  if (run.make) {
    const mk = run.make;
    L.push('SHORTS SELECTION: source ' + mk.source + ' · picked ' + mk.picked.length + ' of ' + mk.want + ' wanted [' + mk.picked.map((c) => c.id + ' #' + c.rank + ' ' + c.start.toFixed(1) + '–' + c.end.toFixed(1) + ' s').join(', ') + ']' + (mk.notes.length ? ' · ' + mk.notes.join(' ') : ''));
    const its = makeItems(); if (its.length) L.push('SHORTS RESULT: ' + its.filter((it) => it.state === 'done').length + ' of ' + its.length + ' made · failed ' + its.filter((it) => it.state === 'failed').length + ' · share-all: ' + ((run.exp && run.exp.shareAll) || 'not used'));
  }
  if (run.exp) {
    const rows = run.all.map((c) => [c, run.exp.items[c.id]]).filter(([, it]) => it.state !== 'idle');
    if (rows.length) {
      const f = run.exp.finished;
      L.push('EXPORT: ' + rows.length + ' clip(s) tried' + (f ? ' · done ' + f.done + ' · failed ' + f.failed + ' · cancelled ' + f.cancelled + ' · not tried ' + f.skipped + ' · ' + sec(f.ms) : ' · still running') + ' · one clip at a time, a fresh video engine per clip, source mounted not copied');
      for (const [c, it] of rows) {
        let t = 'EXPORT CLIP #' + c.rank + ' ' + it.state.toUpperCase();
        if (it.state === 'done') t += ' · source ' + it.win.absStart + '–' + it.win.absEnd + ' s (' + clock(it.win.absStart) + '–' + clock(it.win.absEnd) + ') · ' + it.info.width + '×' + it.info.height + ' ' + it.info.vcodec + '/' + it.info.acodec + ' · ' + it.info.duration.toFixed(2) + ' s · ' + mb(it.size) + ' · encode ' + sec(it.encMs) + ' · captions ' + it.caps.lines + ' lines/' + it.caps.words + ' words' + (it.burn ? ' · burn check ' + it.burn.wordPixels + ' px at word vs ' + (it.burn.gapPixels === null ? 'n/a' : it.burn.gapPixels) + ' px at gap → ' + (it.burn.result === 'yes' ? 'visible' : it.burn.result === 'no' ? 'NOT visible' : 'inconclusive (moving picture)') : '') + ' · engine memory ' + (it.wasmMB ? it.wasmMB + ' MB' : 'n/a') + ' · file ' + it.name + (it.warn.length ? ' · WARNINGS: ' + it.warn.join(' | ') : '') + (it.shareNote ? ' · share: ' + it.shareNote : '');
        else if (it.state === 'failed') t += ' · ' + String(it.error || '').split('\n').slice(0, 3).join(' | ');
        else if (it.note) t += ' · ' + it.note;
        L.push(t);
      }
      const xv = (n) => { const e = document.querySelector('input[name=' + n + ']:checked'); return e ? e.value : 'not answered'; };
      L.push('MY EXPORT CHECK: plays=' + xv('xplay') + ' · captions in sync=' + xv('xsync') + ' · saved=' + xv('xsave'));
    }
  }
  if (r.checks) L.push('CHECKS: ' + JSON.stringify({ ok: r.checks.clipChecks.ok, problems: r.checks.clipChecks.problems, sync: r.checks.sync }));
  L.push('MEMORY: ' + (run.mem.length ? run.mem.map((m) => m.tag + ' wasm=' + (m.wasmMB || 'n/a')).join(' | ') : 'n/a'));
  L.push('STEP TIMES (ms): ' + JSON.stringify(run.timing));
  const mine = document.querySelector('input[name=mine]:checked');
  L.push('MY CHECK (top picks look like real highlights): ' + (mine ? mine.value : 'not answered'));
  if (run.errors.length) { L.push('ERRORS:'); for (const e of run.errors) L.push('  [' + e.step + '] ' + e.message.split('\n').slice(0, 4).join(' | ')); }
  $('#report').value = L.join('\n');
  $('#reportCard').classList.remove('hidden');
}

/* ---------------- export of the chosen clips ---------------- */
/* One clip at a time. For each clip a FRESH video engine is started and thrown away afterwards, so the WebAssembly memory
   (which only ever grows) is handed back before the next clip. The source video is mounted, never copied. The words come from
   the recognition that already ran; Whisper is not loaded again. */
function initExport() {
  run.exp = { items: {}, cancelled: false, font: null, urls: [] };
  run.all.forEach((c, k) => { run.exp.items[c.id] = { k, state: 'idle', note: '', frac: 0 }; });
  $('#exportBar').classList.remove('hidden');
  $('#exportCheck').classList.add('hidden');
  $('#exportNote').textContent = '';
  syncExportUi();
}
function pickedIndexes() {
  return run && run.all ? run.all.map((c, k) => k).filter((k) => { const b = $('#pick_' + k); return b && b.checked; }) : [];
}
function syncExportUi() {
  if (!run || !run.exp) return;
  const todo = pickedIndexes().filter((k) => run.exp.items[run.all[k].id].state !== 'done');
  const b = $('#btnExport');
  const mkMode = !!(run.opts && run.opts.make && run.make && run.make.only), retry = mkMode && makeItems().some((it) => ['failed', 'cancelled', 'skipped'].includes(it.state));
  b.textContent = mkMode ? (retry ? '⟳ Retry the remaining Shorts' : '▶ Make the Shorts') + (todo.length ? ' (' + todo.length + ')' : '') : '⬇ Export selected clips' + (todo.length ? ' (' + todo.length + ')' : '');
  $('#btnSelAll').classList.toggle('hidden', mkMode); $('#btnSelNone').classList.toggle('hidden', mkMode);
  { const files = doneFiles(), sa = $('#btnShareAll'); if (sa) sa.classList.toggle('hidden', !(mkMode && !st.exporting && files.length >= 2 && canShareMany(files))); }
  b.disabled = st.exporting || st.running || !todo.length;
  b.classList.toggle('hidden', st.exporting);
  $('#btnExportCancel').classList.toggle('hidden', !st.exporting);
  document.querySelectorAll('[data-pick]').forEach((x) => { x.disabled = st.exporting; });
  $('#btnSelAll').disabled = $('#btnSelNone').disabled = st.exporting;
  const anyDone = run.all.some((c) => run.exp.items[c.id].state === 'done');
  $('#exportCheck').classList.toggle('hidden', !anyDone);
}
function paintItem(c) {
  const it = run.exp.items[c.id], el = $('#x_' + it.k); if (!el) return;
  let h = '';
  if (it.state === 'queued' || it.state === 'working') {
    h = '<div class="xl">' + esc(it.label || 'Waiting …') + '</div><div class="bar sm"><i style="width:' + Math.round(clamp(it.frac || 0, 0, 1) * 100) + '%"></i></div>';
  } else if (it.state === 'done') {
    const capNote = it.caps.lines ? it.caps.lines + ' caption line(s) from ' + it.caps.words + ' recognized word(s)' : 'no captions — no recognized words in this clip';
    h = '<div class="xdone">✓ Exported · ' + it.info.width + '×' + it.info.height + ' ' + esc(it.info.vcodec) + '/' + esc(it.info.acodec) + ' · ' + it.info.duration.toFixed(1) + ' s · ' + mb(it.size) + ' · ' + esc(capNote) + '</div>' +
      (it.warn.length ? '<ul class="warnl">' + it.warn.map((w) => '<li>⚠ ' + esc(w) + '</li>').join('') + '</ul>' : '') +
      '<video class="xvid" controls playsinline preload="metadata" src="' + it.url + '"></video>' +
      '<a class="btn small" data-dl="' + it.k + '" href="' + it.url + '" download="' + esc(it.name) + '">⬇ Download MP4</a>' +
      (canShareFiles(it) ? '<button class="btn small" data-share="' + it.k + '">Share / Save …</button>' : '') +
      '<div class="note" data-shareNote="' + it.k + '">' + esc(it.shareNote || '') + '</div>';
  } else if (it.state === 'failed') {
    h = '<div class="xerr">✕ Not exported: ' + esc(it.error || 'unknown error').replace(/\n/g, '<br>') + '</div><div class="note">Nothing was kept for this clip. Tick it and tap Export again to retry.</div>';
  } else if (it.state === 'cancelled' || it.state === 'skipped') {
    h = '<div class="note">' + esc(it.note || 'Not exported.') + ' Tick it and tap Export to try again.</div>';
  }
  el.innerHTML = h;
  el.querySelectorAll('[data-share]').forEach((b) => b.addEventListener('click', () => shareClip(Number(b.dataset.share))));
  paintMake();
}
function doneFiles() { return run && run.exp ? run.all.filter((c) => run.exp.items[c.id].state === 'done').map((c) => new File([run.exp.items[c.id].blob], run.exp.items[c.id].name, { type: 'video/mp4' })) : []; }
function canShareMany(files) { try { return !!(navigator.share && navigator.canShare && navigator.canShare({ files })); } catch (_) { return false; } }
async function shareAll() {
  const files = doneFiles(), note = $('#exportNote');
  try { await navigator.share({ files, title: 'ClipGen Shorts' }); note.textContent = 'The share sheet was opened with ' + files.length + ' video(s). Choose “Save Video” or “Save to Files” in it.'; if (run.exp) run.exp.shareAll = 'opened'; }
  catch (e) { if (e && e.name === 'AbortError') note.textContent = 'Share sheet closed without saving.'; else note.textContent = 'The share sheet could not open (' + msg(e) + '). Use “Download MP4” on each Short instead.'; if (run.exp) run.exp.shareAll = e && e.name === 'AbortError' ? 'closed' : 'failed: ' + msg(e); }
}
function canShareFiles(it) {
  try { return !!(navigator.share && navigator.canShare && navigator.canShare({ files: [new File([it.blob], it.name, { type: 'video/mp4' })] })); } catch (_) { return false; }
}
async function shareClip(k) {
  const c = run.all[k], it = run.exp.items[c.id], note = document.querySelector('[data-shareNote="' + k + '"]');
  try {
    await navigator.share({ files: [new File([it.blob], it.name, { type: 'video/mp4' })], title: 'ClipGen clip ' + c.rank });
    it.shareNote = 'The share sheet was opened. Choose “Save Video” or “Save to Files” in it.';
  } catch (e) {
    if (e && e.name === 'AbortError') it.shareNote = 'Share sheet closed without saving.';
    else it.shareNote = 'The share sheet could not open (' + msg(e) + '). Use “Download MP4” instead.';
  }
  if (note) note.textContent = it.shareNote;
}

async function xExec(eng, ctx, args) {
  const lines = []; ctx.lines = lines;
  addLog('$ ffmpeg ' + args.join(' '));
  const t0 = performance.now();
  let ret;
  try { ret = await eng.exec(args); } finally { ctx.lines = null; }
  if (run.exp.cancelled) throw new Error('Cancelled');
  return { ret, ms: performance.now() - t0, lines };
}
function decodePng(u8) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(new Blob([u8], { type: 'image/png' })); const img = new Image();
    img.onload = () => {
      try {
        const cv = document.createElement('canvas'); cv.width = img.naturalWidth; cv.height = img.naturalHeight;
        const x = cv.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0);
        const d = x.getImageData(0, 0, cv.width, cv.height); URL.revokeObjectURL(url); res({ w: cv.width, h: cv.height, data: d.data });
      } catch (e) { URL.revokeObjectURL(url); rej(e); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('could not decode a preview frame')); };
    img.src = url;
  });
}
function diffImages(a, b) {
  if (a.w !== b.w || a.h !== b.h) throw new Error('preview frames differ in size (' + a.w + 'x' + a.h + ' vs ' + b.w + 'x' + b.h + ')');
  const A = a.data, B = b.data, y0 = Math.round(a.h * BAND.from), y1 = Math.round(a.h * BAND.to);
  const r = { band: 0, outside: 0, bandPixels: (y1 - y0) * a.w, outsidePixels: (a.h - (y1 - y0)) * a.w };
  for (let i = 0; i < A.length; i += 4) {
    if (Math.max(Math.abs(A[i] - B[i]), Math.abs(A[i + 1] - B[i + 1]), Math.abs(A[i + 2] - B[i + 2])) > 40) { const y = Math.floor(i / 4 / a.w); if (y >= y0 && y < y1) r.band++; else r.outside++; }
  }
  return r;
}
async function grabFrame(eng, ctx, args, outName) {
  const r = await xExec(eng, ctx, args.concat(['-frames:v', '1', '-y', outName]));
  if (r.ret !== 0) throw new ExecError('Could not read a frame back from the exported file', r.ret, r.lines);
  const png = await eng.readFile(outName);
  try { await eng.deleteFile(outName); } catch (_) { /* ignore */ }
  return png;
}

async function exportOne(c, pos) {
  const exp = run.exp, it = exp.items[c.id];
  const win = clipWindow(c, run.opts.start, run.dur);
  if (!win.ok) throw new Error('This clip is too short to export (' + win.len + ' s).');
  const cap = buildClipCaptions(run.words, win);
  const ctx = { lines: null, encoding: false };
  const prefix = 'Clip ' + (pos.index + 1) + ' of ' + pos.total + ': ';
  const say = (t, frac) => { it.label = prefix + t; if (typeof frac === 'number') it.frac = Math.max(it.frac || 0, frac); paintItem(c); };
  const out = 'clip_out.mp4', input = '/mnt/input_media';
  let eng = null;
  try {
    say('starting a fresh video engine …', 0.02);
    try {
      eng = await createEngine({
        onLog: (l) => { addLog(l); if (ctx.lines) ctx.lines.push(l); if (ctx.encoding) { const f = progressFromLog(l, win.len); if (f !== null) say('encoding 9:16 with captions … ' + Math.round(f * 100) + '%', 0.1 + f * 0.75); } },
        onProgress: (d) => { if (ctx.encoding && d && typeof d.progress === 'number' && d.progress >= 0 && d.progress <= 1) say('encoding 9:16 with captions … ' + Math.round(d.progress * 100) + '%', 0.1 + d.progress * 0.75); },
        onStatus: (s) => { say(s.text); }
      });
    } catch (e) { const er = new Error(msg(e)); er.fatal = true; throw er; }
    st.xEngine = eng;
    if (exp.cancelled) throw new Error('Cancelled');
    try {
      await eng.mkdir('/mnt');
      await eng.mount('/mnt', { blobs: [{ name: 'input_media', data: run.opts.file }] });          // opened in place, never copied
    } catch (e) { const er = new Error('Could not open the video without copying it (' + msg(e) + '). Copying a big video into memory could crash Safari, so no export was attempted.'); er.fatal = true; throw er; }
    say('preparing captions …', 0.06);
    if (cap.ass) {
      if (!exp.font) {
        const r = await fetch(FONT_URL);
        if (!r.ok) throw new Error('The caption font could not be loaded (HTTP ' + r.status + ').');
        exp.font = new Uint8Array(await r.arrayBuffer());
      }
      try { await eng.mkdir('/fonts'); } catch (_) { /* exists */ }
      await eng.writeFile('/fonts/font.ttf', exp.font.slice());
      await eng.writeFile('/sub.ass', new TextEncoder().encode(cap.ass));
    }
    ctx.encoding = true; say('encoding 9:16 with captions … 0%', 0.1);
    const t0 = performance.now();
    const r = await xExec(eng, ctx, exportArgs({ absStart: win.absStart, len: win.len, input, captions: !!cap.ass, out }));
    ctx.encoding = false;
    if (r.ret !== 0) throw new ExecError('FFmpeg could not make this clip', r.ret, r.lines);
    const encMs = performance.now() - t0;

    say('checking the exported file …', 0.88);
    const bytes = await eng.readFile(out);
    const size = bytes ? bytes.length : 0;
    const blob = new Blob([bytes || new Uint8Array(0)], { type: 'video/mp4' });
    const info = parseProbe((await xExec(eng, ctx, ['-hide_banner', '-i', out])).lines);        // (FFmpeg prints the file's streams and exits non-zero: expected)
    const verdict = judgeOutput(info, win.len, size);
    if (!verdict.ok) throw new Error('The exported file failed its check: ' + verdict.problems.join('; ') + '.');
    const warn = [];
    let burn = null;
    if (cap.ass) {
      const px = async (t, tag) => diffImages(await decodePng(await grabFrame(eng, ctx, ['-hide_banner', '-ss', String(win.absStart + t), '-i', input, '-vf', VF_BASE], tag + '_p.png')), await decodePng(await grabFrame(eng, ctx, ['-hide_banner', '-ss', String(t), '-i', out], tag + '_o.png')));
      const word = await px(cap.probe.tWord, 'fw');
      const gap = cap.probe.tGap !== null ? await px(cap.probe.tGap, 'fg') : null;
      const result = captionVisibility(word, gap);
      burn = { tWord: cap.probe.tWord, wordPixels: word.band, wordOutside: +(word.outside / word.outsidePixels).toFixed(3), tGap: cap.probe.tGap, gapPixels: gap ? gap.band : null, result, visible: result === 'yes' };
      if (result === 'no') warn.push('The automatic check did not see the captions in a test frame. Play the clip before you use it.');
      else if (result === 'unclear') warn.push('The picture moves a lot between the two frames the automatic caption check compares, so it could not tell. Play the clip to confirm the captions.');
    } else {
      await decodePng(await grabFrame(eng, ctx, ['-hide_banner', '-ss', String(Math.min(win.len / 2, Math.max(0, (info.duration || win.len) - 0.2))), '-i', out], 'fm.png'));   // proves the picture can be decoded
      warn.push('No recognized words fall inside this clip, so it has no captions (nothing is invented).');
    }
    if (cap.unsupported.length) warn.push('These characters cannot be drawn by the caption font yet: ' + cap.unsupported.join(' '));
    if (cap.ass && run.rec.asr && run.rec.asr.timing === 'phrase') warn.push('Word times were estimated from phrase times, so caption timing is less exact.');
    let wasmMB = null;
    try { const b = await eng.memInfo(); if (typeof b === 'number' && b > 0) wasmMB = +(b / 1048576).toFixed(0); } catch (_) { /* n/a */ }
    try { await eng.deleteFile(out); } catch (_) { /* ignore */ }

    const url = URL.createObjectURL(blob);
    exp.urls.push(url);
    Object.assign(it, { state: 'done', blob, url, size, info, win, name: safeFileName(run.opts.file.name, c.rank, win), warn, burn, encMs: Math.round(encMs), wasmMB,
      caps: { lines: cap.lines.length, words: cap.words.length, first: cap.lines.length ? cap.lines[0].start : null, last: cap.lines.length ? cap.lines[cap.lines.length - 1].end : null }, frac: 1, error: '' });
    return it;
  } finally {
    ctx.encoding = false;
    try { if (eng) eng.terminate(); } catch (_) { /* ignore */ }
    if (st.xEngine === eng) st.xEngine = null;
  }
}

async function startExport() {
  if (st.exporting || st.running || !run || !run.exp) return;
  const exp = run.exp;
  const picks = pickedIndexes().map((k) => run.all[k]).filter((c) => exp.items[c.id].state !== 'done');
  if (!picks.length) { $('#exportNote').textContent = 'Tick at least one clip that is not exported yet.'; return; }
  exp.cancelled = false; exp.finished = null; st.exporting = true; exp.t0 = performance.now();
  for (const c of picks) Object.assign(exp.items[c.id], { state: 'queued', label: 'Waiting for its turn …', frac: 0, error: '', note: '' });
  picks.forEach(paintItem);
  patchFlag({ step: 'export', version: VERSION, model: run.opts.model, start: run.opts.start, len: run.opts.len, file: { name: run.opts.file.name, size: run.opts.file.size }, chunk: null, exp: { k: 0, n: picks.length }, hiddenCount: 0, hiddenMs: 0, hiddenNow: false, hiddenSince: null, unloaded: false });
  try { if ('wakeLock' in navigator) exp.wake = await navigator.wakeLock.request('screen'); } catch (_) { /* optional */ }
  if (run.opts.make) { $('#btnMake').classList.add('hidden'); $('#btnRun').classList.add('hidden'); $('#btnCancel').classList.remove('hidden'); if (run.make) run.make.reviewing = false; }
  syncExportUi();
  $('#exportNote').textContent = (run.opts.make ? 'Making ' : 'Exporting ') + picks.length + (run.opts.make ? ' Short(s)' : ' clip(s)') + ', one at a time. Keep Safari open on this page with the screen on.';
  let res;
  try {
    res = await runExportQueue({
      items: picks, isCancelled: () => exp.cancelled,
      exportOne: (c, pos) => exportOne(c, pos),
      onState: (c, state, info) => {
        const it = exp.items[c.id];
        if (state === 'working') { it.state = 'working'; it.label = 'Clip ' + (info.index + 1) + ' of ' + info.total + ': starting …'; it.frac = 0; patchFlag({ exp: { k: info.index, n: info.total, id: c.id } }); }
        else if (state === 'failed') { it.state = 'failed'; it.error = info.error; }
        else if (state === 'cancelled' || state === 'skipped') { it.state = state; it.note = info.note; }
        paintItem(c); syncExportUi();
      }
    });
  } catch (e) {
    res = { done: [], failed: [], cancelled: [], skipped: [] };
    $('#exportNote').textContent = 'The export stopped unexpectedly: ' + msg(e);
  }
  exp.finished = { done: res.done.length, failed: res.failed.length, cancelled: res.cancelled.length, skipped: res.skipped.length, ms: Math.round(performance.now() - exp.t0) };
  clearFlag();
  try { if (exp.wake) exp.wake.release(); } catch (_) { /* ignore */ }
  try { if (run.wake) run.wake.release(); } catch (_) { /* ignore */ }
  st.exporting = false; st.xEngine = null;
  if (run.opts.make) { $('#btnMake').classList.remove('hidden'); $('#btnRun').classList.remove('hidden'); $('#btnCancel').classList.add('hidden'); }
  syncSource();
  const f = exp.finished;
  $('#exportNote').textContent = f.done + ' of ' + picks.length + ' clip(s) exported' + (f.failed ? ', ' + f.failed + ' failed (see the card)' : '') + (f.cancelled ? ', ' + f.cancelled + ' cancelled' : '') + (f.skipped ? ', ' + f.skipped + ' not tried' : '') + '.' + (f.done ? ' Use “Download MP4” on each clip.' : '');
  syncExportUi();
  buildReport(run.ok, run.err);
  paintMake();
}
function pickMake() {
  const res = pickShorts({ mode: run.analysis.mode, clips: run.clips, coherent: run.coherent, check: run.check, want: run.opts.numClips });
  const idx = new Map(run.all.map((c, k) => [c.id, k]));
  run.make = Object.assign({}, res, { only: res.picked.length ? new Set(res.picked.map((c) => idx.get(c.id))) : null, reviewing: false });
}
/* after the analysis: make the chosen Shorts at once, or (if the user asked to review) wait for the tap */
async function autoMake() {
  const mk = run && run.make;
  if (!mk || !mk.picked.length) { paintMake(); return; }
  if (run.opts.review) { mk.reviewing = true; $('#exportNote').textContent = 'Review the moments, untick any you do not want, then tap “Make the Shorts”.'; syncExportUi(); paintMake(); return; }
  await startExport();
}
function cancelExport() {
  if (!st.exporting || !run || !run.exp) return;
  run.exp.cancelled = true;
  $('#exportNote').textContent = 'Cancelling … clips already finished are kept.';
  try { if (st.xEngine) st.xEngine.terminate(); } catch (_) { /* ignore */ }
}
function revokeExportUrls() {
  if (run && run.exp) { for (const u of run.exp.urls) { try { URL.revokeObjectURL(u); } catch (_) { /* ignore */ } } run.exp.urls = []; }
}

/* ---------------- run control ---------------- */
function cleanup() {
  clearInterval(st.timer); st.timer = null;
  try { if (run && run.wake) run.wake.release(); } catch (_) { /* ignore */ }
  try { if (st.rec) st.rec.dispose(); } catch (_) { /* ignore */ }
  st.rec = null;
}
async function start(o) {
  if (st.running || st.exporting) return;
  const make = !!(o && o.make === true);
  const file = curFile();
  if (!file) return;
  if (st.starting) return;
  st.starting = true; const rd = await checkReadable(file); st.starting = false;
  { if (!rd.ok) { showFileWarn('bad', rd.message); return; } showFileWarn(fileLevel(), (classifyFile({ name: file.name, type: file.type, size: file.size }) || {}).text || ''); }
  const num = (id, d, a, b) => { const v = Number($('#' + id).value); return Number.isFinite(v) ? clamp(v, a, b) : d; };
  // The sound model is downloaded ONLY after an explicit yes, with the sizes shown, and only when it is not already stored.
  let useYamnet = !!($('#useYamnet') && $('#useYamnet').checked);
  if (useYamnet) {
    let stored = false; try { stored = await ((window.__CLIPGEN_TEST__ && window.__CLIPGEN_TEST__.yamnetStored) ? window.__CLIPGEN_TEST__.yamnetStored() : yamnetStored()); } catch (_) { stored = false; }
    if (!stored && !window.confirm('Download the sound model now?\n\nOne time, about ' + YAMNET.approxTotalMB + ' MB in total:\n• sound model (YAMNet): about ' + YAMNET.approxModelMB + ' MB\n• engine that runs it (ONNX Runtime): about ' + YAMNET.approxRuntimeMB + ' MB, size not measured\n\nIt stays on this phone; your video and audio are never uploaded. Choose Cancel to continue without it (the simpler built-in check is used).')) {
      useYamnet = false; $('#useYamnet').checked = false; try { localStorage.removeItem(CONSENT_KEY); } catch (_) { /* ignore */ } refreshYamnetState();
    }
  }
  const opts = {
    file, model: $('#model').value, start: num('startSec', 0, 0, 100000), len: num('lenSec', 60, 5, MAX_WINDOW),
    numClips: Math.round(num('numClips', 3, 1, 10)), minLen: num('minLen', 10, 5, 120), maxLen: num('maxLen', 30, 8, 180), intensity: $('#intensity').value,
    useScenes: !!($('#useScenes') && $('#useScenes').checked),
    forceAsr: !!($('#forceAsr') && $('#forceAsr').checked),
    useYamnet,
    make, review: make && !!($('#mkReview') && $('#mkReview').checked)
  };
  revokeExportUrls();                       // clips exported from an earlier analysis are released
  if (st.videoUrl) { try { URL.revokeObjectURL(st.videoUrl); } catch (_) { /* ignore */ } st.videoUrl = null; $('#vid').removeAttribute('src'); }
  run = { opts, rec: { version: VERSION }, steps: {}, timing: {}, errors: [], mem: [], t0: performance.now(), cancelled: false, current: null, frac: 0, label: 'Starting …', clips: [], yt: st.yt, urlInfo: st.urlInfo };
  st.running = true;
  $('#crashBanner').classList.add('hidden');
  patchFlag({ step: 'env', version: VERSION, model: opts.model, start: opts.start, len: opts.len, file: { name: file.name, size: file.size }, chunk: null, hiddenCount: 0, hiddenMs: 0, hiddenNow: false, hiddenSince: null, unloaded: false });
  buildSteps();
  $('#log').textContent = '';
  $('#resultCard').classList.add('hidden'); $('#reportCard').classList.add('hidden');
  $('#btnRun').classList.add('hidden'); $('#btnMake').classList.add('hidden'); $('#btnCancel').classList.remove('hidden');
  st.timer = setInterval(paint, 400);
  let ok = false, errMsg = '';
  try {
    await doStep('env', stepEnv);
    await doStep('engine', stepEngine);
    await doStep('source', stepSource);
    await doStep('audio', stepAudio);
    await doStep('loud', stepLoud);
    await doStep('sound', stepSound);
    await doStep('scenes', stepScenes);
    await doStep('model', stepModel);
    await doStep('asr', stepAsr);
    await doStep('analyze', stepAnalyze);
    await doStep('verify', stepVerify);
    ok = true;
  } catch (e) {
    errMsg = msg(e);
    run.errors.push({ step: e.step || run.current || '?', message: errMsg });
  }
  clearFlag();
  run.ok = ok; run.err = errMsg;
  run.label = ok ? 'Done.' : (run.cancelled ? 'Cancelled.' : 'Stopped.');
  if (ok) $('#pfill').style.width = '100%';
  cleanup();
  run.pcm = null;                           // the audio is only needed during analysis; free it before any export
  st.running = false;
  $('#btnRun').classList.remove('hidden'); $('#btnMake').classList.remove('hidden'); $('#btnCancel').classList.add('hidden'); syncSource();
  refreshYamnetState();
  paint();
  showResult(ok, errMsg);
  try { $('#resultCard').scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (_) { /* ignore */ }
  try { if (st.engine) st.engine.terminate(); } catch (_) { /* ignore */ }
  st.engine = null;
  if (ok && run.opts.make) { try { await autoMake(); } catch (e) { run.errors.push({ step: 'make', message: msg(e) }); $('#exportNote').textContent = 'The Shorts could not be started: ' + msg(e); } }
}
/* the one-tap button: the settings it controls are written into the normal fields first, so the report and crash recovery see exactly what ran */
async function startMake() {
  if (st.running || st.exporting) return;
  const file = curFile(); if (!file) return;
  const count = Number((document.querySelector('input[name=mkCount]:checked') || {}).value) === 5 ? 5 : MAKE.defaultCount;
  $('#numClips').value = String(count);
  const startSec = Number($('#startSec').value);
  const len = analysisLength({ spanSec: Number($('#mkSpan').value), duration: st.videoDuration, start: Number.isFinite(startSec) ? startSec : 0, lenTouched: !!st.lenTouched, typedLen: Number($('#lenSec').value) });
  $('#lenSec').value = String(len);
  await start({ make: true });
}
function cancel() {
  if (st.exporting) { cancelExport(); return; }
  if (!run || !st.running) return;
  run.cancelled = true;
  try { if (st.engine) st.engine.terminate(); } catch (_) { /* ignore */ }
  try { if (st.rec) st.rec.dispose(); } catch (_) { /* ignore */ }
}

/* ---------------- boot ---------------- */
function readDuration(file) {
  const v = document.createElement('video'); v.preload = 'metadata'; v.muted = true;
  const u = URL.createObjectURL(file);
  const done = () => { URL.revokeObjectURL(u); };
  v.onloadedmetadata = () => {
    st.videoDuration = Number.isFinite(v.duration) ? +v.duration.toFixed(1) : null;
    if (st.videoDuration) {
      setFileMeta(file, clock(st.videoDuration) + ' long');
      if (!st.lenTouched) $('#lenSec').value = String(Math.min(Math.floor(st.videoDuration), 60));      // never overwrite a length you typed or that a recovery restored (resume needs identical settings)
    }
    done();
  };
  v.onerror = () => { st.videoDuration = null; setFileMeta(file, 'this browser could not read the length — open “Advanced settings” and set “Analyse how many seconds” yourself'); done(); };
  v.src = u;
}
/* the phone locking or Safari going to the background can suspend or kill the run: record it, and get the screen-lock back */
function onVisibility() {
  if (!st.running && !st.exporting) return;
  if (document.visibilityState === 'hidden' && flag.unloaded) return;     // browsers fire pagehide, THEN hidden, when a page is closed or reloaded
  if (document.visibilityState === 'hidden') patchFlag({ hiddenNow: true, hiddenSince: Date.now(), hiddenCount: (flag.hiddenCount || 0) + 1 });
  else {
    patchFlag({ hiddenNow: false, hiddenMs: (flag.hiddenMs || 0) + (flag.hiddenSince ? Date.now() - flag.hiddenSince : 0), hiddenSince: null });
    try { if ('wakeLock' in navigator) navigator.wakeLock.request('screen').then((w) => { run.wake = w; }).catch(() => {}); } catch (_) { /* optional */ }
  }
}
/* explain a run that never reported back (tab killed or reloaded) and say exactly what to do */
function showRecovery() {
  const f = readFlag();
  if (!f || !f.step) { clearFlag(); return; }
  clearFlag();
  const stepName = f.step === 'export' ? 'Export clips' : (STEPS.find((s) => s[0] === f.step) || [])[1] || f.step;
  const lines = [];
  lines.push('It stopped during “' + stepName + '”' + (f.chunk && f.chunk.n && (f.step === 'asr') ? ', speech part ' + (f.chunk.k + 1) + ' of ' + f.chunk.n : '') + (f.step === 'export' && f.exp ? ', clip ' + (f.exp.k + 1) + ' of ' + f.exp.n : '') + (f.file ? ' (' + f.file.name + ', ' + f.model + ')' : '') + '.');
  if (f.hiddenNow) lines.push('Safari was in the background or the phone was locked at that moment — iPhone can stop a page there. Keep Safari open on this page with the screen on until it finishes.');
  else if (f.unloaded) lines.push('The page was closed or reloaded' + (f.hiddenCount ? ' (it had also been in the background ' + f.hiddenCount + '× during the run)' : '') + ' — by you, or by Safari. If you did not do it, Safari probably ran out of memory.');
  else if (f.hiddenCount) lines.push('The page had been in the background ' + f.hiddenCount + '× during the run, and then stopped without warning (Safari most likely ran out of memory).');
  else lines.push('The page was in front and stopped without warning, so Safari most likely ran out of memory. Close other apps and tabs and try again.');
  const ck = ckptStore.load(); const saved = ck && ck.results ? Object.keys(ck.results).length : 0;
  if (f.step === 'export') lines.push('Clips you had already downloaded are safe in Files. To export again: choose the same video and tap MAKE SHORTS (or Find highlights) — speech is recognized again, about a minute — then close other apps and tabs first.');
  else if (f.step === 'scenes') lines.push('Looking at the picture for scene changes was the step that stopped. Untick “Look at the picture for scene changes” (under Advanced settings) and run again: speech and loudness work without it' + (saved ? ', and the ' + saved + ' saved speech part(s) are reused' : '') + '.');
  else if (saved) lines.push(saved + ' speech part(s) were saved. Choose the same video again with the same settings and tap MAKE SHORTS (or Find highlights) — those parts are reused, so it continues instead of starting over.');
  else lines.push('Nothing was saved yet. Choose your video again and tap MAKE SHORTS (or Find highlights).');
  if (f.start !== undefined && !$('#startSec').value) { /* defaults stay */ }
  const b = $('#crashBanner'); b.classList.remove('hidden');
  banner(b, 'bad', 'The previous run did not finish', lines.join('\n'));
  const smaller = f.model && /base/.test(f.model) ? f.model.replace('base', 'tiny') : null;
  b.insertAdjacentHTML('beforeend', '<div>' + (smaller && MODELS[smaller] ? '<button class="btn small" id="btnSmaller">Use the smaller model (starts over)</button>' : '') + '<button class="btn small" id="btnDismiss">Dismiss</button></div>');
  const bs = $('#btnSmaller'); if (bs) bs.addEventListener('click', () => { $('#model').value = smaller; bs.remove(); });
  $('#btnDismiss').addEventListener('click', () => { b.classList.add('hidden'); ckptStore.clear(); });
  if (f.start !== undefined) { $('#startSec').value = String(f.start); }
  if (f.len !== undefined) { $('#lenSec').value = String(f.len); st.lenTouched = true; }
  if (f.model && MODELS[f.model]) $('#model').value = f.model;
}
/* sound-model consent, stored state and removal */
async function refreshYamnetState() {
  const el = $('#yamnetState'), btn = $('#btnYamnetClear'); if (!el) return;
  let stored = false; try { stored = await ((window.__CLIPGEN_TEST__ && window.__CLIPGEN_TEST__.yamnetStored) ? window.__CLIPGEN_TEST__.yamnetStored() : yamnetStored()); } catch (_) { stored = false; }
  el.textContent = 'Sound model: ' + (stored ? 'model stored in this browser (no download needed).' : 'not downloaded. One-time download if you use it: model ≈' + YAMNET.approxModelMB + ' MB + engine ≈' + YAMNET.approxRuntimeMB + ' MB = ≈' + YAMNET.approxTotalMB + ' MB.') + (($('#useYamnet') && $('#useYamnet').checked) && !stored ? ' You will be asked to confirm before anything is downloaded.' : '');
  if (btn) btn.classList.toggle('hidden', !stored);
}
function bootYamnetUi() {
  const cb = $('#useYamnet'); if (!cb) return;
  // remembered consent only re-ticks the box while the model is actually stored; otherwise nothing is ticked and nothing can download
  (async () => { try { const stored = await ((window.__CLIPGEN_TEST__ && window.__CLIPGEN_TEST__.yamnetStored) ? window.__CLIPGEN_TEST__.yamnetStored() : yamnetStored()); if (stored && localStorage.getItem(CONSENT_KEY) === '1') cb.checked = true; } catch (_) { /* private mode */ } refreshYamnetState(); })();
  cb.addEventListener('change', () => { try { if (cb.checked) localStorage.setItem(CONSENT_KEY, '1'); else localStorage.removeItem(CONSENT_KEY); } catch (_) { /* ignore */ } refreshYamnetState(); });
  const btn = $('#btnYamnetClear');
  if (btn) btn.addEventListener('click', async () => { try { await ((window.__CLIPGEN_TEST__ && window.__CLIPGEN_TEST__.yamnetClear) ? window.__CLIPGEN_TEST__.yamnetClear() : yamnetClear()); } catch (_) { /* ignore */ } try { localStorage.removeItem(CONSENT_KEY); } catch (_) { /* ignore */ } cb.checked = false; refreshYamnetState(); });
  refreshYamnetState();
}
/* YOUTUBE LINK: a link is recognised, previewed in YouTube's own player and passed to the report. It is never fetched or processed:
   YouTube offers no permitted way for a page to read a video's picture and sound (see youtube.js). The video FILE is the source. */
function closePreview() { const box = $('#ytEmbed'); box.innerHTML = ''; box.classList.add('hidden'); $('#ytPreviewBtn').textContent = '▶ Preview here'; }
/* SOURCE HANDOFF: the tracker, the "preview vs processing" boxes and which Choose/Replace button is shown all follow the same three facts:
   is a link recognised, is a usable video file chosen, is the generator busy. */
function curFile() { return st.urlFile || $('#file').files[0] || null; }
function fileLevel() { const f = curFile(); const c = f ? classifyFile({ name: f.name, type: f.type, size: f.size }) : null; return c ? c.level : null; }
function syncSource() {
  const f = curFile(), lvl = fileLevel(), usable = !!f && lvl !== 'block', busy = !!(st.running || st.exporting || st.fetching);
  const steps = sourceSteps({ link: st.yt, file: f ? { name: f.name, size: f.size } : null, fileLevel: lvl, busy });
  $('#srcSteps').innerHTML = steps.map((x) => '<li class="' + x.state + '" data-step="' + x.id + '"><span class="ic">' + (x.state === 'done' ? '✓' : x.state === 'active' ? '●' : '○') + '</span><span class="tx"><b>' + esc(x.label) + '</b><span>' + esc(x.detail) + '</span></span></li>').join('');
  const pc = $('#ytProcText'); pc.textContent = usable ? '✓ Using your video file: ' + f.name + ' (' + fmtSize(f.size) + ').' : 'Needs the video as a file. A link alone cannot be processed.';
  pc.parentElement.classList.toggle('has', usable);
  $('#ytChoose').classList.toggle('hidden', usable);                                   // the prominent "Choose" lives with the link until a file is chosen; then "Replace file" takes over
  $('#pickBtn').classList.toggle('hidden', usable || !!st.yt);
  $('#fileCard').classList.toggle('hidden', !f);
  for (const id of ['#pickBtn', '#ytChoose', '#btnReplace', '#urlChoose']) $(id).disabled = busy;
  $('#urlGo').disabled = busy;
  $('#makeHint').classList.toggle('hidden', usable);
  $('#btnMake').disabled = !usable || busy; $('#btnRun').disabled = !usable || busy;
}
function setFileMeta(file, extra) { $('#fileMeta').textContent = fmtSize(file.size) + (st.urlFile === file && st.urlInfo ? ' · downloaded from ' + st.urlInfo.host : '') + (extra ? ' · ' + extra : ''); }
function showFileWarn(level, text) { const w = $('#fileWarn'); w.textContent = text || ''; w.className = 'banner ' + (level === 'block' || level === 'bad' ? 'bad' : 'warn') + (text ? '' : ' hidden'); }
function openPicker() { if (st.running || st.exporting) return; const f = $('#file'); try { $('#fileBlock').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (_) { /* optional */ } f.click(); }
function onFileChosen() {
  const f = curFile(), c = f ? classifyFile({ name: f.name, type: f.type, size: f.size }) : null;
  if (f) { $('#fileName').textContent = f.name; setFileMeta(f, ''); }
  showFileWarn(c ? c.level : null, c ? c.text : '');
  st.videoDuration = null;
  if (f && c.level !== 'block') readDuration(f);
  syncSource();
}
async function checkReadable(file) {
  try { const b = await file.slice(0, 4096).arrayBuffer(); return b && b.byteLength > 0 ? { ok: true } : { ok: false, message: UNREADABLE }; } catch (_) { return { ok: false, message: UNREADABLE }; }
}
function renderGuide() {
  $('#guideBody').innerHTML = GUIDE.map((g) => '<h4>' + esc(g.title) + '</h4><' + (g.id === 'app' ? 'ul' : 'ol') + '>' + g.steps.map((x) => '<li>' + esc(x) + '</li>').join('') + '</' + (g.id === 'app' ? 'ul' : 'ol') + '>' + (g.note ? '<p class="gn">' + esc(g.note) + '</p>' : '')).join('');
}
function urlProgressHide() { $('#urlProg').classList.add('hidden'); $('#urlCancel').classList.add('hidden'); }
function renderUrlPanel(d) {
  const panel = $('#urlPanel'), show = d.state === 'ready' || d.state === 'needs-setup' || d.state === 'unavailable';
  panel.classList.toggle('hidden', !show);
  $('#urlDirect').classList.toggle('hidden', d.state !== 'ready'); $('#urlNotice').classList.toggle('hidden', d.state !== 'needs-setup' && d.state !== 'unavailable');
  $('#urlError').classList.add('hidden'); urlProgressHide(); $('#urlGo').textContent = '⬇ Get the video and MAKE SHORTS';
  if (!show) return;
  if (d.state === 'ready') { $('#urlChip').textContent = 'Direct link'; $('#urlTitle').textContent = d.name; $('#urlMeta').textContent = d.host + ' · .' + d.ext; return; }
  $('#urlChip').textContent = d.state === 'needs-setup' ? 'Needs setup' : 'Not possible'; $('#urlTitle').textContent = d.title.replace(' link recognised', ''); $('#urlMeta').textContent = '';
  $('#urlNoticeText').textContent = d.detail + ' Choose the video file instead; MAKE SHORTS then works exactly as usual.';
  $('#urlNeeds').innerHTML = (d.needs || []).length ? '<li><b>What it would take:</b></li>' + d.needs.map((t) => '<li>' + esc(t) + '</li>').join('') : '';
}
function renderLink() {
  const text = $('#ytUrl').value, lk = resolveLink(text, { allowHttp: location.protocol === 'http:' }), d = describeLink(lk);
  const parsed = lk.adapter && lk.adapter.id === 'youtube' ? lk.match : null;
  st.yt = parsed && parsed.ok ? parsed : null;
  st.url = d.state === 'ready' ? lk.match : null;
  $('#ytClear').classList.toggle('hidden', !text);
  const stat = $('#ytStatus'), panel = $('#ytPanel');
  closePreview(); if (!st.fetching) renderUrlPanel(d);
  if (d.state === 'empty') { stat.textContent = ''; stat.className = 'ytstatus'; panel.classList.add('hidden'); syncSource(); return; }
  if (d.state === 'invalid') { stat.textContent = d.message; stat.className = 'ytstatus bad-t'; panel.classList.add('hidden'); syncSource(); return; }
  if (d.state !== 'preview-only') { stat.textContent = d.state === 'ready' ? '✓ Direct video link recognised' : d.title; stat.className = d.state === 'ready' ? 'ytstatus ok-t' : 'ytstatus'; panel.classList.add('hidden'); syncSource(); return; }
  const hadLink = panel.classList.contains('hidden') === false; const res = resolveSource(parsed);
  stat.textContent = '✓ ' + res.headline; stat.className = 'ytstatus ok-t';
  $('#ytIdText').textContent = 'Video ID ' + parsed.id;
  $('#ytMeta').textContent = ({ watch: 'video link', 'short-link': 'short link', shorts: 'Shorts link', live: 'live link', embed: 'embed link' }[parsed.kind] || 'video link') + (parsed.startSec ? ' · starts at ' + clockText(parsed.startSec) : '') + (parsed.listIgnored ? ' · playlist part ignored' : '');
  $('#ytDetail').textContent = res.detail;
  $('#ytTitle').textContent = TITLE_TEXT;
  if (!hadLink && !curFile()) $('#guide').open = true;
  $('#ytWhy').innerHTML = res.methods.map((m) => '<li><b>' + esc(m.name) + '</b>: ' + esc(m.why) + '</li>').join('');
  $('#ytOpen').href = parsed.canonicalUrl;
  panel.classList.remove('hidden'); syncSource();
}
function toggleLinkPreview() {
  const box = $('#ytEmbed');
  if (!box.classList.contains('hidden')) { closePreview(); return; }
  if (!st.yt) return;
  const f = document.createElement('iframe');
  f.src = st.yt.embedUrl; f.title = 'YouTube preview (playback only)'; f.allow = 'encrypted-media; picture-in-picture; fullscreen'; f.allowFullscreen = true; f.referrerPolicy = 'strict-origin-when-cross-origin'; f.loading = 'lazy';
  box.appendChild(f); box.classList.remove('hidden'); $('#ytPreviewBtn').textContent = '■ Close preview';
}
/* DIRECT LINK → real video bytes → the same File the file chooser would give → MAKE SHORTS (provider adapter 'direct'; see providers.js / download.js) */
async function getFromUrl(andMake) {
  if (!st.url || st.running || st.exporting || st.fetching) return;
  const target = st.url, adapter = resolveLink($('#ytUrl').value, { allowHttp: location.protocol === 'http:' }).adapter;      // fixed now: the box may be edited while downloading
  const ctl = new AbortController(); st.fetching = ctl; syncSource();
  const lab = $('#urlProgLabel'), pct = $('#urlProgPct'), fill = $('#urlProgFill');
  $('#urlError').classList.add('hidden'); $('#urlProg').classList.remove('hidden'); $('#urlCancel').classList.remove('hidden'); $('#urlGo').classList.add('hidden');
  lab.textContent = 'Contacting ' + target.host + ' …'; pct.textContent = ''; fill.style.width = '0%';
  const t0 = Date.now(); let r;
  try {
    r = await adapter.access(target, {
      signal: ctl.signal, maxBytes: FETCH_MAX_BYTES,
      onProgress: (p) => { const known = p.fraction !== null; lab.textContent = 'Downloading ' + fmtSize(p.received) + (p.total ? ' of ' + fmtSize(p.total) : ' (size not announced)'); pct.textContent = known ? Math.floor(p.fraction * 100) + '%' : ''; fill.style.width = (known ? p.fraction * 100 : 0) + '%'; }
    });
  } catch (e) { r = { ok: false, code: 'error', message: 'The download failed unexpectedly: ' + msg(e) + '. Choose the video file instead.' }; }
  st.fetching = null; urlProgressHide(); $('#urlGo').classList.remove('hidden');
  if (!r.ok) {
    syncSource();
    if (r.code === 'cancelled') { $('#urlGo').textContent = '⬇ Get the video and MAKE SHORTS'; return; }
    const er = $('#urlError'); er.textContent = r.message; er.classList.remove('hidden'); $('#urlGo').textContent = '⟳ Try again'; addLog('URL download failed (' + r.code + ')'); return;
  }
  st.urlFile = r.file; st.urlInfo = { host: r.host || target.host, name: r.file.name, bytes: r.bytes, seconds: r.seconds };
  try { $('#file').value = ''; } catch (_) { /* optional */ }
  $('#urlGo').textContent = '⬇ Get the video again';
  onFileChosen();
  addLog('URL download done: ' + r.file.name + ' · ' + fmtSize(r.bytes) + ' · ' + r.seconds.toFixed(1) + ' s');
  if (andMake && fileLevel() !== 'block') await startMake();
}
function bootLink() {
  const u = $('#ytUrl');
  ['input', 'change'].forEach((ev) => u.addEventListener(ev, renderLink));
  $('#ytClear').addEventListener('click', () => { u.value = ''; renderLink(); u.focus(); });
  $('#ytPreviewBtn').addEventListener('click', toggleLinkPreview);
  ['#ytChoose', '#pickBtn', '#btnReplace', '#urlChoose'].forEach((id) => $(id).addEventListener('click', openPicker));
  $('#urlGo').addEventListener('click', () => getFromUrl(true));
  $('#urlCancel').addEventListener('click', () => { if (st.fetching) st.fetching.abort(); });
  renderGuide();
  renderLink();
}
function boot() {
  buildSteps();
  bootLink();
  $('#model').innerHTML = Object.entries(MODELS).map(([k, v]) => '<option value="' + k + '"' + (k === 'base.en' ? ' selected' : '') + '>' + esc(v.label) + '</option>').join('');
  $('#file').addEventListener('change', () => { st.urlFile = null; st.urlInfo = null; onFileChosen(); });
  $('#lenSec').addEventListener('input', () => { st.lenTouched = true; });
  $('#btnRun').addEventListener('click', () => start({}));
  $('#btnMake').addEventListener('click', startMake);
  $('#btnShareAll').addEventListener('click', shareAll);
  bootYamnetUi();
  $('#btnCancel').addEventListener('click', cancel);
  $('#vid').addEventListener('timeupdate', () => { const v = $('#vid'); if (stopAt !== null && v.currentTime >= stopAt) { v.pause(); stopAt = null; } });
  $('#btnCopy').addEventListener('click', async () => {
    const t = $('#report').value + (run && run.diagText ? '\n\n' + run.diagText : '');      // the long sound-model tables are added here only
    try { await navigator.clipboard.writeText(t); $('#btnCopy').textContent = 'Copied ✓'; }
    catch (_) { if (run && run.diagText) $('#report').value = t; $('#report').select(); $('#btnCopy').textContent = 'Select all and copy manually'; }      // fallback only: the box then holds the long tables too, so a manual copy is complete
    setTimeout(() => { $('#btnCopy').textContent = 'Copy report'; }, 2500);
  });
  document.querySelectorAll('input[name=mine],input[name=xplay],input[name=xsync],input[name=xsave]').forEach((r) => r.addEventListener('change', () => { if (run && !st.running) buildReport(run.ok, run.err); }));
  $('#btnExport').addEventListener('click', startExport);
  $('#btnExportCancel').addEventListener('click', cancelExport);
  $('#btnSelAll').addEventListener('click', () => { document.querySelectorAll('[data-pick]').forEach((b) => { b.checked = true; }); syncExportUi(); });
  $('#btnSelNone').addEventListener('click', () => { document.querySelectorAll('[data-pick]').forEach((b) => { b.checked = false; }); syncExportUi(); });
  document.addEventListener('visibilitychange', onVisibility);
  // a normal reload/close also fires "hidden" right before pagehide: do not mistake that for the app being backgrounded
  window.addEventListener('pagehide', () => {
    if (!st.running && !st.exporting) return;
    const own = flag.hiddenSince && Date.now() - flag.hiddenSince < 300;
    patchFlag(Object.assign({ unloaded: true }, own ? { hiddenNow: false, hiddenSince: null, hiddenCount: Math.max(0, (flag.hiddenCount || 0) - 1) } : {}));
  });
  showRecovery();
  window.__highlightsTest = { get run() { return run; }, get exp() { return run && run.exp; } };
}
boot();
