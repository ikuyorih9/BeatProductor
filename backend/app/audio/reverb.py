"""Reverb de sala: resposta ao impulso calculada (ruído com semente × decaimento exponencial).

É a MESMA conta de frontend/js/audio/reverb.js, para o arquivo exportado soar como no navegador.
"""

from __future__ import annotations

from functools import lru_cache

import numpy as np
from scipy.signal import lfilter, oaconvolve

from ..core.config import SAMPLE_RATE
from .instruments import seeded_noise

#: = frontend REVERB_MODEL
SECONDS = 1.8
DECAY = 1.6
PRE_DELAY = 0.015
ATTACK = 0.005
LOWPASS_HZ = 4500.0
HIGHPASS_HZ = 200.0
SEED = 21


def _one_pole(signal: np.ndarray, hz: float, sr: int) -> np.ndarray:
    a = 1.0 - np.exp(-2.0 * np.pi * hz / sr)
    return lfilter([a], [1.0, a - 1.0], signal)


@lru_cache(maxsize=4)
def impulse_response(sr: int = SAMPLE_RATE) -> np.ndarray:
    """Resposta ao impulso com energia 1."""
    n = int(SECONDS * sr)
    delay = int(PRE_DELAY * sr)
    smooth = _one_pole(np.asarray(seeded_noise(n - delay, SEED), dtype=np.float64), LOWPASS_HZ, sr)
    t = np.arange(n - delay) / sr
    tail = (smooth - _one_pole(smooth, HIGHPASS_HZ, sr)) * np.minimum(1.0, t / ATTACK) * 10.0 ** (-3.0 * t / DECAY)
    out = np.zeros(n, dtype=np.float64)
    out[delay:] = tail / np.sqrt(np.sum(tail ** 2))
    response = out.astype(np.float32)
    response.flags.writeable = False  # fica no cache: ninguém pode alterar
    return response


def apply_reverb(send: np.ndarray, sr: int = SAMPLE_RATE) -> np.ndarray:
    """Só a cauda (som "molhado") do sinal enviado ao reverb: len(send) + len(resposta) - 1 amostras."""
    return oaconvolve(send, impulse_response(sr)).astype(np.float32, copy=False)
