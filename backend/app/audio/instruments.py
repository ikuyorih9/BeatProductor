"""Síntese dos 5 instrumentos (a bateria com 18 peças) com NumPy/SciPy.

Cada função devolve um array mono ``float32`` com a nota completa,
incluindo a cauda (release). Os parâmetros espelham
frontend/js/audio/instruments.js para que exportação e pré-escuta soem parecidas.

Toda voz termina em silêncio (envelope → 0), o que evita estalos na mixagem.
"""

from __future__ import annotations

from functools import lru_cache

import numpy as np
from scipy.signal import butter, lfilter, sosfilt

from ..core.config import SAMPLE_RATE
from ..core.music import drum_piece_for_midi, midi_to_frequency

TWO_PI = 2.0 * np.pi


# --------------------------------------------------------------------------- utilitários
def _time(n: int, sr: int) -> np.ndarray:
    return np.arange(n, dtype=np.float64) / sr


def _phase(freq_hz: np.ndarray | float, n: int, sr: int) -> np.ndarray:
    """Fase acumulada (em ciclos) para uma frequência constante ou variável."""
    if np.isscalar(freq_hz):
        return _time(n, sr) * float(freq_hz)
    return np.cumsum(freq_hz) / sr


def _cents(cents: float | np.ndarray) -> float | np.ndarray:
    return 2.0 ** (np.asarray(cents) / 1200.0)


def _saw_polyblep(phase_cycles: np.ndarray, freq_hz: float, sr: int) -> np.ndarray:
    """Dente-de-serra com correção PolyBLEP (reduz aliasing)."""
    p = np.mod(phase_cycles, 1.0)
    dt = min(freq_hz / sr, 0.5)
    out = 2.0 * p - 1.0
    low = p < dt
    t = p[low] / dt
    out[low] -= t + t - t * t - 1.0
    high = p > 1.0 - dt
    t = (p[high] - 1.0) / dt
    out[high] -= t * t + t + t + 1.0
    return out


def _triangle(phase_cycles: np.ndarray) -> np.ndarray:
    p = np.mod(phase_cycles, 1.0)
    return 2.0 * np.abs(2.0 * p - 1.0) - 1.0


def _filter(signal: np.ndarray, kind: str, cutoff_hz: float, sr: int, order: int = 2) -> np.ndarray:
    cutoff = min(cutoff_hz, sr * 0.45)
    sos = butter(order, cutoff, btype=kind, fs=sr, output="sos")
    return sosfilt(sos, signal)


def adsr(n: int, sr: int, *, duration: float, attack: float, decay: float,
         sustain: float, release: float, peak: float) -> np.ndarray:
    """Envelope ADSR (mesmo formato do applyAdsr do frontend)."""
    t = _time(n, sr)
    env = np.zeros(n)
    sustain_level = peak * sustain
    release_start = max(duration, attack)

    in_attack = t < attack
    env[in_attack] = peak * t[in_attack] / attack

    in_decay = (t >= attack) & (t < release_start)
    env[in_decay] = sustain_level + (peak - sustain_level) * np.exp(-(t[in_decay] - attack) / (decay / 3.0))

    level_at_release = sustain_level + (peak - sustain_level) * np.exp(-(release_start - attack) / (decay / 3.0))
    in_release = t >= release_start
    env[in_release] = level_at_release * np.exp(-(t[in_release] - release_start) / (release / 4.0))
    return env


def _fade_tail(signal: np.ndarray, sr: int, seconds: float = 0.005) -> np.ndarray:
    """Garante que a voz termine exatamente em zero (sem estalo)."""
    n = min(len(signal), max(1, int(seconds * sr)))
    signal[-n:] *= np.linspace(1.0, 0.0, n)
    return signal


