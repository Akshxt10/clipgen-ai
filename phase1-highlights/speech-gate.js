/*
  ClipGen AI · Phase 1 · speech gate (pure functions, no browser APIs).

  Why this exists (root cause, reproduced in tests/speech-gate.test.mjs):
    1. Whisper invents text on audio that has no speech: stock phrases and sound tags such as "[MUSIC PLAYING]", "[BLANK_AUDIO]",
       "Thank you." (it was trained on subtitled video).
    2. With WORD timestamps the tag arrives split over several chunks — "[MUSIC" and "PLAYING]" — and the page's existing filter
       (phase0-speech/captions.js, which is deliberately left untouched) only drops a chunk whose brackets open AND close in the same
       chunk. Both halves slipped through and became "2 words".
  What this module does, BEFORE the words are normalised:
    • removes sound tags even when split across chunks, and records them as "recogniser claims" — never as evidence (a "[MUSIC]" tag does
      not prove there is music; only the sound check can say what the audio is);
    • removes stock phrases / repetition loops ("thank you", "thanks for watching", "you you you", "subtitles by …") ONLY where the sound
      check says there is no speech-like sound under them; the same words inside real speech are kept;
    • returns a report of everything it removed, so nothing disappears silently.
*/
const OPEN = { '[': ']', '(': ')', '*': '*', '<': '>', '♪': '♪', '♫': '♫' };
const norm = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim();
const text = (c) => String((c && c.text) || '').trim();
const range = (c) => { const ts = (c && c.timestamp) || []; const s = Number(ts[0]), e = ts[1] === null || ts[1] === undefined ? NaN : Number(ts[1]); return [Number.isFinite(s) ? s : NaN, Number.isFinite(e) ? e : NaN]; };

export function tagKind(t) {
  const x = String(t).toLowerCase();
  if (/music|song|singing|♪|♫|instrumental|melody|piano|guitar|humming/.test(x)) return 'music';
  if (/blank|silence|silent|no audio|inaudible|no speech/.test(x)) return 'blank';
  if (/applaus|laugh|cheer|noise|sound|wind|rain|bird|dog|bark|footstep|static|cough|sigh|breath|crowd|engine|thunder/.test(x)) return 'sound';
  return 'other';
}

