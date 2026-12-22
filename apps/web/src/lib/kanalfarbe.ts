/*
  Welche Schriftfarbe auf einer Kanalfarbe lesbar ist.

  GEMESSEN am 2026-12-22: das Schild „Announcement" stand in Off-White auf
  dem hellen Gelb der Partyline — 1,5:1, aus zwei Metern unlesbar. Die
  Kanalfarbe waehlt der Nutzer, also kann kein Token die Frage beantworten;
  sie muss gerechnet werden.

  Gerechnet wird die relative Leuchtdichte nach WCAG 2.1 (sRGB linearisiert,
  nach Augenempfindlichkeit gewichtet) und der Kontrast gegen beide
  Kandidaten der Palette. Es gewinnt der groessere — nicht eine Schwelle,
  denn bei einer mittleren Flaeche wie dem Zumpe-Navy liegen beide nah
  beieinander, und „ueber 0,5 nimm Schwarz" greift dort daneben.
*/

const OFF_WHITE = "#F6F5F0";
const DEEP_NAVY = "#132040";

function kanaele(hex: string): [number, number, number] | null {
  const roh = hex.trim().replace("#", "");
  const voll = roh.length === 3 ? roh.split("").map((z) => z + z).join("") : roh;
  if (!/^[0-9a-fA-F]{6}$/.test(voll)) return null;
  return [0, 2, 4].map((i) => parseInt(voll.slice(i, i + 2), 16) / 255) as [number, number, number];
}

function leuchtdichte(hex: string): number | null {
  const rgb = kanaele(hex);
  if (!rgb) return null;
  const [r, g, b] = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function kontrast(a: number, b: number): number {
  const [hell, dunkel] = a > b ? [a, b] : [b, a];
  return (hell + 0.05) / (dunkel + 0.05);
}

/** Off-White oder Deep Navy — je nachdem, was auf dieser Flaeche lesbar ist. */
export function schriftAufKanalfarbe(farbe: string | undefined): string {
  const l = farbe ? leuchtdichte(farbe) : null;
  // Unbekannte Angabe (benannte Farbe, leer): Off-White ist die Fassung, die
  // auf den dunklen Standardfarben der Anlage stimmt.
  if (l === null) return OFF_WHITE;
  const hell = leuchtdichte(OFF_WHITE) ?? 1;
  const dunkel = leuchtdichte(DEEP_NAVY) ?? 0;
  return kontrast(l, hell) >= kontrast(l, dunkel) ? OFF_WHITE : DEEP_NAVY;
}