# --------------------------------------------------------------------------- piano
def piano(midi: int, duration: float, sr: int = SAMPLE_RATE) -> np.ndarray:
    """Piano acústico simulado: parciais com leve inarmonicidade e decaimento natural."""
    freq = midi_to_frequency(midi)
    n = int((duration + 0.35) * sr)
    t = _time(n, sr)

    decay = min(2.4, max(0.35, 1.4 * np.sqrt(261.63 / freq)))
    tau = decay / 2.5
    signal = np.zeros(n)
    for ratio, gain in ((1, 1.0), (2, 0.42), (3, 0.2), (4, 0.1), (5, 0.05)):
        partial = freq * ratio * (1 + 0.0004 * ratio * ratio)
        if partial >= sr / 2:
            continue
        # Parciais agudas morrem um pouco antes — soa mais natural.
        signal += gain * np.sin(TWO_PI * partial * t) * np.exp(-t / (tau / np.sqrt(ratio)) * 0.5)
    signal = _filter(signal, "lowpass", min(9000.0, freq * 10), sr)

    attack = 0.004
    env = np.where(t < attack, 0.42 * t / attack, 0.42 * np.exp(-(t - attack) / tau))
    released = t >= duration
    env[released] = env[released] * np.exp(-(t[released] - duration) / 0.05)
    return _fade_tail((signal * env).astype(np.float32), sr)


# --------------------------------------------------------------------------- bateria
def _exp_decay(t: np.ndarray, start_level: float, seconds_to_silence: float) -> np.ndarray:
    """Queda exponencial de `start_level` até 0,001 em `seconds_to_silence`."""
    return start_level * (0.001 / start_level) ** np.minimum(t / seconds_to_silence, 1.0)


@lru_cache(maxsize=16)
def _noise(n: int, seed: int) -> np.ndarray:
    return np.random.default_rng(seed).uniform(-1.0, 1.0, n)


