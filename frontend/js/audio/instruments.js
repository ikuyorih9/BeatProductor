/**
 * Instrumentos sintetizados com a Web Audio API.
 *
 * Cada função cria os nós de UMA nota e devolve uma "voz":
 *   { output: AudioNode, sources: AudioScheduledSourceNode[], endTime: number }
 * `output` deve ser conectado pelo motor (engine.js); `endTime` é quando a voz silencia.
 *
 * Os timbres espelham a síntese do backend (backend/app/audio/instruments.py)
 * para que a pré-escuta e o arquivo exportado soem parecidos.
 */
import { drumPieceForMidi, midiToFrequency } from '../core/music.js';

const MIN_GAIN = 0.0001;

/** Envelope ADSR num GainNode. Retorna o instante em que o release termina. */
function applyAdsr(param, { start, end, attack, decay, sustain, release, peak }) {
  const attackEnd = start + attack;
  param.setValueAtTime(0, start);
  param.linearRampToValueAtTime(peak, attackEnd);
  param.setTargetAtTime(peak * sustain, attackEnd, decay / 3);
  const releaseStart = Math.max(end, attackEnd);
  param.setTargetAtTime(0, releaseStart, release / 4);
  return releaseStart + release * 1.5;
}

function oscillator(ctx, type, frequency, detuneCents = 0) {
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.value = frequency;
  osc.detune.value = detuneCents;
  return osc;
}

// ------------------------------------------------------------------ Piano
/** Piano acústico simulado: parciais senoidais com decaimento natural (mais rápido nos agudos). */
export function piano(ctx, { midi, when, duration }) {
  const frequency = midiToFrequency(midi);
  const output = ctx.createGain();
  const tone = ctx.createBiquadFilter();
  tone.type = 'lowpass';
  tone.frequency.value = Math.min(9000, frequency * 10);
  tone.connect(output);

  const partials = [[1, 1], [2, 0.42], [3, 0.2], [4, 0.1], [5, 0.05]];
  const sources = [];
  for (const [ratio, gain] of partials) {
    const partialFrequency = frequency * ratio * (1 + 0.0004 * ratio * ratio); // leve inarmonicidade
    if (partialFrequency >= ctx.sampleRate / 2) continue;
    const osc = oscillator(ctx, 'sine', partialFrequency);
    const partialGain = ctx.createGain();
    partialGain.gain.value = gain;
    osc.connect(partialGain).connect(tone);
    sources.push(osc);
  }

  const decay = Math.min(2.4, Math.max(0.35, 1.4 * Math.sqrt(261.63 / frequency)));
  const end = when + duration;
  const g = output.gain;
  g.setValueAtTime(0, when);
  g.linearRampToValueAtTime(0.42, when + 0.004);
  g.setTargetAtTime(MIN_GAIN, when + 0.004, decay / 2.5);
  g.setTargetAtTime(0, end, 0.05);
  const endTime = end + 0.35;
  return { output, sources, endTime };
}

// ------------------------------------------------------------------ Bateria
function noiseSource(ctx, noiseBuffer) {
  const source = ctx.createBufferSource();
  source.buffer = noiseBuffer;
  return source;
}

/**
 * Bumbo, caixa, chimbal fechado e chimbal aberto MODELADOS de gravações reais de uma bateria de rock
 * (ver docs/DIARIO_DE_CODIFICACAO.md, 2026-11-29). Cada peça é uma soma de componentes, cada um com o
 * seu envelope ajustado por mínimos quadrados à gravação:
 *   ['glide', de Hz, para Hz, s, env] — seno com queda de afinação exponencial (o corpo do bumbo);
 *   ['tone', Hz, env]                  — seno (modos da pele);
 *   ['band', Hz, Q, env]               — ruído branco por DOIS filtros passa-faixa iguais: esteira, metal, batida.
 * env = [nível, ataque s, sustentação s, fração rápida, queda rápida dB/s, queda lenta dB/s]. Onde a gravação
 * era cortada (caixa, chimbal aberto), a queda lenta continua até -60 dB: o som dura em vez de parar.
 * `duration` = quando a peça chega a -60 dB; `gain` = calibração de volume.
 * Espelha backend DRUM_MODELS — as duas implementações fazem a mesma conta.
 */
