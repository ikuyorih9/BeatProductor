/**
 * Montagem e pré-validação do pedido de exportação (contrato em docs/API.md).
 * Módulo puro: os mesmos limites do backend são checados aqui para dar
 * uma mensagem clara ANTES de chamar o servidor.
 */
import { INSTRUMENTS, VOLUME } from '../config.js';
import { ticksToSeconds } from './timing.js';
import { volumeToGain } from './volume.js';

export const EXPORT_LIMITS = Object.freeze({ MAX_TOTAL_SECONDS: 1800, MAX_EVENTS: 50000 });

/**
 * @param {string|null} only id do instrumento a exportar sozinho; null = todos. Sozinho, o arquivo tem a
 *   MESMA duração do projeto inteiro (fim da música de todos), para alinhar com os outros numa DAW.
 * @returns {{ ok: true, payload: object } | { ok: false, error: string }}
 */
export function buildExportPayload(sequence, { bpm, loop, loops, volumes = {}, reverbs = {} }, format = 'mp3', only = null) {
  const label = INSTRUMENTS.find((instrument) => instrument.id === only)?.label;
  // gain = volume do mixer na curva perceptiva (100 % → 1). A calibração entre instrumentos é feita no servidor.
  const events = sequence.toEvents(bpm).filter((event) => only === null || event.instrument === only).map((event) => ({
    ...event,
    gain: Math.round(volumeToGain(volumes[event.instrument] ?? VOLUME.DEFAULT) * 10000) / 10000,
    ...(reverbs[event.instrument] > 0 ? { reverb: reverbs[event.instrument] / 100 } : {}),
  }));
  if (events.length === 0) {
    return {
      ok: false,
      error: only === null
        ? 'Adicione pelo menos uma nota antes de exportar.'
        : `${label} não tem notas para exportar. Escolha outro instrumento ou use EXPORTAR TUDO.`,
    };
  }
  if (only !== null && events.every((event) => event.gain === 0)) {
    return { ok: false, error: `${label} está com volume 0% no mixer: o arquivo sairia mudo.` };
  }
  if (events.length > EXPORT_LIMITS.MAX_EVENTS) {
    return { ok: false, error: `Sequência com notas demais (${events.length}; máximo ${EXPORT_LIMITS.MAX_EVENTS}).` };
  }

  // Uma passada vai até o FIM da música (fim da última nota ou pausa), igual ao play.
  const length = ticksToSeconds(sequence.endTick(), bpm);
  const repetitions = loop ? loops : 1;
  const total = length * repetitions;
  if (total > EXPORT_LIMITS.MAX_TOTAL_SECONDS) {
    return {
      ok: false,
      error: `O áudio teria ${Math.round(total)} s (máximo ${EXPORT_LIMITS.MAX_TOTAL_SECONDS} s). `
        + 'Reduza os loops ou os compassos, ou aumente o BPM.',
    };
  }

  return { ok: true, payload: { bpm, length, loop, loops, format, events } };
}

/** Extrai uma mensagem legível da resposta de erro do FastAPI. */
export function describeApiError(status, body) {
  const detail = body && body.detail;
  if (Array.isArray(detail) && detail.length > 0) {
    const first = detail[0];
    const message = String(first.msg ?? 'dados inválidos').replace(/^Value error,\s*/i, '');
    const where = Array.isArray(first.loc) ? first.loc.filter((part) => part !== 'body').join('.') : '';
    return where ? `${message} (${where})` : message;
  }
  if (typeof detail === 'string' && detail) return detail;
  return `O servidor respondeu com erro ${status}.`;
}

/** "beat-productor-X.mp3" + "bateria" → "beat-productor-X-bateria.mp3". */
export function filenameWithSuffix(filename, suffix) {
  return filename.replace(/(\.[^.]+)?$/, (extension) => `-${suffix}${extension}`);
}

/** Nome do arquivo a partir do cabeçalho Content-Disposition. */
export function filenameFromDisposition(header, fallback) {
  const match = /filename="?([^";]+)"?/i.exec(header ?? '');
  return match ? match[1] : fallback;
}
