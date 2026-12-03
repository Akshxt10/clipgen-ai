// SYNTHETIC test sounds (16 kHz mono Float32). Nothing here is a real recording.
// "speech-like" is a crude source-filter model (pulse train with a gliding pitch, vowel formants, syllable rhythm, pauses, fricative bursts);
// "music-like" is chords with harmonics, a beat and a melody; the noises are white / pink / wind / rain / hum / footsteps.
// They exist so the classifier and the speech gate can be tested deterministically. They prove the code does what it says on these signals,
// NOT that it classifies real-world recordings correctly — that has not been tested.
export const RATE = 16000;

export function rng(seed) {                       // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const gauss = (r) => { let u = 0; for (let i = 0; i < 6; i++) u += r(); return (u - 3) * 1.4142; };   // ≈ N(0,1)
const db = (x) => Math.pow(10, x / 20);
export function rmsDbOf(x) { let a = 0; for (let i = 0; i < x.length; i++) a += x[i] * x[i]; return 10 * Math.log10(a / Math.max(1, x.length) + 1e-20); }
export function setLevel(x, targetDb) { const g = db(targetDb - rmsDbOf(x)); for (let i = 0; i < x.length; i++) x[i] *= g; return x; }
export function mix(...parts) {                    // [signal, gainDb] pairs; length = longest
  const n = Math.max(...parts.map(([s]) => s.length)), out = new Float32Array(n);
  for (const [s, g = 0] of parts) { const k = db(g); for (let i = 0; i < s.length; i++) out[i] += s[i] * k; }
  return out;
}
export const concat = (...xs) => { const n = xs.reduce((a, x) => a + x.length, 0), o = new Float32Array(n); let p = 0; for (const x of xs) { o.set(x, p); p += x.length; } return o; };
export const zeros = (sec) => new Float32Array(Math.round(sec * RATE));
export const digitalSilence = zeros;

/* ---- noises ---- */
export function white(sec, seed = 1, levelDb = -30) { const r = rng(seed), x = new Float32Array(Math.round(sec * RATE)); for (let i = 0; i < x.length; i++) x[i] = gauss(r); return setLevel(x, levelDb); }
export function pink(sec, seed = 1, levelDb = -30) {
  const r = rng(seed), x = new Float32Array(Math.round(sec * RATE)); let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < x.length; i++) { const w = gauss(r); b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852; b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898; x[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362; b6 = w * 0.115926; }
  return setLevel(x, levelDb);
}
export function wind(sec, seed = 1, levelDb = -35, cutoff = 700) {        // low-passed noise whose strength drifts slowly (gusts)
  const r = rng(seed), x = new Float32Array(Math.round(sec * RATE)), a = Math.exp(-2 * Math.PI * cutoff / RATE); let y1 = 0, y2 = 0;
  const g1 = 0.15 + 0.2 * r(), g2 = 0.4 + 0.3 * r(), p1 = r() * 6.28, p2 = r() * 6.28;
  for (let i = 0; i < x.length; i++) { const t = i / RATE, gust = 0.55 + 0.3 * Math.sin(2 * Math.PI * g1 * t + p1) + 0.15 * Math.sin(2 * Math.PI * g2 * t + p2); y1 = a * y1 + (1 - a) * gauss(r); y2 = a * y2 + (1 - a) * y1; x[i] = y2 * gust; }
  return setLevel(x, levelDb);
}
export function rain(sec, seed = 1, levelDb = -32) {                       // hiss + random crackle
  const r = rng(seed), x = new Float32Array(Math.round(sec * RATE)); let hp = 0, prev = 0;
  for (let i = 0; i < x.length; i++) { const w = gauss(r); hp = 0.9 * (hp + w - prev); prev = w; x[i] = 0.5 * hp + (r() < 0.0015 ? gauss(r) * 4 : 0); }
  return setLevel(x, levelDb);
}
export function hum(sec, seed = 1, levelDb = -35, f = 50) {                // mains / engine hum with a little noise
  const r = rng(seed), x = new Float32Array(Math.round(sec * RATE));
  for (let i = 0; i < x.length; i++) { const t = i / RATE; x[i] = Math.sin(2 * Math.PI * f * t) + 0.5 * Math.sin(2 * Math.PI * 2 * f * t) + 0.3 * Math.sin(2 * Math.PI * 3 * f * t) + 0.15 * gauss(r); }
  return setLevel(x, levelDb);
}
export function footsteps(sec, seed = 1, levelDb = -32, perSec = 1.8) {     // soft thumps (damped low sine) + rustle: something walking on ground
  const r = rng(seed), x = new Float32Array(Math.round(sec * RATE)), bed = wind(sec, seed + 7, levelDb - 8, 2500);
  for (let i = 0; i < x.length; i++) x[i] = bed[i];
  for (let t = 0.3 + r() * 0.3; t < sec; t += (1 / perSec) * (0.8 + 0.4 * r())) {
    const f = 70 + 40 * r(), a = 0.8 + 0.4 * r(), n = Math.round(0.18 * RATE), s0 = Math.round(t * RATE);
    for (let k = 0; k < n && s0 + k < x.length; k++) x[s0 + k] += a * Math.sin(2 * Math.PI * f * k / RATE) * Math.exp(-k / (0.04 * RATE)) * 0.5;
  }
  return setLevel(x, levelDb);
}

/* ---- speech-like ---- */
const VOWELS = [[730, 1090, 2440], [270, 2290, 3010], [300, 870, 2240], [530, 1840, 2480], [660, 1720, 2410]];
function resonator(f, bw) { const rr = Math.exp(-Math.PI * bw / RATE), th = 2 * Math.PI * f / RATE; return { a1: 2 * rr * Math.cos(th), a2: -rr * rr, g: 1 - rr, y1: 0, y2: 0 }; }
const step = (q, x) => { const y = q.g * x + q.a1 * q.y1 + q.a2 * q.y2; q.y2 = q.y1; q.y1 = y; return y; };
export function speechLike(sec, { seed = 1, f0 = 120, levelDb = -26, sylHz = 4.3, pauseMax = 0.9 } = {}) {
  const r = rng(seed), n = Math.round(sec * RATE), x = new Float32Array(n);
  let t = 0.15 + r() * 0.3, phase = 0, hpPrev = 0;
  while (t < sec - 0.2) {
    const nSyl = 3 + Math.floor(r() * 7), offset = (r() - 0.5) * 5;                                    // a phrase of 3–9 syllables
    for (let s = 0; s < nSyl && t < sec - 0.2; s++) {
      const dur = (0.6 + 0.8 * r()) / sylHz, v = VOWELS[Math.floor(r() * VOWELS.length)], scale = 0.9 + 0.2 * r();
      const fm = v.map((f, k) => resonator(f * scale, 80 + 40 * k));
      const glide = (r() - 0.5) * 3, fric = r() < 0.3, i0 = Math.round(t * RATE), len = Math.round(dur * RATE);
      for (let i = 0; i < len && i0 + i < n; i++) {
        const u = i / len, env = Math.pow(Math.sin(Math.PI * Math.min(1, u * 1.1)), 1.5);
        const st = offset + glide * (u - 0.5) - 1.2 * (t / sec), fr = f0 * Math.pow(2, st / 12);
        phase += fr / RATE; if (phase >= 1) phase -= 1;
        const src = (phase < 0.08 ? 1 : 0) - 0.08 + 0.02 * gauss(r);                                      // glottal-ish pulse train
        let y = 0; for (const q of fm) y += step(q, src * 30);
        let fr2 = 0; if (fric && u < 0.25) { const w = gauss(r); fr2 = 0.5 * (w - hpPrev) * (1 - u / 0.25); hpPrev = w; }
        x[i0 + i] += env * y + fr2 * 0.6;
      }
      t += dur + (r() < 0.2 ? 0.02 : 0);
    }
    t += 0.25 + r() * pauseMax;                                                                      // pause between phrases
  }
  return setLevel(x, levelDb);
}

/* ---- music-like ---- */
const CHORDS = [[261.6, 329.6, 392], [349.2, 440, 523.3], [392, 493.9, 587.3], [220, 261.6, 329.6]];
export function musicLike(sec, { seed = 1, bpm = 100, levelDb = -22, style = 'band' } = {}) {
  const r = rng(seed), n = Math.round(sec * RATE), x = new Float32Array(n), beat = 60 / bpm, shift = Math.pow(2, (r() * 6 - 3) / 12);
  const note = (f, t0, dur, amp) => { const s0 = Math.round(t0 * RATE), len = Math.round(dur * RATE); for (let i = 0; i < len && s0 + i < n; i++) { const t = i / RATE, env = Math.min(1, t / 0.02) * Math.exp(-t / (dur * 0.7)); let y = 0; for (let h = 1; h <= 6; h++) y += Math.sin(2 * Math.PI * f * h * t + h) / h; x[s0 + i] += amp * env * y; } };
  for (let b = 0, t = 0; t < sec; b++, t += beat * 4) {
    const ch = CHORDS[b % CHORDS.length];
    if (style === 'pad') { for (const f of ch) note(f * shift, t, beat * 4.2, 0.35); continue; }
    if (style === 'arp') { for (let k = 0; k < 8 && t + k * beat / 2 < sec; k++) note(ch[k % 3] * shift * (k > 5 ? 2 : 1), t + k * beat / 2, beat * 0.9, 0.5); continue; }
    for (const f of ch) note(f * shift, t, beat * 3.9, 0.25);
    for (let k = 0; k < 4; k++) {                                                                       // kick on every beat, hat on every half beat, melody on every beat
      const tk = t + k * beat, s0 = Math.round(tk * RATE);
      for (let i = 0; i < Math.round(0.18 * RATE) && s0 + i < n; i++) x[s0 + i] += 0.9 * Math.sin(2 * Math.PI * (55 + 80 * Math.exp(-i / (0.02 * RATE))) * i / RATE) * Math.exp(-i / (0.05 * RATE));
      note(ch[(k + b) % 3] * 2 * shift, tk, beat * 0.8, 0.3);
      for (let h = 0; h < 2; h++) { const sh = Math.round((tk + h * beat / 2) * RATE); for (let i = 0; i < Math.round(0.04 * RATE) && sh + i < n; i++) x[sh + i] += 0.25 * gauss(r) * Math.exp(-i / (0.01 * RATE)); }
    }
  }
  return setLevel(x, levelDb);
}
export function tone(sec, f = 300, levelDb = -22) { const x = new Float32Array(Math.round(sec * RATE)); for (let i = 0; i < x.length; i++) x[i] = Math.sin(2 * Math.PI * f * i / RATE); return setLevel(x, levelDb); }