export const DRUM_MODELS = Object.freeze({
  kick: { gain: 0.96, duration: 0.89, parts: [
    ['glide', 100, 37, 0.068, [0.6142, 0.005999, 0.09235, 0.9949, 472.6, 37.48]],
    ['tone', 60, [0.08144, 0.006, 0.1447, 0.01877, 13180.0, 56.94]],
    ['tone', 88, [0.07065, 0.006, 0.15, 0.887, 271.0, 30.0]],
    ['band', 250, 2, [3.143, 0.001581, 0.004981, 0.8989, 560.6, 80.0]],
    ['band', 400, 2, [0.5592, 0.002456, 0.003936, 0.9012, 423.9, 80.0]],
    ['band', 700, 2, [0.3387, 0.003339, 0.002721, 0.9824, 245.3, 40.03]],
    ['band', 1200, 2, [0.3703, 0.0008776, 0.003714, 0.9802, 208.0, 48.39]],
    ['band', 2000, 2, [0.5382, 0.0002553, 0.008979, 0.8596, 986.7, 133.7]],
    ['band', 3200, 2, [0.6246, 0.005567, 0.00693, 0.8874, 934.7, 135.0]],
    ['band', 5000, 2, [0.5225, 0.0004775, 0.00307, 0.9062, 856.0, 133.8]],
    ['band', 8000, 2, [0.03801, 0.0007451, 0.001397, 0.9856, 217.1, 30.0]],
    ['band', 12000, 2, [0.002512, 0.0002026, 0.0002947, 0.9734, 215.2, 30.0]],
  ] },
  snare: { gain: 0.447, duration: 0.96, parts: [
    ['tone', 166, [0.911, 0.001756, 0.002371, 0.03341, 5861.0, 189.3]],
    ['tone', 238, [0.03746, 0.001747, 0.15, 0.02454, 106.2, 45.98]],
    ['band', 190, 12, [19.49, 0.006, 0.01, 0.0001234, 90.68, 86.36]],
    ['band', 340, 6, [11.16, 0.006, 0.01, 0.8125, 498.1, 95.73]],
    ['band', 463, 8, [4.19, 0.006, 0.01, 0.6042, 1857.0, 47.66]],
    ['band', 700, 2.5, [1.12, 0.006, 0.01, 0.6565, 1464.0, 80.23]],
    ['band', 1000, 2.5, [1.69, 0.0009682, 0.005225, 0.5766, 25860.0, 86.06]],
    ['band', 1400, 2.5, [1.212, 0.0006148, 0.005007, 0.3866, 24730.0, 82.29]],
    ['band', 2000, 2.5, [0.8243, 0.004165, 0.004946, 0.4146, 21970.0, 73.15]],
    ['band', 2800, 2.5, [1.111, 0.005771, 0.004681, 0.5743, 18740.0, 64.76]],
    ['band', 4000, 2.5, [0.5539, 0.0004543, 0.005007, 0.2802, 17300.0, 57.49]],
    ['band', 5600, 2.5, [0.63, 0.0004537, 0.005, 0.3679, 15660.0, 52.03]],
    ['band', 8000, 2.5, [0.7206, 0.0003831, 0.00432, 0.6453, 12850.0, 42.69]],
    ['band', 11000, 2.5, [0.3029, 0.0002891, 0.003919, 0.4511, 12040.0, 40.0]],
    ['band', 15000, 2.5, [0.101, 0.005809, 5.902e-08, 0.0003808, 12040.0, 40.0]],
  ] },
  hihat: { gain: 0.1871, duration: 0.51, parts: [
    ['band', 300, 2.5, [2.095, 0.0075, 0.004413, 0.8575, 242.9, 60.91]],
    ['band', 420, 2.5, [1.078, 0.003955, 0.0006299, 0.9988, 118.7, 118.7]],
    ['band', 600, 2.5, [0.8743, 0.001974, 0.07701, 0.9999, 171.9, 171.7]],
    ['band', 850, 2.5, [1.104, 0.002309, 0.002499, 0.9999, 150.2, 75.23]],
    ['band', 1200, 2.5, [1.186, 0.00212, 0.001037, 0.9964, 145.6, 145.6]],
    ['band', 1700, 2.5, [2.227, 0.0003585, 0.00154, 0.7703, 725.1, 125.4]],
    ['band', 2400, 2.5, [2.282, 0.001935, 0.001955, 0.7524, 748.5, 137.4]],
    ['band', 3400, 2.5, [2.56, 0.002144, 0.0005403, 0.8621, 557.4, 131.7]],
    ['band', 4800, 2.5, [1.755, 0.00214, 0.0191, 0.935, 500.1, 104.3]],
    ['band', 6700, 2.5, [1.292, 0.001654, 0.0251, 0.9621, 425.0, 82.95]],
    ['band', 9500, 2.5, [1.712, 0.002072, 0.02654, 0.937, 494.7, 130.9]],
    ['band', 13000, 2.5, [1.736, 0.001717, 0.0347, 0.9581, 608.9, 139.4]],
    ['band', 17000, 2.5, [0.474, 0.0003585, 0.06042, 0.9293, 1286.0, 198.0]],
  ] },
  hihat_open: { gain: 0.224, duration: 2.08, parts: [
    ['band', 654, 15, [1.498, 0.006, 0.15, 0.0001234, 31.5, 30.0]],
    ['band', 738, 15, [1.928, 0.006, 0.15, 0.4858, 130.1, 30.0]],
    ['band', 3450, 15, [1.26, 0.006, 0.15, 0.0001234, 31.5, 30.0]],
    ['band', 500, 2.5, [0.4098, 0.0006531, 0.15, 0.3399, 728.8, 30.0]],
    ['band', 700, 2.5, [1.364, 0.006, 0.15, 0.3861, 416.0, 30.0]],
    ['band', 1000, 2.5, [1.22, 0.004401, 0.08278, 0.1579, 9018.0, 30.0]],
    ['band', 1400, 2.5, [1.429, 0.004129, 0.055, 0.2497, 4312.0, 30.0]],
    ['band', 2000, 2.5, [1.442, 0.0002184, 0.01385, 0.2378, 9030.0, 30.0]],
    ['band', 2800, 2.5, [1.228, 0.0009064, 0.1066, 0.0001234, 9030.0, 30.0]],
    ['band', 4000, 2.5, [1.303, 0.002646, 0.15, 0.0001234, 31.5, 30.0]],
    ['band', 5600, 2.5, [1.389, 0.0004299, 0.1349, 0.0001234, 31.5, 30.0]],
    ['band', 8000, 2.5, [1.686, 0.005299, 0.102, 0.0001234, 9030.0, 30.0]],
    ['band', 11000, 2.5, [1.756, 0.005561, 0.1137, 0.0001234, 9030.0, 30.0]],
    ['band', 15000, 2.5, [1.508, 0.005772, 0.08472, 0.2067, 9030.0, 30.0]],
  ] },
});

