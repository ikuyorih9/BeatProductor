"""Teoria musical: nomes de notas, MIDI, frequências e peças da bateria.

Espelha frontend/js/core/music.js — as duas implementações precisam concordar.
"""

import re

NOTE_NAMES = ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")
#: Kit de bateria: tecla (MIDI) → peça. Só estas 18 teclas valem na bateria: A3 a D5, no centro do
#: grid (9 teclas desativadas acima e 9 abaixo). Espelha DRUM_PIECES de frontend/js/config.js.
DRUM_KIT = {
    57: "tambourine",  # A3  pandeirola
    58: "jam_block",  # A#3 jam block
    59: "cowbell",    # B3  cowbell
    60: "rototoms",   # C4  rototons
    61: "octobans",   # C#4 octobans
    62: "kick",       # D4  bumbo
    63: "snare",      # D#4 caixa
    64: "hihat",      # E4  chimbal fechado (arquivos e sessões antigos: o "chimbal" é este)
    65: "floor_tom",  # F4  surdo
    66: "tom2",       # F#4 tom 2
    67: "tom1",       # G4  tom 1
    68: "ride",       # G#4 ride
    69: "crash",      # A4  prato de ataque
    70: "splash",     # A#4 splash
    71: "china",      # B4  china
    72: "stack",      # C5  stack
    73: "bell",       # C#5 bell (sino do prato)
    74: "hihat_open",  # D5  chimbal aberto
}
DRUM_PIECES = tuple(DRUM_KIT.values())

#: Tecla mais grave do baixo: E3 no grid soa E1, a corda Mi solta de um baixo de 4 cordas
#: (o baixo soa duas oitavas abaixo da tecla). Espelha BASS_LOWEST_MIDI de frontend/js/config.js.
BASS_LOWEST_MIDI = 52

NOTE_PATTERN = r"^[A-G]#?-?\d$"
_NOTE_RE = re.compile(r"^([A-G]#?)(-?\d)$")


def note_to_midi(name: str) -> int:
    """Converte nome científico em número MIDI ("C4" → 60, "A4" → 69)."""
    match = _NOTE_RE.match(name)
    if not match or match.group(1) not in NOTE_NAMES:
        raise ValueError(f"Nome de nota inválido: {name!r}")
    return (int(match.group(2)) + 1) * 12 + NOTE_NAMES.index(match.group(1))


def midi_to_name(midi: int) -> str:
    return f"{NOTE_NAMES[midi % 12]}{midi // 12 - 1}"


def midi_to_frequency(midi: int) -> float:
    """Temperamento igual com A4 = 440 Hz."""
    return 440.0 * 2.0 ** ((midi - 69) / 12.0)


def drum_piece_for_midi(midi: int) -> str | None:
    """Peça da bateria tocada pela tecla, ou None se a tecla não faz parte do kit."""
    return DRUM_KIT.get(midi)
