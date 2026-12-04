// REAL-AUDIO smoke test. Uses the few real recordings that happen to exist on the machine running the tests (LibreOffice's gallery sound effects:
// animals, nature, train, applause …). Skipped when they are not there. These are short (1–9 s) sound EFFECTS, not phone videos, and none contains speech.
// It checks ONE thing: real non-speech recordings never start the speech recogniser. It does NOT measure how well sounds are labelled (they are often
// labelled wrongly — the label is only a heuristic) and says nothing about speech detection on real speech: no real speech recording was available.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { classifyAudio, decideAsr } from '../audio-class.js';

const DIR = '/usr/lib/libreoffice/share/gallery/sounds/', NAMES = ['horse', 'cow', 'nature1', 'nature2', 'strom', 'train', 'applause', 'explos', 'falling', 'gong', 'space', 'wallewal'];
const present = NAMES.filter((n) => existsSync(DIR + n + '.wav'));
test('REAL non-speech sound effects (animals, nature, train, applause…): speech recognition is never started and the label never claims speech', { skip: present.length < 4 ? 'real sample files not available here' : false }, () => {
  const table = [];
  for (const n of present) {
    const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', DIR + n + '.wav', '-ac', '1', '-ar', '16000', '-f', 'f32le', '-'], { maxBuffer: 1 << 28 });
    const x = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength - (raw.byteLength % 4))), r = classifyAudio(x);
    table.push(n + ':' + r.overall + '/' + r.speech.verdict);
    assert.equal(decideAsr(r).runAsr, false, n + ' must not start speech recognition (' + r.overall + ', ' + r.speech.verdict + ')');
    assert.ok(!['speech', 'mixed'].includes(r.overall), n + ' labelled ' + r.overall);
  }
  console.log('REAL-AUDIO (' + present.length + ' files, labels are heuristics): ' + table.join(' '));
});