/** Envelope de um componente no instante `t` (s) (= backend drum_envelope). */
export function drumEnvelope([level, attack, hold, fast, fastDb, slowDb], t) {
  const after = Math.max(t - hold, 0);
  const decay = (1 - fast) * 10 ** (-slowDb * after / 20) + fast * 10 ** (-fastDb * after / 20);
  return level * Math.min(1, t / attack) * decay;
}

/** Ruído branco em [-1, 1) pelo gerador mulberry32 com semente (= backend seeded_noise, amostra por amostra). */
export function seededNoise(length, seed) {
  const out = new Float64Array(length);
  let a = seed >>> 0;
  for (let i = 0; i < length; i += 1) {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    out[i] = (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  }
  return out;
}

/** Semente do ruído de cada peça modelada (= backend _MODEL_SEEDS). */
export const MODEL_SEEDS = Object.freeze({ kick: 3, snare: 1, hihat: 2, hihat_open: 11 });

/** Passa-faixa biquad (fórmula do BiquadFilterNode, ganho 0 dB no centro), forma direta II transposta como o lfilter. */
function bandpassInPlace(signal, freq, q, sampleRate) {
  const w0 = (2 * Math.PI * freq) / sampleRate;
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  const b0 = alpha / a0;
  const b2 = -alpha / a0;
  const a1 = (-2 * Math.cos(w0)) / a0;
  const a2 = (1 - alpha) / a0;
  let z1 = 0;
  let z2 = 0;
  for (let i = 0; i < signal.length; i += 1) {
    const x = signal[i];
    const y = b0 * x + z1;
    z1 = -a1 * y + z2;
    z2 = b2 * x - a2 * y;
    signal[i] = y;
  }
}

/**
 * Amostras de uma peça modelada, calculadas UMA vez: todo golpe toca exatamente a mesma amostra
 * (som determinístico) e igual à do servidor (backend _modeled, conferido pelos testes de paridade).
 */
export function renderModeledPiece(id, sampleRate) {
  const { duration, gain, parts } = DRUM_MODELS[id];
  const n = Math.floor(duration * sampleRate);
  const noise = seededNoise(n, MODEL_SEEDS[id]);
  const out = new Float64Array(n);
  const band = new Float64Array(n);
  for (const part of parts) {
    const env = part[part.length - 1];
    if (part[0] === 'band') {
      band.set(noise);
      bandpassInPlace(band, part[1], part[2], sampleRate);
      bandpassInPlace(band, part[1], part[2], sampleRate);
      for (let i = 0; i < n; i += 1) out[i] += band[i] * drumEnvelope(env, i / sampleRate);
    } else if (part[0] === 'glide') {
      const [, from, to, glide] = part;
      let phase = 0;
      for (let i = 0; i < n; i += 1) {
        const t = i / sampleRate;
        phase += (t < glide ? from * (to / from) ** (t / glide) : to) / sampleRate;
        out[i] += Math.sin(2 * Math.PI * phase) * drumEnvelope(env, t);
      }
    } else {
      for (let i = 0; i < n; i += 1) {
        const t = i / sampleRate;
        out[i] += Math.sin(2 * Math.PI * part[1] * t) * drumEnvelope(env, t);
      }
    }
  }
  const samples = new Float32Array(n);
  for (let i = 0; i < n; i += 1) samples[i] = out[i] * gain;
  // Termina exatamente em zero (5 ms de fade, como o _fade_tail do servidor).
  const fade = Math.min(n, Math.max(1, Math.floor(0.005 * sampleRate)));
  for (let k = 0; k < fade; k += 1) samples[n - fade + k] *= fade === 1 ? 0 : 1 - k / (fade - 1);
  return samples;
}

const modeledBuffers = new WeakMap(); // contexto de áudio → (peça → AudioBuffer)

function modeledBuffer(ctx, id) {
  if (!modeledBuffers.has(ctx)) modeledBuffers.set(ctx, new Map());
  const cache = modeledBuffers.get(ctx);
  if (!cache.has(id)) {
    const samples = renderModeledPiece(id, ctx.sampleRate);
    const buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate);
    buffer.copyToChannel(samples, 0);
    cache.set(id, buffer);
  }
  return cache.get(id);
}

