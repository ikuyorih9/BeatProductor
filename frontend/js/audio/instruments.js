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
 * Reflexões da sala (atraso em s, nível): dão ao bumbo e ao chimbal o "eco" de uma bateria de rock
 * gravada numa sala, em vez do golpe seco de beat eletrônico (= backend ROOM_REFLECTIONS).
 */
export const ROOM_REFLECTIONS = Object.freeze([[0.017, 0.34], [0.029, 0.26], [0.043, 0.2], [0.061, 0.14], [0.087, 0.09], [0.121, 0.05]]);
const ROOM_TAIL = 0.13;

/** Liga `dry` direto em `output` e, filtrado em `cutoff` Hz (paredes absorvem os agudos), nas reflexões. */
function room(ctx, dry, output, cutoff) {
  dry.connect(output);
  const lowpass = ctx.createBiquadFilter();
  lowpass.type = 'lowpass';
  lowpass.frequency.value = cutoff;
  dry.connect(lowpass);
  for (const [delayTime, level] of ROOM_REFLECTIONS) {
    const delay = ctx.createDelay(0.2);
    delay.delayTime.value = delayTime;
    const gain = ctx.createGain();
    gain.gain.value = level;
    lowpass.connect(delay).connect(gain).connect(output);
  }
}

/** Bumbo de rock: duração do corpo (s) antes das reflexões da sala. */
const KICK_DECAY = 0.56;

/**
 * Bumbo de rock: corpo grave e longo (120→48 Hz, ~0,56 s), segundo modo da pele (×1,59), knock médio
 * (300→100 Hz, para alto-falantes pequenos que não reproduzem 48 Hz), batida do pedal (ruído abafado,
 * sem chiado) e reflexões de sala escuras.
 */
function kick(ctx, when, noiseBuffer) {
  const output = ctx.createGain();
  const dry = ctx.createGain();
  room(ctx, dry, output, 1500);

  const osc = oscillator(ctx, 'sine', 120);
  osc.frequency.setValueAtTime(120, when);
  osc.frequency.exponentialRampToValueAtTime(48, when + 0.09);
  const bodyGain = ctx.createGain();
  osc.connect(bodyGain).connect(dry);
  bodyGain.gain.setValueAtTime(0, when);
  bodyGain.gain.linearRampToValueAtTime(0.8, when + 0.003);
  bodyGain.gain.exponentialRampToValueAtTime(0.001, when + KICK_DECAY);

  const mode = oscillator(ctx, 'sine', 120 * 1.59);
  mode.frequency.setValueAtTime(120 * 1.59, when);
  mode.frequency.exponentialRampToValueAtTime(48 * 1.59, when + 0.09);
  const modeGain = ctx.createGain();
  mode.connect(modeGain).connect(dry);
  modeGain.gain.setValueAtTime(0.18, when);
  modeGain.gain.exponentialRampToValueAtTime(0.001, when + 0.3);

  const knock = oscillator(ctx, 'sine', 300);
  knock.frequency.setValueAtTime(300, when);
  knock.frequency.exponentialRampToValueAtTime(100, when + 0.05);
  const knockGain = ctx.createGain();
  knock.connect(knockGain).connect(dry);
  knockGain.gain.setValueAtTime(0.3, when);
  knockGain.gain.exponentialRampToValueAtTime(0.001, when + 0.15);

  const beater = noiseSource(ctx, noiseBuffer);
  const beaterLow = ctx.createBiquadFilter();
  beaterLow.type = 'lowpass';
  beaterLow.frequency.value = 3500;
  const beaterHigh = ctx.createBiquadFilter();
  beaterHigh.type = 'highpass';
  beaterHigh.frequency.value = 1200;
  const beaterGain = ctx.createGain();
  beater.connect(beaterLow).connect(beaterHigh).connect(beaterGain).connect(dry);
  beaterGain.gain.setValueAtTime(0.12, when);
  beaterGain.gain.exponentialRampToValueAtTime(0.001, when + 0.025);

  return { output, sources: [osc, mode, knock, beater], endTime: when + KICK_DECAY + ROOM_TAIL };
}