#: Bumbo, caixa, chimbal fechado e chimbal aberto MODELADOS de gravações reais de uma bateria de rock
#: (ver docs/DIARIO_DE_CODIFICACAO.md, 2026-11-29). Cada peça é uma soma de componentes, e cada um
#: tem o seu envelope ajustado por mínimos quadrados à gravação:
#:   ("glide", de Hz, para Hz, s, env) — seno com queda de afinação exponencial (o corpo do bumbo);
#:   ("tone", Hz, env)                  — seno (modos da pele);
#:   ("band", Hz, Q, env)               — ruído branco por DOIS filtros passa-faixa iguais (biquad do
#:                                        Web Audio, ganho 0 dB no centro): esteira, metal, batida.
#: env = (nível, ataque s, sustentação s, fração rápida, queda rápida dB/s, queda lenta dB/s): sobe em
#: linha reta até o nível, segura, e cai pela soma de duas exponenciais. Onde a gravação era cortada
#: (caixa, chimbal aberto), a queda lenta continua até -60 dB: o som dura em vez de parar.
#: `duration` = quando a peça chega a -60 dB. `gain` = calibração de volume (igual ao kit anterior).
#: Espelha frontend DRUM_MODELS — as duas implementações fazem a mesma conta.
DRUM_MODELS = {
    "kick": {"gain": 0.96, "duration": 0.89, "parts": (
        ("glide", 100, 37, 0.068, (0.6142, 0.005999, 0.09235, 0.9949, 472.6, 37.48)),
        ("tone", 60, (0.08144, 0.006, 0.1447, 0.01877, 13180.0, 56.94)),
        ("tone", 88, (0.07065, 0.006, 0.15, 0.887, 271.0, 30.0)),
        ("band", 250, 2, (3.143, 0.001581, 0.004981, 0.8989, 560.6, 80.0)),
        ("band", 400, 2, (0.5592, 0.002456, 0.003936, 0.9012, 423.9, 80.0)),
        ("band", 700, 2, (0.3387, 0.003339, 0.002721, 0.9824, 245.3, 40.03)),
        ("band", 1200, 2, (0.3703, 0.0008776, 0.003714, 0.9802, 208.0, 48.39)),
        ("band", 2000, 2, (0.5382, 0.0002553, 0.008979, 0.8596, 986.7, 133.7)),
        ("band", 3200, 2, (0.6246, 0.005567, 0.00693, 0.8874, 934.7, 135.0)),
        ("band", 5000, 2, (0.5225, 0.0004775, 0.00307, 0.9062, 856.0, 133.8)),
        ("band", 8000, 2, (0.03801, 0.0007451, 0.001397, 0.9856, 217.1, 30.0)),
        ("band", 12000, 2, (0.002512, 0.0002026, 0.0002947, 0.9734, 215.2, 30.0)),
    )},
    "snare": {"gain": 0.447, "duration": 0.96, "parts": (
        ("tone", 166, (0.911, 0.001756, 0.002371, 0.03341, 5861.0, 189.3)),
        ("tone", 238, (0.03746, 0.001747, 0.15, 0.02454, 106.2, 45.98)),
        ("band", 190, 12, (19.49, 0.006, 0.01, 0.0001234, 90.68, 86.36)),
        ("band", 340, 6, (11.16, 0.006, 0.01, 0.8125, 498.1, 95.73)),
        ("band", 463, 8, (4.19, 0.006, 0.01, 0.6042, 1857.0, 47.66)),
        ("band", 700, 2.5, (1.12, 0.006, 0.01, 0.6565, 1464.0, 80.23)),
        ("band", 1000, 2.5, (1.69, 0.0009682, 0.005225, 0.5766, 25860.0, 86.06)),
        ("band", 1400, 2.5, (1.212, 0.0006148, 0.005007, 0.3866, 24730.0, 82.29)),
        ("band", 2000, 2.5, (0.8243, 0.004165, 0.004946, 0.4146, 21970.0, 73.15)),
        ("band", 2800, 2.5, (1.111, 0.005771, 0.004681, 0.5743, 18740.0, 64.76)),
        ("band", 4000, 2.5, (0.5539, 0.0004543, 0.005007, 0.2802, 17300.0, 57.49)),
        ("band", 5600, 2.5, (0.63, 0.0004537, 0.005, 0.3679, 15660.0, 52.03)),
        ("band", 8000, 2.5, (0.7206, 0.0003831, 0.00432, 0.6453, 12850.0, 42.69)),
        ("band", 11000, 2.5, (0.3029, 0.0002891, 0.003919, 0.4511, 12040.0, 40.0)),
        ("band", 15000, 2.5, (0.101, 0.005809, 5.902e-08, 0.0003808, 12040.0, 40.0)),
    )},
    "hihat": {"gain": 0.163, "duration": 0.77, "parts": (
        ("band", 300, 15, (1.391, 0.006, 0.01, 0.8343, 68.63, 30.0)),
        ("band", 549, 15, (2.489, 0.006, 0.01, 0.9718, 110.8, 30.0)),
        ("band", 603, 15, (1.604, 0.006, 0.01, 0.8783, 101.0, 30.0)),
        ("band", 892, 15, (1.368, 0.006, 0.01, 0.9752, 155.2, 30.0)),
        ("band", 1073, 15, (3.237, 0.006, 0.01, 0.9848, 138.3, 30.0)),
        ("band", 1179, 15, (2.426, 0.006, 0.01, 0.9841, 161.8, 30.0)),
        ("band", 1500, 2.5, (1.179, 0.0009305, 0.0002855, 0.9772, 168.9, 30.0)),
        ("band", 2000, 2.5, (1.077, 0.002622, 0.003318, 0.962, 179.4, 30.0)),
        ("band", 2800, 2.5, (1.333, 0.0004165, 0.002329, 0.9726, 178.2, 30.0)),
        ("band", 4000, 2.5, (1.591, 0.002447, 0.003339, 0.9831, 249.2, 30.0)),
        ("band", 5600, 2.5, (2.157, 0.006, 0.01, 0.9904, 318.0, 30.0)),
        ("band", 8000, 2.5, (2.302, 0.006, 0.01, 0.9937, 346.5, 30.0)),
        ("band", 11000, 2.5, (2.435, 0.006, 0.01, 0.9962, 354.3, 30.0)),
        ("band", 15000, 2.5, (2.607, 0.006, 0.01, 0.9929, 448.2, 97.92)),
    )},
    "hihat_open": {"gain": 0.224, "duration": 2.08, "parts": (
        ("band", 654, 15, (1.498, 0.006, 0.15, 0.0001234, 31.5, 30.0)),
        ("band", 738, 15, (1.928, 0.006, 0.15, 0.4858, 130.1, 30.0)),
        ("band", 3450, 15, (1.26, 0.006, 0.15, 0.0001234, 31.5, 30.0)),
        ("band", 500, 2.5, (0.4098, 0.0006531, 0.15, 0.3399, 728.8, 30.0)),
        ("band", 700, 2.5, (1.364, 0.006, 0.15, 0.3861, 416.0, 30.0)),
        ("band", 1000, 2.5, (1.22, 0.004401, 0.08278, 0.1579, 9018.0, 30.0)),
        ("band", 1400, 2.5, (1.429, 0.004129, 0.055, 0.2497, 4312.0, 30.0)),
        ("band", 2000, 2.5, (1.442, 0.0002184, 0.01385, 0.2378, 9030.0, 30.0)),
        ("band", 2800, 2.5, (1.228, 0.0009064, 0.1066, 0.0001234, 9030.0, 30.0)),
        ("band", 4000, 2.5, (1.303, 0.002646, 0.15, 0.0001234, 31.5, 30.0)),
        ("band", 5600, 2.5, (1.389, 0.0004299, 0.1349, 0.0001234, 31.5, 30.0)),
        ("band", 8000, 2.5, (1.686, 0.005299, 0.102, 0.0001234, 9030.0, 30.0)),
        ("band", 11000, 2.5, (1.756, 0.005561, 0.1137, 0.0001234, 9030.0, 30.0)),
        ("band", 15000, 2.5, (1.508, 0.005772, 0.08472, 0.2067, 9030.0, 30.0)),
    )},
}