/** Pré-calcula as peças modeladas (uma por tarefa, sem travar a tela) para o 1º golpe não atrasar. */
export function prepareDrums(ctx) {
  Object.keys(DRUM_MODELS).forEach((id, i) => setTimeout(() => modeledBuffer(ctx, id), 50 * (i + 1)));
}

function modeled(ctx, when, id) {
  const buffer = modeledBuffer(ctx, id);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  const output = ctx.createGain();
  source.connect(output);
  return { output, sources: [source], endTime: when + buffer.duration + 0.01 };
}

/**
 * Tons (surdo, tom 2, tom 1, rototons, octobans): seno com queda de afinação de `from` para `to` Hz e um estalo
 * curto de baqueta (ruído agudo) no ataque.
 */
export const TOMS = Object.freeze({
  floor_tom: { from: 120, to: 82, glide: 0.2, decay: 0.7 },
  tom2: { from: 165, to: 118, glide: 0.18, decay: 0.55 },
  tom1: { from: 220, to: 160, glide: 0.16, decay: 0.45 },
  // Rototons: tons sem casco, afinação mais aguda e queda de afinação bem audível.
  rototoms: { from: 290, to: 175, glide: 0.25, decay: 0.4 },
  // Octobans: tubos estreitos e agudos, curtos.
  octobans: { from: 340, to: 290, glide: 0.08, decay: 0.3 },
});

