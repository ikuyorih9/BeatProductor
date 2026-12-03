/**
 * Volume do mixer (%) → ganho linear. Curva perceptiva (quadrática): os passos do slider
 * soam parecidos em toda a faixa, e reforçar acima de 100% é audível de verdade.
 *   0% → 0 (mudo) · 50% → 0,25 (≈ −12 dB) · 100% → 1 · 150% → 2,25 (≈ +7 dB) · 200% → 4 (≈ +12 dB)
 */
export function volumeToGain(percent) {
  const ratio = Math.max(0, Number(percent) || 0) / 100;
  return ratio * ratio;
}

/**
 * Volumes que se OUVEM com os botões M (mudo) e S (solo) do mixer: com algum solo ligado, só os
 * instrumentos em solo soam; mudo sempre vence. Só muda a audição — o projeto e o arquivo exportado não.
 */
export function audibleVolumes(volumes, mutes = [], solos = []) {
  return Object.fromEntries(Object.entries(volumes).map(([id, percent]) => {
    const silent = mutes.includes(id) || (solos.length > 0 && !solos.includes(id));
    return [id, silent ? 0 : percent];
  }));
}
