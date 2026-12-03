/**
 * Projeto salvo (configurações + notas): serialização e saneamento.
 * Tudo que vem do armazenamento é tratado como não confiável.
 *
 * Versões:
 *   1 — divisões nomeadas por "células por batida" ('1/2', '1/4', '1/6'), sem compasso nem volumes;
 *   2 — divisões nomeadas pela figura ('1/8', '1/16', '1/16T'…), fórmula de compasso e volumes;
 *   3 — bateria com 8 peças em teclas fixas embaixo do grid (C3 a G3);
 *   4 — o kit de 8 peças no centro do grid (D4 a A4);
 *   5 — o baixo passou a soar duas oitavas abaixo da tecla;
 *   6 — o chimbal foi separado em chimbal fechado (E4) e chimbal aberto (D5).
 * Projetos antigos são migrados ao carregar (v1: a mesma célula, com o nome novo; v1–v3: cada
 * nota da bateria vai para a tecla da mesma peça no kit atual; v1–v5: todo chimbal é o fechado).
 */
import {
  BARS, BPM, DEFAULT_DIVISION, DEFAULT_INSTRUMENT, DEFAULT_METER, DIVISIONS, INSTRUMENT_IDS,
  LEGACY_DIVISIONS, LOOPS, METERS, REVERB, VOLUME,
} from '../config.js';
import {
  migrateBassOctave, migrateBottomKitMidi, migrateDrumItems, migrateLegacyDrumItems, migrateSingleHihat,
} from './music.js';
import { divisionFitsMeter, toBoundedInt } from './timing.js';

export const PROJECT_VERSION = 6;

export function defaultVolumes() {
  return Object.fromEntries(INSTRUMENT_IDS.map((id) => [id, VOLUME.DEFAULT]));
}

export function defaultReverbs() {
  return Object.fromEntries(INSTRUMENT_IDS.map((id) => [id, REVERB.DEFAULT]));
}

export function defaultSettings() {
  return {
    instrument: DEFAULT_INSTRUMENT,
    division: DEFAULT_DIVISION,
    meter: DEFAULT_METER,
    bpm: BPM.DEFAULT,
    bars: BARS.DEFAULT,
    loop: false,
    loops: LOOPS.DEFAULT,
    volumes: defaultVolumes(),
    reverbs: defaultReverbs(),
  };
}

export function sanitizeVolumes(raw) {
  const base = defaultVolumes();
  if (!raw || typeof raw !== 'object') return base;
  return Object.fromEntries(
    INSTRUMENT_IDS.map((id) => [id, toBoundedInt(raw[id], VOLUME.MIN, VOLUME.MAX, base[id])]),
  );
}

/** Projetos salvos antes do reverb não têm o campo: ficam secos, como soavam. */
export function sanitizeReverbs(raw) {
  const base = defaultReverbs();
  if (!raw || typeof raw !== 'object') return base;
  return Object.fromEntries(
    INSTRUMENT_IDS.map((id) => [id, toBoundedInt(raw[id], REVERB.MIN, REVERB.MAX, base[id])]),
  );
}

/** Corrige/descarta campos inválidos, caindo nos padrões. */
export function sanitizeSettings(raw) {
  const base = defaultSettings();
  if (!raw || typeof raw !== 'object') return base;
  const meter = Object.hasOwn(METERS, raw.meter) ? raw.meter : base.meter;
  const division = Object.hasOwn(DIVISIONS, raw.division) && divisionFitsMeter(raw.division, meter)
    ? raw.division : base.division; // a padrão (1/16) cabe em todos os compassos
  return {
    instrument: INSTRUMENT_IDS.includes(raw.instrument) ? raw.instrument : base.instrument,
    division,
    meter,
    bpm: toBoundedInt(raw.bpm, BPM.MIN, BPM.MAX, base.bpm),
    bars: toBoundedInt(raw.bars, BARS.MIN, BARS.MAX, base.bars),
    loop: raw.loop === true,
    loops: toBoundedInt(raw.loops, LOOPS.MIN, LOOPS.MAX, base.loops),
    volumes: sanitizeVolumes(raw.volumes),
    reverbs: sanitizeReverbs(raw.reverbs),
  };
}

/** Só as chaves do projeto (descarta estado de interface, como a ferramenta ativa). */
function projectSettings(settings) {
  const keys = Object.keys(defaultSettings());
  return Object.fromEntries(keys.map((key) => [key, settings[key]]));
}

export function serializeProject(settings, sequence) {
  return JSON.stringify({ version: PROJECT_VERSION, settings: projectSettings(settings), notes: sequence.toJSON() });
}

/** @returns {{ settings: object, notes: Array } | null} null se o texto não for um projeto válido. */
export function parseProject(text) {
  if (typeof text !== 'string' || text === '') return null;
  try {
    const data = JSON.parse(text);
    if (!data || ![1, 2, 3, 4, 5, PROJECT_VERSION].includes(data.version)) return null;
    const raw = data.settings && typeof data.settings === 'object' ? { ...data.settings } : {};
    if (data.version === 1) raw.division = LEGACY_DIVISIONS[raw.division];
    let notes = Array.isArray(data.notes) ? data.notes : [];
    if (data.version < 3) notes = migrateLegacyDrumItems(notes);
    else if (data.version === 3) notes = migrateDrumItems(notes, migrateBottomKitMidi);
    // v4: o baixo soava uma oitava abaixo da tecla; agora soa duas → sobe uma oitava (mesmo som).
    if (data.version === 4) notes = migrateBassOctave(notes).items;
    // Até a v5 havia um só chimbal: qualquer chimbal de uma sessão anterior é o fechado.
    if (data.version <= 5) notes = migrateSingleHihat(notes);
    return { settings: sanitizeSettings(raw), notes };
  } catch {
    return null;
  }
}