function tom(ctx, when, noiseBuffer, { from, to, glide, decay }) {
  const output = ctx.createGain();
  const osc = oscillator(ctx, 'sine', from);
  osc.frequency.setValueAtTime(from, when);
  osc.frequency.exponentialRampToValueAtTime(to, when + glide);
  const bodyGain = ctx.createGain();
  osc.connect(bodyGain).connect(output);
  bodyGain.gain.setValueAtTime(0, when);
  bodyGain.gain.linearRampToValueAtTime(0.8, when + 0.002);
  bodyGain.gain.exponentialRampToValueAtTime(0.001, when + decay);

  const stick = noiseSource(ctx, noiseBuffer);
  const highpass = ctx.createBiquadFilter();
  highpass.type = 'highpass';
  highpass.frequency.value = 2000;
  const stickGain = ctx.createGain();
  stick.connect(highpass).connect(stickGain).connect(output);
  stickGain.gain.setValueAtTime(0.12, when);
  stickGain.gain.exponentialRampToValueAtTime(0.001, when + 0.05);
  return { output, sources: [osc, stick], endTime: when + decay + 0.02 };
}

/** Frequências (Hz) das 6 ondas quadradas do timbre metálico dos pratos (estilo TR-808). */
export const METAL_FREQUENCIES = Object.freeze([205.3, 304.4, 369.6, 522.7, 540, 800]);

/**
 * Pratos: ondas quadradas desafinadas entre si (metal) + ruído, filtrados no agudo.
 * `scale` multiplica as frequências do metal (prato menor = mais agudo); `noiseCutoff` é o corte do ruído.
 */
export const CYMBALS = Object.freeze({
  ride: { metal: 0.3, metalCutoff: 5000, noise: 0.08, decay: 1.6 },
  crash: { metal: 0.2, metalCutoff: 6000, noise: 0.35, decay: 1.8 },
  // Splash: prato pequeno, agudo e curto.
  splash: { metal: 0.2, metalCutoff: 7000, noise: 0.3, decay: 0.7, scale: 1.4 },
  // China: metal mais grave e "sujo", com ruído mais encorpado.
  china: { metal: 0.35, metalCutoff: 2500, noise: 0.25, noiseCutoff: 3000, decay: 1.3, scale: 0.82 },
  // Stack: pratos empilhados — seco, áspero e bem curto.
  stack: { metal: 0.3, metalCutoff: 3500, noise: 0.4, noiseCutoff: 3500, decay: 0.35, scale: 1.27 },
});

function cymbal(ctx, when, noiseBuffer, { metal, metalCutoff, noise, decay, scale = 1, noiseCutoff = 5000 }) {
  const output = ctx.createGain();
  const metalHighpass = ctx.createBiquadFilter();
  metalHighpass.type = 'highpass';
  metalHighpass.frequency.value = metalCutoff;
  const metalGain = ctx.createGain();
  metalGain.gain.value = metal / METAL_FREQUENCIES.length;
  metalHighpass.connect(metalGain).connect(output);
  const sources = METAL_FREQUENCIES.map((frequency) => {
    const osc = oscillator(ctx, 'square', frequency * scale);
    osc.connect(metalHighpass);
    return osc;
  });

  const hiss = noiseSource(ctx, noiseBuffer);
  const noiseHighpass = ctx.createBiquadFilter();
  noiseHighpass.type = 'highpass';
  noiseHighpass.frequency.value = noiseCutoff;
  const noiseGain = ctx.createGain();
  noiseGain.gain.value = noise;
  hiss.connect(noiseHighpass).connect(noiseGain).connect(output);
  sources.push(hiss);

  output.gain.setValueAtTime(0, when);
  output.gain.linearRampToValueAtTime(1, when + 0.002);
  output.gain.exponentialRampToValueAtTime(0.001, when + decay);
  return { output, sources, endTime: when + decay + 0.02 };
}