/** Finds sound tags, whole or split over up to 8 chunks. Returns { drop:Set(index), tags:[{text, kind, s, e}] }. */
export function findTags(chunks) {
  const drop = new Set(), tags = [];
  for (let i = 0; i < chunks.length; i++) {
    if (drop.has(i)) continue;
    const t = text(chunks[i]);
    if (!t) continue;
    if (/^[♪♫\s]+$/.test(t)) { drop.add(i); tags.push({ text: t, kind: 'music', s: range(chunks[i])[0], e: range(chunks[i])[1] }); continue; }
    const open = t[0], close = OPEN[open];
    if (!close) continue;
    // whole tag inside one chunk
    if (t.length > 1 && t.endsWith(close) && !(open === close && t.length < 3)) { drop.add(i); tags.push({ text: t, kind: tagKind(t), s: range(chunks[i])[0], e: range(chunks[i])[1] }); continue; }
    // split tag: runs on until a chunk that ends with the closer
    let j = i, joined = t, found = false;
    while (j + 1 < chunks.length && j - i < 8) {
      j++; const u = text(chunks[j]); joined += ' ' + u;
      if (u.endsWith(close)) { found = true; break; }
    }
    if (found) { for (let k = i; k <= j; k++) drop.add(k); tags.push({ text: joined, kind: tagKind(joined), s: range(chunks[i])[0], e: range(chunks[j])[1] }); i = j; continue; }
    // an opener that never closes, written like a tag ([MUSIC, [BLANK_AUDIO, (SILENCE): drop only that chunk
    if (/^[\[(<][A-Z_ ]{3,}$/.test(t)) { drop.add(i); tags.push({ text: t, kind: tagKind(t), s: range(chunks[i])[0], e: range(chunks[i])[1] }); }
  }
  return { drop, tags };
}

const STOCK = [
  /^(thank you|thanks|thank you very much|thank you so much|thanks a lot|thanks so much)( for (watching|listening|joining|your attention|having me))?( guys| everyone| folks| all)?$/,
  /^(bye|bye bye|goodbye|good bye|see you|see you next time|see you later|see you soon|see you in the next video|see you in the next one)$/,
  /^(you|so|oh|okay|ok|yeah|uh|um|hmm|mm|the|and|i|i'm sorry|sorry|yes|no|right|well)$/,
  /^(please )?(like and )?subscribe( to (my|the) channel)?$/,
  /^(hello|hi|hey)( everyone| guys| there)?( welcome( back)?( to (my|the|our) channel)?)?$/,
  /^welcome (back )?to (my|the|our) channel$/,
  /^(subtitles?|captions?|transcribed|translated) (by|from) .*$/, /amara org/, /^www .*$/,
  /^(music|applause|laughter|silence|blank audio)$/,
  /^(we'?ll be right back|to be continued|stay tuned)$/
];
export const isStock = (n) => !!n && (STOCK.some((re) => re.test(n)) || /^(\S+)( \1){2,}$/.test(n));        // …or the same word three times in a row ("you you you")

/** how speech-like the sound check found it to be over [s,e] (±0.5 s) */
export function underSound(sound, s, e) {
  if (!sound || !Array.isArray(sound.windows) || !sound.windows.length || !Number.isFinite(s)) return null;
  const a = s - 0.5, b = (Number.isFinite(e) ? e : s) + 0.5, w = sound.windows.filter((x) => x.t >= a - 0.25 && x.t <= b + 0.25);
  if (!w.length) return null;
  return { speech: w.reduce((x, y) => x + y.speech, 0) / w.length, silence: w.filter((x) => x.cls === 'silence').length / w.length, n: w.length };
}

/**
 * filterTranscript(chunks, sound?) → { chunks, removed:{tags, stock}, claims:{musicTags, blankTags, soundTags, otherTags}, lines:[…] }
 * `chunks` are the recogniser's raw word chunks [{text, timestamp:[s,e]}]; the result has the same shape, without the removed ones.
 * Without a sound check (sound == null) only sound tags are removed; stock phrases are kept (nothing can show they are invented).
 */
export function filterTranscript(chunks, sound) {
  const list = Array.isArray(chunks) ? chunks : [];
  const { drop, tags } = findTags(list);
  // group what is left into runs (a full stop or a pause > 1.2 s ends a run) and test each run against the stock phrases
  const stock = [];
  let run = [];
  const flush = () => {
    if (!run.length) return;
    const n = norm(run.map((i) => text(list[i])).join(' '));
    if (isStock(n) && sound) {
      const s = range(list[run[0]])[0], e = range(list[run[run.length - 1]])[1], u = underSound(sound, s, e);
      // removed only if the sound under it is not speech-like (or is practically silent)
      if (u && (u.speech < 0.4 || u.silence >= 0.8)) { run.forEach((i) => drop.add(i)); stock.push({ text: run.map((i) => text(list[i])).join(' '), s, e, speechScore: Math.round(u.speech * 100) / 100 }); }
    }
    run = [];
  };
  let prevEnd = NaN;
  for (let i = 0; i < list.length; i++) {
    if (drop.has(i)) { flush(); continue; }
    const [s, e] = range(list[i]);
    if (run.length && Number.isFinite(prevEnd) && Number.isFinite(s) && s - prevEnd > 1.2) flush();
    run.push(i); prevEnd = Number.isFinite(e) ? e : s;
    if (/[.!?…]["')\]]*$/.test(text(list[i]))) flush();
  }
  flush();
  const kept = list.filter((_, i) => !drop.has(i));
  const claims = { musicTags: tags.filter((t) => t.kind === 'music').length, blankTags: tags.filter((t) => t.kind === 'blank').length, soundTags: tags.filter((t) => t.kind === 'sound').length, otherTags: tags.filter((t) => t.kind === 'other').length };
  const lines = [];
  if (tags.length) lines.push('Removed ' + tags.length + ' sound tag(s) the recogniser wrote (' + tags.slice(0, 4).map((t) => '“' + t.text + '”').join(', ') + (tags.length > 4 ? ' …' : '') + '). These are the recogniser\'s guesses, not evidence of what the audio contains.');
  if (stock.length) lines.push('Removed ' + stock.length + ' stock phrase(s) over sound that is not speech-like (' + stock.slice(0, 4).map((t) => '“' + t.text + '”').join(', ') + (stock.length > 4 ? ' …' : '') + '): the recogniser tends to invent these.');
  return { chunks: kept, removed: { tags, stock }, claims, lines, before: list.length, after: kept.length };
}

/** The analysis object for a video with no credible speech: nothing is listed, and the page says why (no loudness-only "guesses" from noise). */
export function noSpeechResult({ sound, decision, scenes = 0, gate = null, asrRan = false }) {
  const why = [];
  why.push(asrRan ? 'No usable speech was found: ' + (gate && gate.lines.length ? 'what the recogniser wrote was removed (see below), and ' : '') + 'the audio does not contain enough speech to build highlights from.' : (decision && decision.reason) || 'No credible speech was found.');
  why.push('Highlights for videos without speech would have to come from what happens in the picture. That is not available yet, so nothing is listed. Loudness and picture change are not treated as proof of a highlight.');
  return { mode: 'no-speech', clips: [], weak: [], coherent: [], pool: [], stats: { units: 0, candidates: 0, words: 0, scenes, note: why[0], why, sound: { overall: sound && sound.overall, confidence: sound && sound.confidence } } };
}