function snare(ctx, when, noiseBuffer) {
  const output = ctx.createGain();
  const noise = noiseSource(ctx, noiseBuffer);
  const highpass = ctx.createBiquadFilter();
  highpass.type = 'highpass';
  highpass.frequency.value = 1200;
  const noiseGain = ctx.createGain();
  noise.connect(highpass).connect(noiseGain).connect(output);
  // Decaimentos mais longos que um "estalo": a caixa tem corpo sem precisar de pico maior.
  noiseGain.gain.setValueAtTime(0.42, when);
  noiseGain.gain.exponentialRampToValueAtTime(0.001, when + 0.3);

  const body = oscillator(ctx, 'triangle', 185);
  const bodyGain = ctx.createGain();
  body.connect(bodyGain).connect(output);
  bodyGain.gain.setValueAtTime(0.38, when);
  bodyGain.gain.exponentialRampToValueAtTime(0.001, when + 0.15);
  return { output, sources: [noise, body], endTime: when + 0.32 };
}

/** Chimbal de rock: duração (s) da cauda antes das reflexões da sala. */
const HIHAT_DECAY = 0.3;

/**
 * Chimbal de rock: metal (ondas quadradas como nos pratos, mais agudas) + ruído, com ataque forte que
 * cai em 60 ms e uma cauda baixa que soa até 0,3 s, mais as reflexões da sala.
 */
function hihat(ctx, when, noiseBuffer) {
  const output = ctx.createGain();
  const dry = ctx.createGain();
  room(ctx, dry, output, 9000);

  const mix = ctx.createGain();
  const metalHighpass = ctx.createBiquadFilter();
  metalHighpass.type = 'highpass';
  metalHighpass.frequency.value = 7500;
  const metalGain = ctx.createGain();
  metalGain.gain.value = 0.35 / METAL_FREQUENCIES.length;
  metalHighpass.connect(metalGain).connect(mix);
  const sources = METAL_FREQUENCIES.map((frequency) => {
    const osc = oscillator(ctx, 'square', frequency * 1.5);
    osc.connect(metalHighpass);
    return osc;
  });
  const hiss = noiseSource(ctx, noiseBuffer);
  const noiseHighpass = ctx.createBiquadFilter();
  noiseHighpass.type = 'highpass';
  noiseHighpass.frequency.value = 6000;
  const noiseGain = ctx.createGain();
  noiseGain.gain.value = 0.3;
  hiss.connect(noiseHighpass).connect(noiseGain).connect(mix);
  sources.push(hiss);

  // Dois envelopes somados: o golpe (cai em 60 ms) e a cauda baixa (até HIHAT_DECAY).
  for (const [level, decay] of [[0.75, 0.06], [0.25, HIHAT_DECAY - 0.001]]) {
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, when);
    env.gain.linearRampToValueAtTime(level, when + 0.001);
    env.gain.exponentialRampToValueAtTime(0.001, when + 0.001 + decay);
    mix.connect(env).connect(dry);
  }
  return { output, sources, endTime: when + HIHAT_DECAY + ROOM_TAIL };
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
  const piece = drumPieceForMidi(midi);
  switch (piece?.id) {
    case 'kick': return kick(ctx, when, noiseBuffer);
    case 'snare': return snare(ctx, when, noiseBuffer);
    case 'hihat': return hihat(ctx, when, noiseBuffer);
    default:
      if (TOMS[piece?.id]) return tom(ctx, when, noiseBuffer, TOMS[piece.id]);
      if (CYMBALS[piece?.id]) return cymbal(ctx, when, noiseBuffer, CYMBALS[piece.id]);
      if (PINGS[piece?.id]) return ping(ctx, when, noiseBuffer, PINGS[piece.id]);
      throw new Error(`a tecla ${midi} não faz parte da bateria`);
  }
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