/**
 * Percussão "afinada": soma de senos (`partials` = [Hz, nível]) com um único envelope de golpe,
 * mais ruído agudo opcional (`noise`, cortado em `noiseCutoff` Hz).
 */
export const PINGS = Object.freeze({
  // Bell: o sino (cúpula) do prato — ataque metálico e sustentação longa.
  bell: { partials: [[740, 0.45], [1716, 0.3], [2886, 0.18], [4100, 0.1]], decay: 1.3 },
  // Cowbell: as duas frequências clássicas (540 e 800 Hz) com seus 3º harmônicos.
  cowbell: { partials: [[540, 0.5], [800, 0.5], [1620, 0.17], [2400, 0.17]], decay: 0.35 },
  // Jam block: bloco de plástico — estalo seco e agudo.
  jam_block: { partials: [[880, 0.6], [2030, 0.25], [3200, 0.08]], decay: 0.12 },
  // Pandeirola: platinelas (senos bem agudos) + chiado de metal.
  tambourine: {
    partials: [[5400, 0.06], [6800, 0.06], [8100, 0.05], [9600, 0.05]], decay: 0.3, noise: 0.4, noiseCutoff: 6000,
  },
});

function ping(ctx, when, noiseBuffer, { partials, decay, noise = 0, noiseCutoff = 6000 }) {
  const output = ctx.createGain();
  const sources = partials.map(([frequency, level]) => {
    const osc = oscillator(ctx, 'sine', frequency);
    const gain = ctx.createGain();
    gain.gain.value = level;
    osc.connect(gain).connect(output);
    return osc;
  });
  if (noise > 0) {
    const hiss = noiseSource(ctx, noiseBuffer);
    const highpass = ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = noiseCutoff;
    const gain = ctx.createGain();
    gain.gain.value = noise;
    hiss.connect(highpass).connect(gain).connect(output);
    sources.push(hiss);
  }
  output.gain.setValueAtTime(0, when);
  output.gain.linearRampToValueAtTime(1, when + 0.001);
  output.gain.exponentialRampToValueAtTime(0.001, when + decay);
  return { output, sources, endTime: when + decay + 0.02 };
}

/** Bateria: cada tecla do kit é uma peça (ver DRUM_PIECES). Sons one-shot. */
export function drums(ctx, { midi, when }, { noiseBuffer }) {
  const id = drumPieceForMidi(midi)?.id;
  if (DRUM_MODELS[id]) return modeled(ctx, when, id);
  if (TOMS[id]) return tom(ctx, when, noiseBuffer, TOMS[id]);
  if (CYMBALS[id]) return cymbal(ctx, when, noiseBuffer, CYMBALS[id]);
  if (PINGS[id]) return ping(ctx, when, noiseBuffer, PINGS[id]);
  throw new Error(`a tecla ${midi} não faz parte da bateria`);
}

// ------------------------------------------------------------------ Baixo
/**
 * O baixo soa DUAS oitavas abaixo da tecla do grid: E3 no grid = E1 (41 Hz), a corda Mi solta de um
 * baixo de 4 cordas; B5 = B3. As teclas abaixo de E3 ficam desativadas (ver BASS_LOWEST_MIDI).
 */
export const BASS_TRANSPOSE = -24;

/**
 * Modelo medido de um baixo elétrico real (nota B1 de referência). Espelha BASS_MODEL do backend —
 * as duas implementações fazem a mesma conta.
 */