def _bandpass(signal: np.ndarray, freq: float, q: float, sr: int) -> np.ndarray:
    """Passa-faixa biquad com a fórmula do BiquadFilterNode do Web Audio (ganho 0 dB no centro)."""
    w0 = TWO_PI * freq / sr
    alpha = np.sin(w0) / (2.0 * q)
    a0 = 1.0 + alpha
    return lfilter(np.array([alpha, 0.0, -alpha]) / a0, np.array([1.0, -2.0 * np.cos(w0) / a0, (1.0 - alpha) / a0]), signal)


def drum_envelope(env: tuple, t: np.ndarray) -> np.ndarray:
    """Envelope de um componente (= frontend drumEnvelope)."""
    level, attack, hold, fast, fast_db, slow_db = env
    after = np.maximum(t - hold, 0.0)
    decay = (1.0 - fast) * 10.0 ** (-slow_db * after / 20.0) + fast * 10.0 ** (-fast_db * after / 20.0)
    return level * np.minimum(1.0, t / attack) * decay


def seeded_noise(n: int, seed: int) -> np.ndarray:
    """Ruído branco em [-1, 1) pelo gerador mulberry32 (= frontend seededNoise, amostra por amostra).
    Cada amostra depende só de seed + i·0x6D2B79F5, então dá para calcular tudo de uma vez."""
    mask = np.uint64(0xFFFFFFFF)
    a = (np.uint64(seed) + np.arange(1, n + 1, dtype=np.uint64) * np.uint64(0x6D2B79F5)) & mask
    t = ((a ^ (a >> np.uint64(15))) * (a | np.uint64(1))) & mask
    t = (((t + (((t ^ (t >> np.uint64(7))) * (t | np.uint64(61))) & mask)) & mask) ^ t) & mask
    return ((t ^ (t >> np.uint64(14))).astype(np.float64) / 4294967296.0) * 2.0 - 1.0


@lru_cache(maxsize=8)
def _modeled(sr: int, name: str, seed: int) -> np.ndarray:
    """Renderiza a peça modelada UMA vez (todo golpe é a mesma amostra: som determinístico).
    Espelha frontend renderModeledPiece, amostra por amostra."""
    model = DRUM_MODELS[name]
    n = int(model["duration"] * sr)
    t = _time(n, sr)
    noise = seeded_noise(n, seed)
    out = np.zeros(n)
    for part in model["parts"]:
        kind, env = part[0], part[-1]
        if kind == "glide":
            _, start, end, glide, _ = part
            freq = np.where(t < glide, start * (end / start) ** (t / glide), end)
            out += np.sin(TWO_PI * _phase(freq, n, sr)) * drum_envelope(env, t)
        elif kind == "tone":
            out += np.sin(TWO_PI * part[1] * t) * drum_envelope(env, t)
        else:
            _, freq, q, _ = part
            out += _bandpass(_bandpass(noise, freq, q, sr), freq, q, sr) * drum_envelope(env, t)
    out = _fade_tail((out * model["gain"]).astype(np.float32), sr)
    out.setflags(write=False)
    return out


#: Tons: queda de afinação `from`→`to` Hz em `glide` s; silencia em `decay` s (= frontend TOMS).
TOMS = {
    "floor_tom": {"start": 120.0, "end": 82.0, "glide": 0.2, "decay": 0.7},
    "tom2": {"start": 165.0, "end": 118.0, "glide": 0.18, "decay": 0.55},
    "tom1": {"start": 220.0, "end": 160.0, "glide": 0.16, "decay": 0.45},
    "rototoms": {"start": 290.0, "end": 175.0, "glide": 0.25, "decay": 0.4},
    "octobans": {"start": 340.0, "end": 290.0, "glide": 0.08, "decay": 0.3},
}


