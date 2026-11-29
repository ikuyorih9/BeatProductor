/**
 * Teoria musical básica: nomes de notas, MIDI, frequências e mapeamento da bateria.
 * Módulo puro (sem DOM) — testado em frontend/tests/music.test.js.
 */
import {
  BASS_LOWEST_MIDI, DRUM_HIGHEST_MIDI, DRUM_LOWEST_MIDI, DRUM_PIECES, HIGHEST_MIDI, LOWEST_MIDI,
} from '../config.js';

export const NOTE_NAMES = Object.freeze(['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']);
const BLACK_PITCH_CLASSES = new Set([1, 3, 6, 8, 10]);

/** Classe de altura (0 = C … 11 = B). Funciona também para MIDI negativo. */
export function pitchClass(midi) {
  return ((midi % 12) + 12) % 12;
}

/** MIDI → nome científico. 60 → "C4", 69 → "A4". */
export function midiToName(midi) {
  if (!Number.isInteger(midi)) throw new TypeError(`MIDI inválido: ${midi}`);
  const octave = Math.floor(midi / 12) - 1;
  return `${NOTE_NAMES[pitchClass(midi)]}${octave}`;
}

/** Nome científico → MIDI. "C4" → 60. Aceita sustenidos (#). */
export function nameToMidi(name) {
  const match = /^([A-G])(#?)(-?\d)$/.exec(String(name));
  if (!match) throw new Error(`Nome de nota inválido: ${name}`);
  const index = NOTE_NAMES.indexOf(match[1] + match[2]);
  if (index < 0) throw new Error(`Nome de nota inválido: ${name}`);
  return (Number(match[3]) + 1) * 12 + index;
}

/** Frequência em Hz pelo temperamento igual (A4 = 440 Hz). */
export function midiToFrequency(midi) {
  return 440 * 2 ** ((midi - 69) / 12);
}

export function isBlackKey(midi) {
  return BLACK_PITCH_CLASSES.has(pitchClass(midi));
}

/** Lista de notas MIDI da mais aguda para a mais grave (ordem das linhas do grid). */
export function buildRange(lowestMidi, octaves) {
  const notes = [];
  for (let midi = lowestMidi + octaves * 12 - 1; midi >= lowestMidi; midi -= 1) notes.push(midi);
  return notes;
}

const DRUM_BY_MIDI = new Map(DRUM_PIECES.map((piece) => [piece.midi, piece]));
const DRUM_BY_ID = new Map(DRUM_PIECES.map((piece) => [piece.id, piece]));

/** Peça de bateria tocada por uma nota, ou null se a tecla não faz parte do kit. */
export function drumPieceForMidi(midi) {
  return DRUM_BY_MIDI.get(midi) ?? null;
}

/**
 * Faixa de teclas que o instrumento aceita: a bateria usa só as teclas do kit; o baixo começa no E3
 * (= E1, a corda Mi solta); os outros usam o grid inteiro.
 */
export function playableRange(instrument) {
  if (instrument === 'drums') return { minMidi: DRUM_LOWEST_MIDI, maxMidi: DRUM_HIGHEST_MIDI };
  if (instrument === 'bass') return { minMidi: BASS_LOWEST_MIDI, maxMidi: HIGHEST_MIDI };
  return { minMidi: LOWEST_MIDI, maxMidi: HIGHEST_MIDI };
}

export function isPlayable(instrument, midi) {
  const { minMidi, maxMidi } = playableRange(instrument);
  return Number.isInteger(midi) && midi >= minMidi && midi <= maxMidi;
}

/**
 * Bateria de 4 peças (projeto salvo até a v2 / arquivo de texto v1): as peças se repetiam em todas
 * as teclas pela classe de altura % 4 (C bumbo, C# caixa, D chimbal fechado, D# chimbal aberto,
 * E bumbo…). Devolve a tecla da mesma peça no kit atual.
 */
const LEGACY_DRUM_ORDER = Object.freeze(['kick', 'snare', 'hihat', 'hihat']);
export function migrateLegacyDrumMidi(midi) {
  return DRUM_BY_ID.get(LEGACY_DRUM_ORDER[pitchClass(midi) % 4]).midi;
}

/**
 * Kit de 8 peças embaixo do grid, C3 a G3 (projeto salvo v3 / arquivo de texto v2). Devolve a
 * tecla da mesma peça no kit atual (centralizado); tecla fora daquele kit fica como está.
 */
export const BOTTOM_KIT_LOWEST_MIDI = 48;
const BOTTOM_KIT_ORDER = Object.freeze(['kick', 'snare', 'hihat', 'floor_tom', 'tom2', 'tom1', 'ride', 'crash']);
export function migrateBottomKitMidi(midi) {
  const id = BOTTOM_KIT_ORDER[midi - BOTTOM_KIT_LOWEST_MIDI];
  return id ? DRUM_BY_ID.get(id).midi : midi;
}

/**
 * Converte as notas de bateria de um projeto antigo com `mapMidi` e evita sobreposições: peças que
 * caem na mesma tecla (ex.: bumbo em C3 e em E3 no mesmo tempo) não se sobrepõem — a anterior é
 * encurtada até o início da seguinte, e itens no mesmo instante viram um só (nota vence pausa).
 * Itens de outros instrumentos passam intactos.
 */
export function migrateDrumItems(items, mapMidi) {
  const others = [];
  const drums = [];
  for (const item of items) {
    if (item && item.instrument === 'drums' && Number.isInteger(item.midi)) {
      drums.push({ ...item, midi: mapMidi(item.midi) });
    } else {
      others.push(item);
    }
  }
  drums.sort((a, b) => a.midi - b.midi || a.start - b.start || (a.kind === 'rest') - (b.kind === 'rest'));
  const kept = [];
  for (const item of drums) {
    const prev = kept[kept.length - 1];
    if (prev && prev.midi === item.midi && item.start < prev.start + prev.duration) {
      if (item.start === prev.start) continue; // mesmo instante: fica o primeiro (nota antes de pausa)
      prev.duration = item.start - prev.start;
    }
    kept.push(item);
  }
  return [...others, ...kept];
}

/**
 * Projetos de antes do chimbal aberto (salvo até a v5 / arquivo de texto até a v4) tinham um só
 * chimbal: qualquer nota na tecla do chimbal aberto vira chimbal fechado (sem sobreposições).
 */
export function migrateSingleHihat(items) {
  const closed = DRUM_BY_ID.get('hihat').midi;
  const open = DRUM_BY_ID.get('hihat_open').midi;
  if (!items.some((item) => item?.instrument === 'drums' && item.midi === open)) return items;
  return migrateDrumItems(items, (midi) => (midi === open ? closed : midi));
}

/**
 * Baixo de projetos anteriores (salvo v4 / arquivo de texto v3), que soava UMA oitava abaixo da tecla:
 * agora soa duas, então a nota sobe uma oitava no grid e continua soando igual. Notas que passariam do
 * topo do grid (soavam acima de B3, fora do alcance do baixo) são descartadas.
 * @returns {{ items: Array, dropped: number }}
 */
export function migrateBassOctave(items) {
  const kept = [];
  let dropped = 0;
  for (const item of items) {
    if (item && item.instrument === 'bass' && Number.isInteger(item.midi)) {
      if (item.midi + 12 > HIGHEST_MIDI) {
        dropped += 1;
        continue;
      }
      kept.push({ ...item, midi: item.midi + 12 });
    } else {
      kept.push(item);
    }
  }
  return { items: kept, dropped };
}

/** Bateria de 4 peças → kit atual. */
export function migrateLegacyDrumItems(items) {
  return migrateDrumItems(items, migrateLegacyDrumMidi);
}