export const BASS_MODEL = Object.freeze({
  // Ajustados por mínimos quadrados à trajetória de cada harmônico na gravação de referência (erro de
  // 0,1 a 1,8 dB do 1º ao 5º harmônico). Nível de cada harmônico em dB relativos à fundamental —
  // quase nada acima do 6º: o baixo é escuro.
  harmonicsDb: Object.freeze([0, 3.1, -7.3, -8.3, -9.3, -21.3, -32.1, -33.3, -39.1, -32.3, -33.7, -35, -40, -45, -50, -55]),
  // Decaimento lento de cada harmônico (dB/s) no B1; notas mais agudas decaem mais rápido:
  // × (f0 / 61,7 Hz)^0,7 (cordas mais curtas/finas perdem energia mais depressa).
  decayDb: Object.freeze([1.5, 3.5, 0.5, 3, 5, 4.2, 6.8, 9.2, 8.2, 9.5, 10, 7, 12, 14, 16, 18]),
  decayRefHz: 61.7,
  decayExponent: 0.7,
  // Duas fases: parte de alguns harmônicos (o 2º e o 3º, sobretudo) some rápido logo após o ataque
  // (o "estalo" da corda) e o resto sustenta. Fração rápida de cada harmônico e a sua queda (dB/s).
  fastFraction: Object.freeze([0.05, 0.7, 0.85, 0, 0.05, 0.65, 0, 0.75, 0.6, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9]),
  fastDecayDb: 30,
  inharmonicity: 1.5e-4, // corda grossa: os harmônicos ficam levemente acima de k·f0
  toneHz: 1000, // captador/amplificador: corte suave nos agudos
  maxHz: 5000,
  attack: 0.003, // ataque do dedo, como na gravação (~3 ms)
  release: 0.1, // abafar a corda com a mão ao fim da nota
  level: 0.25, // RMS no ataque (antes da calibração do instrumento)
});

/** [frequência, amplitude, decaimento lento, fração rápida, decaimento rápido] de cada modo audível. */
function bassModes(midi) {
  const m = BASS_MODEL;
  const f0 = midiToFrequency(midi + BASS_TRANSPOSE);
  const pitchScale = (f0 / m.decayRefHz) ** m.decayExponent;
  const modes = [];
  for (let i = 0; i < m.harmonicsDb.length; i += 1) {
    const k = i + 1;
    const frequency = k * f0 * Math.sqrt(1 + m.inharmonicity * k * k);
    if (frequency >= m.maxHz) break;
    const tone = 1 / Math.sqrt(1 + (frequency / m.toneHz) ** 4);
    const decay = m.decayDb[i] * pitchScale;
    modes.push([frequency, 10 ** (m.harmonicsDb[i] / 20) * tone, decay, m.fastFraction[i], m.fastDecayDb * pitchScale]);
  }
  return modes;
}

/**
 * Baixo elétrico de 4 cordas por SÍNTESE MODAL medida de um baixo real (nota B1 de referência):
 * cada modo de vibração da corda é um seno com o nível e o decaimento medidos na gravação.
 * É a MESMA conta de backend/app/audio/instruments.py (`bass`), amostra por amostra.
 * @returns {Float32Array} a nota inteira (com o abafamento no fim)
 */
export function renderBass(midi, duration, sampleRate) {
  const m = BASS_MODEL;
  const n = Math.max(1, Math.round((Math.max(duration, 0.005) + m.release * 1.5) * sampleRate));
  const modes = bassModes(midi);
  const norm = m.level / Math.sqrt(modes.reduce((sum, [, a]) => sum + a * a, 0) / 2);
  const sum = new Float64Array(n);
  // Mesma conta do servidor (seno × duas exponenciais), feita por recorrência para ser rápida no
  // navegador: o seno é um fasor girando (cos/sin do passo) e cada exponencial é multiplicada por um
  // fator constante a cada amostra. A diferença para o cálculo direto é ~1e-10 (ver bass.test.js).
  for (const [frequency, amp, decay, fast, fastDecay] of modes) {
    const step = (2 * Math.PI * frequency) / sampleRate;
    const cos = Math.cos(step);
    const sin = Math.sin(step);
    const slowFactor = 10 ** (-decay / (20 * sampleRate));
    const fastFactor = 10 ** (-fastDecay / (20 * sampleRate));
    let re = 1;
    let im = 0;
    let slow = (1 - fast) * amp * norm;
    let quick = fast * amp * norm;
    for (let i = 0; i < n; i += 1) {
      sum[i] += (slow + quick) * im;
      const nextRe = re * cos - im * sin;
      im = re * sin + im * cos;
      re = nextRe;
      slow *= slowFactor;
      quick *= fastFactor;
    }
  }
  const out = new Float32Array(n);
  const fade = Math.min(n, Math.max(1, Math.trunc(0.005 * sampleRate)));
  for (let i = 0; i < n; i += 1) {
    const t = i / sampleRate;
    let env = Math.min(1, t / m.attack);
    if (t >= duration) env *= Math.exp(-(t - duration) / (m.release / 4));
    if (i >= n - fade) env *= fade === 1 ? 0 : 1 - (i - (n - fade)) / (fade - 1);
    out[i] = sum[i] * env;
  }
  return out;
}

