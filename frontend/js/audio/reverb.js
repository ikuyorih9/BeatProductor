/**
 * Reverb de sala: resposta ao impulso calculada (ruído com semente × decaimento exponencial), usada por um
 * ConvolverNode. É a MESMA conta de backend/app/audio/reverb.py, para o arquivo exportado soar como no navegador.
 */
import { seededNoise } from './instruments.js';

export const REVERB_MODEL = Object.freeze({
  seconds: 1.8, // duração da resposta
  decay: 1.6, // tempo (s) até cair 60 dB
  preDelay: 0.015, // a sala "responde" logo depois do som direto, que continua nítido
  attack: 0.005,
  lowpassHz: 4500, // a sala absorve agudos: cauda macia
  highpassHz: 200, // sem graves na cauda: o baixo e o bumbo não embolam
  seed: 21,
});

/** Resposta ao impulso com energia 1 (em 100% a cauda tem mais ou menos a força do som direto). */
export function renderImpulse(sampleRate) {
  const m = REVERB_MODEL;
  const n = Math.floor(m.seconds * sampleRate);
  const delay = Math.floor(m.preDelay * sampleRate);
  const noise = seededNoise(n - delay, m.seed);
  const low = 1 - Math.exp((-2 * Math.PI * m.lowpassHz) / sampleRate);
  const high = 1 - Math.exp((-2 * Math.PI * m.highpassHz) / sampleRate);
  const out = new Float64Array(n);
  let smooth = 0;
  let rumble = 0;
  let energy = 0;
  for (let i = 0; i < noise.length; i += 1) {
    smooth += low * (noise[i] - smooth);
    rumble += high * (smooth - rumble);
    const t = i / sampleRate;
    const value = (smooth - rumble) * Math.min(1, t / m.attack) * 10 ** ((-3 * t) / m.decay);
    out[delay + i] = value;
    energy += value * value;
  }
  const scale = 1 / Math.sqrt(energy);
  return Float32Array.from(out, (value) => value * scale);
}

/** ConvolverNode pronto, com a resposta acima (sem a normalização do navegador, que mudaria o nível). */
export function createReverb(ctx) {
  const samples = renderImpulse(ctx.sampleRate);
  const buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate);
  buffer.copyToChannel(samples, 0);
  const convolver = ctx.createConvolver();
  convolver.normalize = false;
  convolver.buffer = buffer;
  return convolver;
}