def _tom(sr: int, start: float, end: float, glide: float, decay: float, seed: int) -> np.ndarray:
    n = int((decay + 0.02) * sr)
    t = _time(n, sr)
    freq = np.where(t < glide, start * (end / start) ** (t / glide), end)
    body_env = np.where(t < 0.002, 0.8 * t / 0.002, _exp_decay(np.maximum(t - 0.002, 0), 0.8, decay - 0.002))
    body = np.sin(TWO_PI * _phase(freq, n, sr)) * body_env
    stick = _filter(_noise(n, seed), "highpass", 2000.0, sr) * _exp_decay(t, 0.12, 0.05)
    return body + stick


#: Frequências das 6 ondas quadradas do timbre metálico dos pratos (= frontend METAL_FREQUENCIES).
METAL_FREQUENCIES = (205.3, 304.4, 369.6, 522.7, 540.0, 800.0)

#: Pratos: nível do metal, corte do metal, nível do ruído, decaimento, multiplicador das frequências
#: do metal e corte do ruído (= frontend CYMBALS).
CYMBALS = {
    "ride": {"metal": 0.3, "metal_cutoff": 5000.0, "noise": 0.08, "decay": 1.6},
    "crash": {"metal": 0.2, "metal_cutoff": 6000.0, "noise": 0.35, "decay": 1.8},
    "splash": {"metal": 0.2, "metal_cutoff": 7000.0, "noise": 0.3, "decay": 0.7, "scale": 1.4},
    "china": {"metal": 0.35, "metal_cutoff": 2500.0, "noise": 0.25, "noise_cutoff": 3000.0, "decay": 1.3,
              "scale": 0.82},
    "stack": {"metal": 0.3, "metal_cutoff": 3500.0, "noise": 0.4, "noise_cutoff": 3500.0, "decay": 0.35,
              "scale": 1.27},
}
_MODEL_SEEDS = {"kick": 3, "snare": 1, "hihat": 2, "hihat_open": 11}
_CYMBAL_SEEDS = {"ride": 5, "crash": 6, "splash": 8, "china": 9, "stack": 10}


@lru_cache(maxsize=16)
def _metal(n: int, sr: int, scale: float = 1.0) -> np.ndarray:
    """Soma das ondas quadradas, com banda limitada (só harmônicos abaixo de Nyquist, como no navegador)."""
    t = _time(n, sr)
    out = np.zeros(n)
    for base in METAL_FREQUENCIES:
        freq = base * scale
        k = 1
        while k * freq < sr / 2:
            out += (4.0 / np.pi) * np.sin(TWO_PI * k * freq * t) / k
            k += 2
    out.setflags(write=False)
    return out


def _cymbal(sr: int, metal: float, metal_cutoff: float, noise: float, decay: float, seed: int,
            scale: float = 1.0, noise_cutoff: float = 5000.0) -> np.ndarray:
    n = int((decay + 0.02) * sr)
    t = _time(n, sr)
    tone = _filter(_metal(n, sr, scale), "highpass", metal_cutoff, sr) * (metal / len(METAL_FREQUENCIES))
    hiss = _filter(_noise(n, seed), "highpass", noise_cutoff, sr) * noise
    env = np.where(t < 0.002, t / 0.002, _exp_decay(np.maximum(t - 0.002, 0), 1.0, decay - 0.002))
    return (tone + hiss) * env


#: Percussão "afinada": senos (Hz, nível) com um envelope de golpe + ruído agudo opcional (= frontend PINGS).
PINGS = {
    "bell": {"partials": ((740.0, 0.45), (1716.0, 0.3), (2886.0, 0.18), (4100.0, 0.1)), "decay": 1.3},
    "cowbell": {"partials": ((540.0, 0.5), (800.0, 0.5), (1620.0, 0.17), (2400.0, 0.17)), "decay": 0.35},
    "jam_block": {"partials": ((880.0, 0.6), (2030.0, 0.25), (3200.0, 0.08)), "decay": 0.12},
    "tambourine": {"partials": ((5400.0, 0.06), (6800.0, 0.06), (8100.0, 0.05), (9600.0, 0.05)), "decay": 0.3,
                   "noise": 0.4, "noise_cutoff": 6000.0},
}