/** Notas de baixo já calculadas (a mesma nota repetida não é recalculada). */
const bassCache = new Map();
const BASS_CACHE_LIMIT = 96;

function bassSamples(midi, duration, sampleRate) {
  const ms = Math.round(duration * 1000);
  const key = `${sampleRate}|${midi}|${ms}`;
  let samples = bassCache.get(key);
  if (!samples) {
    samples = renderBass(midi, ms / 1000, sampleRate);
    if (bassCache.size >= BASS_CACHE_LIMIT) bassCache.delete(bassCache.keys().next().value);
    bassCache.set(key, samples);
  }
  return samples;
}

/** Baixo de 4 cordas: a onda vem de `renderBass` e toca como um buffer. */
export function bass(ctx, { midi, when, duration }) {
  const samples = bassSamples(midi, duration, ctx.sampleRate);
  const buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate);
  buffer.copyToChannel(samples, 0);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  const output = ctx.createGain();
  source.connect(output);
  return { output, sources: [source], endTime: when + samples.length / ctx.sampleRate };
}

// ------------------------------------------------------------------ Lofi Synth
/** Lofi: triângulo + seno levemente desafinados, vibrato lento e passa-baixa abafado. */
export function lofi(ctx, { midi, when, duration }) {
  const frequency = midiToFrequency(midi);
  const output = ctx.createGain();
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 900;
  filter.Q.value = 0.7;
  filter.connect(output);

  const a = oscillator(ctx, 'triangle', frequency, -8);
  const b = oscillator(ctx, 'sine', frequency, 8);
  const mixA = ctx.createGain();
  const mixB = ctx.createGain();
  mixA.gain.value = 0.7;
  mixB.gain.value = 0.5;
  a.connect(mixA).connect(filter);
  b.connect(mixB).connect(filter);

  const lfo = oscillator(ctx, 'sine', 4.5);
  const depth = ctx.createGain();
  depth.gain.value = 6; // cents
  lfo.connect(depth);
  depth.connect(a.detune);
  depth.connect(b.detune);

  const endTime = applyAdsr(output.gain, {
    start: when, end: when + duration, attack: 0.03, decay: 0.3, sustain: 0.7, release: 0.35, peak: 0.45,
  });
  return { output, sources: [a, b, lfo], endTime };
}

// ------------------------------------------------------------------ Lead Synth
/** Lead: duas dentes-de-serra desafinadas, brilhantes. */
export function lead(ctx, { midi, when, duration }) {
  const frequency = midiToFrequency(midi);
  const output = ctx.createGain();
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 4500;
  filter.Q.value = 1;
  filter.connect(output);

  const a = oscillator(ctx, 'sawtooth', frequency, -6);
  const b = oscillator(ctx, 'sawtooth', frequency, 6);
  a.connect(filter);
  b.connect(filter);

  const endTime = applyAdsr(output.gain, {
    start: when, end: when + duration, attack: 0.01, decay: 0.15, sustain: 0.6, release: 0.15, peak: 0.2,
  });
  return { output, sources: [a, b], endTime };
}

export const INSTRUMENT_FACTORIES = Object.freeze({ piano, drums, bass, lofi, lead });
