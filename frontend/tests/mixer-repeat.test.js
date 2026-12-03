import assert from 'node:assert/strict';
import { test } from 'node:test';

import { renderImpulse } from '../js/audio/reverb.js';
import { buildExportPayload } from '../js/core/export.js';
import { parseProjectFile, serializeProjectFile } from '../js/core/project-file.js';
import { defaultSettings, sanitizeSettings } from '../js/core/project.js';
import { Sequence } from '../js/core/sequence.js';
import { audibleVolumes } from '../js/core/volume.js';

const BAR = 48;
const shape = (seq) => seq.toJSON().map((n) => [n.instrument, n.midi, n.start, n.duration]).sort((a, b) => a[2] - b[2] || a[1] - b[1]);

// ------------------------------------------------------------------ repetir compassos
test('repetir compassos copia todos os instrumentos e empurra o que vem depois', () => {
  const seq = new Sequence(4 * BAR);
  seq.addNote({ instrument: 'drums', midi: 62, start: 0, duration: 3 });
  seq.addNote({ instrument: 'piano', midi: 60, start: 12, duration: 12 });
  seq.addNote({ instrument: 'piano', midi: 72, start: BAR, duration: 12 });
  assert.deepEqual(seq.repeatRange(0, BAR, 2), { copied: 4, pushed: 1 });
  assert.deepEqual(shape(seq), [
    ['drums', 62, 0, 3], ['piano', 60, 12, 12],
    ['drums', 62, BAR, 3], ['piano', 60, BAR + 12, 12],
    ['drums', 62, 2 * BAR, 3], ['piano', 60, 2 * BAR + 12, 12],
    ['piano', 72, 3 * BAR, 12],
  ]);
});

test('nota que passa do fim do trecho é cortada na emenda e a última cópia fica com a sobra', () => {
  const seq = new Sequence(4 * BAR);
  seq.addNote({ instrument: 'lofi', midi: 60, start: 36, duration: 24 }); // 12 ticks dentro do compasso 2
  seq.repeatRange(0, BAR, 1);
  assert.deepEqual(shape(seq), [['lofi', 60, 36, 12], ['lofi', 60, BAR + 36, 24]]);
});

test('nota que já vinha soando antes do trecho continua soando nas cópias', () => {
  const seq = new Sequence(4 * BAR);
  seq.addNote({ instrument: 'lofi', midi: 60, start: 0, duration: 3 * BAR });
  seq.repeatRange(BAR, 2 * BAR, 1);
  assert.deepEqual(shape(seq), [['lofi', 60, 0, 2 * BAR], ['lofi', 60, 2 * BAR, 2 * BAR]]); // total: 4 compassos
});

test('pausas também são copiadas; trecho vazio não muda nada', () => {
  const seq = new Sequence(4 * BAR);
  seq.addRest({ instrument: 'piano', midi: 60, start: 0, duration: BAR });
  seq.addNote({ instrument: 'piano', midi: 60, start: 3 * BAR, duration: 12 });
  const before = JSON.stringify(seq.toJSON());
  assert.deepEqual(seq.repeatRange(BAR, 2 * BAR, 1), { copied: 0, pushed: 0 });
  assert.equal(JSON.stringify(seq.toJSON()), before);
  seq.repeatRange(0, BAR, 1);
  assert.equal(seq.toJSON().filter((n) => n.kind === 'rest').length, 2);
  assert.throws(() => seq.repeatRange(BAR, BAR, 1));
  assert.throws(() => seq.repeatRange(0, BAR, 0));
});

// ------------------------------------------------------------------ mudo e solo
test('mudo silencia; com solo só os escolhidos soam; mudo vence o solo', () => {
  const volumes = { piano: 100, drums: 60, bass: 80 };
  assert.deepEqual(audibleVolumes(volumes), volumes);
  assert.deepEqual(audibleVolumes(volumes, ['drums']), { piano: 100, drums: 0, bass: 80 });
  assert.deepEqual(audibleVolumes(volumes, [], ['drums', 'bass']), { piano: 0, drums: 60, bass: 80 });
  assert.deepEqual(audibleVolumes(volumes, ['drums'], ['drums']), { piano: 0, drums: 0, bass: 0 });
});

// ------------------------------------------------------------------ reverb
test('reverb vai para o arquivo de projeto e volta igual; arquivo antigo abre seco', () => {
  const settings = { ...defaultSettings(), reverbs: { ...defaultSettings().reverbs, lofi: 35 } };
  const text = serializeProjectFile(settings, []);
  assert.match(text, /\[reverb\][^\n]*\npiano\s+= 0/);
  assert.deepEqual(parseProjectFile(text).settings, settings);
  const old = parseProjectFile('[projeto]\nversao = 5\n[piano]\n1.1  C4  1\n');
  assert.deepEqual(old.settings.reverbs, defaultSettings().reverbs);
  assert.match(parseProjectFile('[reverb]\nlofi = 101\n').errors[0], /reverb de lofi 101 fora da faixa/);
});

test('reverb salvo é saneado e só vai para a API quando está ligado', () => {
  assert.equal(sanitizeSettings({ reverbs: { lofi: 999, bass: 'x' } }).reverbs.lofi, 100);
  const seq = new Sequence(192);
  seq.addNote({ instrument: 'piano', midi: 60, start: 0, duration: 12 });
  seq.addNote({ instrument: 'lofi', midi: 60, start: 0, duration: 12 });
  const settings = { ...defaultSettings(), reverbs: { ...defaultSettings().reverbs, lofi: 35 } };
  const byInstrument = Object.fromEntries(buildExportPayload(seq, settings).payload.events.map((e) => [e.instrument, e]));
  assert.equal(byInstrument.lofi.reverb, 0.35);
  assert.equal('reverb' in byInstrument.piano, false);
});

test('resposta do reverb: energia 1 e as mesmas amostras do servidor (paridade)', () => {
  const impulse = renderImpulse(44100);
  assert.equal(impulse.length, 79380);
  assert.ok(Math.abs(impulse.reduce((sum, v) => sum + v * v, 0) - 1) < 1e-5);
  // Os mesmos valores estão em backend/tests/test_reverb.py.
  const expected = { 700: 0.0030378839, 1000: -0.0006117327, 5000: 0.0088720182, 20000: 0.0019696495 };
  for (const [i, value] of Object.entries(expected)) assert.ok(Math.abs(impulse[i] - value) < 1e-8, `amostra ${i}`);
});