def _ping(sr: int, partials: tuple, decay: float, noise: float = 0.0, noise_cutoff: float = 6000.0) -> np.ndarray:
    n = int((decay + 0.02) * sr)
    t = _time(n, sr)
    tone = np.zeros(n)
    for freq, level in partials:
        tone += level * np.sin(TWO_PI * freq * t)
    if noise > 0:
        tone += _filter(_noise(n, 7), "highpass", noise_cutoff, sr) * noise
    env = np.where(t < 0.001, t / 0.001, _exp_decay(np.maximum(t - 0.001, 0), 1.0, decay - 0.001))
    return tone * env


def drums(midi: int, duration: float, sr: int = SAMPLE_RATE) -> np.ndarray:  # noqa: ARG001 (one-shot)
    """Bateria one-shot: cada tecla do kit (A3 a D5) é uma peça; a duração é ignorada."""
    piece = drum_piece_for_midi(midi)
    if piece in DRUM_MODELS:
        return _modeled(sr, piece, seed=_MODEL_SEEDS[piece]).copy()
    elif piece in TOMS:
        signal = _tom(sr, **TOMS[piece], seed=4)
    elif piece in CYMBALS:
        signal = _cymbal(sr, **CYMBALS[piece], seed=_CYMBAL_SEEDS[piece])
    elif piece in PINGS:
        signal = _ping(sr, **PINGS[piece])
    else:
        raise ValueError(f"A tecla MIDI {midi} não faz parte da bateria (use A3 a D5).")
    return _fade_tail(signal.astype(np.float32), sr)


# --------------------------------------------------------------------------- baixo
#: O baixo soa DUAS oitavas abaixo da tecla do grid: E3 no grid = E1 (41 Hz), a corda Mi solta de um
#: baixo de 4 cordas; B5 = B3. As teclas abaixo de E3 ficam desativadas no baixo (= frontend).
BASS_TRANSPOSE = -24

#: Modelo medido de um baixo elétrico real (nota B1 de referência, ver docs/DIARIO_DE_CODIFICACAO.md).
#: Espelha frontend BASS_MODEL — as duas implementações fazem a mesma conta.
BASS_MODEL = {
    # Ajustados por mínimos quadrados à trajetória de cada harmônico na gravação de referência (erro
    # de 0,1 a 1,8 dB do 1º ao 5º harmônico). Nível de cada harmônico em dB relativos à fundamental —
    # quase nada acima do 6º: o baixo é escuro.
    "harmonics_db": (0.00, 3.10, -7.30, -8.30, -9.30, -21.30, -32.10, -33.30, -39.10, -32.30, -33.70, -35.00, -40.00, -45.00, -50.00, -55.00),
    # Decaimento lento de cada harmônico (dB/s) no B1; notas mais agudas decaem mais rápido:
    # × (f0 / 61,7 Hz)^0,7 (cordas mais curtas/finas perdem energia mais depressa).
    "decay_db": (1.50, 3.50, 0.50, 3.00, 5.00, 4.20, 6.80, 9.20, 8.20, 9.50, 10.00, 7.00, 12.00, 14.00, 16.00, 18.00),
    "decay_ref_hz": 61.7,
    "decay_exponent": 0.7,
    # Duas fases: parte de alguns harmônicos (o 2º e o 3º, sobretudo) some rápido logo após o ataque
    # (o "estalo" da corda) e o resto sustenta. Fração rápida de cada harmônico e a sua queda (dB/s).
    "fast_fraction": (0.05, 0.70, 0.85, 0.00, 0.05, 0.65, 0.00, 0.75, 0.60, 0.90, 0.90, 0.90, 0.90, 0.90, 0.90, 0.90),
    "fast_decay_db": 30.0,
    "inharmonicity": 1.5e-4,  # corda grossa: os harmônicos ficam levemente acima de k·f0
    "tone_hz": 1000.0,        # captador/amplificador: corte suave nos agudos (notas altas não ficam brilhantes)
    "max_hz": 5000.0,
    "attack": 0.003,          # ataque do dedo, como na gravação (~3 ms)
    "release": 0.1,           # abafar a corda com a mão ao fim da nota
    "level": 0.25,            # RMS no ataque (antes da calibração do instrumento)
}


