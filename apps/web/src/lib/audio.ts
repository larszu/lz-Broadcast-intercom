// Der Mikrofon-Pegel in Prozent. Er steht hier und nicht in der Ansicht, weil
// zwei Ansichten ihn einmal mit zwei Formeln rechneten und dieselbe Stimme
// verschieden anzeigten (`audio:check`). Zeitbereichs-RMS statt Spektrum-
// Mittel: bei Sprache sind die meisten FFT-Bins fast leer, das Mittel liest
// sich deshalb viel zu niedrig.

/** Faktor, mit dem die RMS (0..1) auf die Prozent-Anzeige gedehnt wird. */
const PEGEL_DEHNUNG = 400;

/**
 * Mikrofon-Pegel in Prozent (0..100) aus einem Zeitbereichs-Puffer.
 *
 * `daten` ist, was `AnalyserNode.getByteTimeDomainData()` liefert: 8-Bit-
 * Abtastwerte um die Mitte 128. Ein stilles Mikrofon liegt konstant bei 128
 * und ergibt 0.
 */
export function mikrofonPegel(daten: Uint8Array): number {
  if (daten.length === 0) return 0;
  let summeQuadrate = 0;
  for (let i = 0; i < daten.length; i += 1) {
    const v = (daten[i] - 128) / 128;
    summeQuadrate += v * v;
  }
  const rms = Math.sqrt(summeQuadrate / daten.length);
  return Math.min(100, Math.round(rms * PEGEL_DEHNUNG));
}