def _bass_modes(midi: int) -> list[tuple[float, float, float, float, float]]:
    """(frequência, amplitude, decaimento lento, fração rápida, decaimento rápido) de cada modo audível."""
    m = BASS_MODEL
    f0 = midi_to_frequency(midi + BASS_TRANSPOSE)
    pitch_scale = (f0 / m["decay_ref_hz"]) ** m["decay_exponent"]
    modes = []
    for k, level_db in enumerate(m["harmonics_db"], start=1):
        freq = k * f0 * np.sqrt(1.0 + m["inharmonicity"] * k * k)
        if freq >= m["max_hz"]:
            break
        tone = 1.0 / np.sqrt(1.0 + (freq / m["tone_hz"]) ** 4)
        decay = m["decay_db"][k - 1] * pitch_scale
        modes.append((float(freq), float(10.0 ** (level_db / 20.0) * tone), float(decay),
                      float(m["fast_fraction"][k - 1]), float(m["fast_decay_db"] * pitch_scale)))
    return modes


def bass(midi: int, duration: float, sr: int = SAMPLE_RATE) -> np.ndarray:
    """Baixo elétrico de 4 cordas por SÍNTESE MODAL medida de um baixo real (nota B1 de referência):
    cada modo de vibração da corda é um seno com o nível e o decaimento medidos na gravação.
    Espelha frontend/js/audio/instruments.js (`renderBass`), amostra por amostra."""
    m = BASS_MODEL
    release = m["release"]
    n = max(1, int(round((max(duration, 0.005) + release * 1.5) * sr)))
    t = np.arange(n) / sr
    modes = _bass_modes(midi)
    norm = m["level"] / np.sqrt(sum(mode[1] * mode[1] for mode in modes) / 2.0)
    out = np.zeros(n)
    for freq, amp, decay, fast, fast_decay in modes:
        envelope = (1.0 - fast) * np.power(10.0, -decay * t / 20.0) + fast * np.power(10.0, -fast_decay * t / 20.0)
        out += (amp * norm) * envelope * np.sin(TWO_PI * freq * t)
    env = np.minimum(1.0, t / m["attack"])
    released = t >= duration
    env[released] *= np.exp(-(t[released] - duration) / (release / 4.0))
    return _fade_tail((out * env).astype(np.float32), sr)


# --------------------------------------------------------------------------- lofi synth
def lofi(midi: int, duration: float, sr: int = SAMPLE_RATE) -> np.ndarray:
    """Lofi: triângulo + seno desafinados, vibrato lento e passa-baixa abafado."""
    freq = midi_to_frequency(midi)
    release = 0.35
    n = int((max(duration, 0.03) + release * 1.5) * sr)
    t = _time(n, sr)
    vibrato = 6.0 * np.sin(TWO_PI * 4.5 * t)  # cents
    a = _triangle(_phase(freq * _cents(-8.0 + vibrato), n, sr))
    b = np.sin(TWO_PI * _phase(freq * _cents(8.0 + vibrato), n, sr))
    signal = _filter(0.7 * a + 0.5 * b, "lowpass", 900.0, sr)
    env = adsr(n, sr, duration=duration, attack=0.03, decay=0.3, sustain=0.7, release=release, peak=0.45)
    return _fade_tail((signal * env).astype(np.float32), sr)


# --------------------------------------------------------------------------- lead synth
def lead(midi: int, duration: float, sr: int = SAMPLE_RATE) -> np.ndarray:
    """Lead: duas dentes-de-serra desafinadas (±6 cents), brilhantes."""
    freq = midi_to_frequency(midi)
    release = 0.15
    n = int((max(duration, 0.01) + release * 1.5) * sr)
    fa, fb = freq * _cents(-6.0), freq * _cents(6.0)
    signal = _saw_polyblep(_phase(fa, n, sr), fa, sr) + _saw_polyblep(_phase(fb, n, sr), fb, sr)
    signal = _filter(signal, "lowpass", 4500.0, sr)
    env = adsr(n, sr, duration=duration, attack=0.01, decay=0.15, sustain=0.6, release=release, peak=0.2)
    return _fade_tail((signal * env).astype(np.float32), sr)


SYNTHS = {"piano": piano, "drums": drums, "bass": bass, "lofi": lofi, "lead": lead}


def render_note(instrument: str, midi: int, duration: float, sr: int = SAMPLE_RATE) -> np.ndarray:
    """Renderiza uma nota de qualquer instrumento."""
    try:
        synth = SYNTHS[instrument]
    except KeyError as exc:
        raise ValueError(f"Instrumento desconhecido: {instrument!r}") from exc
    return synth(midi, duration, sr)
