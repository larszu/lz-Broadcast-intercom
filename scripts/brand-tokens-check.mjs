// Waechter fuer die Oberflaechen-Regeln.
// Lauf: `npm run brand:check`
//
// WARUM DIE WERTE HIER EIN ZWEITES MAL STEHEN: sie stehen maschinenlesbar in
// `@avplan/ui` (`src/brand.ts`), aber dieses Repo haengt nicht an diesem
// Paket. Ohne diesen Check waere der Rueckweg eine Zeile, die niemandem
// auffaellt. Regeln, die nur in einem Dokument stehen, driften.
//
// STAND DEZEMBER 2026: Bis hierher hielt dieser Lauf die alte Fassung von
// ADR-007 fest — Navy-Flaechen, Rundung 0, keine Schatten. Genau das war der
// Befund an der Anlage: „noch blaue UI und eckig". Seit lzm-web (Oktober
// 2026) gilt das Gegenteil, und zwar fuer alles, was jemand bedient: neutrale
// Flaechen (dunkel Anthrazit, hell warmes Fast-Weiss), Markenblau nur als
// Akzent, weiche Rundungen und ruhige Schatten ueber Tokens, Hell und Dunkel
// beide gestaltet. Die Palette selbst ist unveraendert — nur ihre Rollen
// sind es. Dieser Lauf misst jetzt die neuen Regeln; die alten Zusicherungen
// stehen bewusst nicht mehr drin, damit niemand sie fuer gueltig haelt.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const hier = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(hier, '..', 'apps/web/src/styles.css'), 'utf8');

const token = (name) => {
  const m = css.match(new RegExp(`${name}:\\s*([^;]+);`));
  return m ? m[1].trim() : '';
};

// ── 1. Die Palette ist die der Marke ──────────────────────────────────────
assert.equal(token('--deep-navy'), '#132040', 'Palette: Deep Navy');
assert.equal(token('--navy'), '#1D324F', 'Palette: Zumpe Navy');
assert.equal(token('--off-white'), '#F6F5F0', 'Palette: Off-White');
assert.equal(token('--eisblau'), '#E1ECEF', 'Palette: Eisblau');
assert.equal(token('--stahlblau'), '#8C9CB3', 'Palette: Stahlblau');

// ── 2. Dunkel ist Anthrazit, nicht Navy und nicht Schwarz ─────────────────
assert.equal(token('--bg'), '#1E1F23', 'Grund ist Anthrazit');
assert.equal(token('--bg2'), '#28292E', 'Panels sind eine Stufe heller');
assert.equal(token('--bg3'), '#33343A', 'Karten und Eingaben noch eine Stufe');
assert.equal(token('--bg4'), '#3B3C42', 'erhoben, Hover');
assert.equal(token('--accent'), '#B9C7D8', 'Akzent auf Dunkel ist das helle Markenblau');
assert.equal(token('--accent-text'), '#132040', 'darauf steht Navy');

// ── 3. Hell gibt es, und zwar gestaltet ───────────────────────────────────
// Beide Wege: die Systemvorgabe und die Wahl im Kopf. Fehlt einer, ist der
// Umschalter in einer Richtung wirkungslos — und das faellt erst dem auf,
// der im dunklen Regieraum auf „Hell" tippt.
assert.ok(/prefers-color-scheme:\s*light/.test(css), 'Systemvorgabe Hell fehlt');
assert.ok(css.includes(":root:not([data-theme='dark'])"), 'die Wahl „Dunkel\u201c schlaegt die Systemvorgabe nicht');
assert.ok(css.includes(":root[data-theme='light']"), 'Hell-Modus fehlt');
const hell = css.slice(css.indexOf(":root[data-theme='light']"));
assert.ok(/--bg:\s*#FAFAF8/i.test(hell), 'Hell: Grund ist warmes Fast-Weiss');
assert.ok(/--accent:\s*var\(--navy\)/.test(hell), 'Hell: Akzent ist Navy');
assert.ok(/--accent-text:\s*var\(--off-white\)/.test(hell), 'Hell: darauf steht Off-White');

// ── 4. Status ist nicht Signal ────────────────────────────────────────────
assert.equal(token('--success'), '#2F7D5C');
assert.equal(token('--warning'), '#C8892B');
assert.equal(token('--danger'), '#B04A3F');
assert.equal(token('--signal'), '#D6402E', 'Tally-Rot ist das Signal');
assert.notEqual(token('--danger'), token('--signal'), 'zwei Toene, zwei Zwecke');
// Als Text nie pur: die Mischungen halten 4,5:1 auf jeder Flaechenstufe.
for (const name of ['--danger-text', '--success-text', '--warning-text']) {
  assert.ok(token(name), `${name} fehlt — Statusfarbe als Text ist pur zu dunkel`);
}

// ── 5. Rot kommt nur als Signal vor ───────────────────────────────────────
const rotZeilen = css
  .split('\n')
  .map((z) => z.trim())
  .filter((z) => z.toUpperCase().includes('#D6402E'));
assert.ok(
  rotZeilen.every((z) => z.startsWith('--signal:')),
  `Tally-Rot steht ausserhalb von --signal: ${rotZeilen.join(' | ')}`,
);

// ── 6. Der Fokusring ist das Signal ───────────────────────────────────────
assert.ok(css.includes('outline: 2px solid var(--signal)'), 'Fokusring fehlt');
assert.ok(css.includes('outline-offset: 2px'), 'Fokus-Abstand fehlt (lzm-web: 2 px)');

// ── 7. Formen und Tiefe nur ueber Tokens ──────────────────────────────────
for (const name of ['--radius-s', '--radius-m', '--radius-l', '--radius-xl', '--radius-full',
  '--shadow-1', '--shadow-2', '--shadow-3']) {
  assert.ok(token(name), `${name} fehlt`);
}
assert.equal(token('--radius-m'), '10px', 'Buttons und Felder: 10 px');
assert.equal(token('--radius-l'), '20px', 'Karten und Panels: 20 px');
// Eckig ist nichts mehr — ausser Logo und Tally-Punkt, die keinen Radius
// bekommen, weil ihnen keiner gesetzt wird.
assert.ok(!/border-radius:\s*0[;\s]/.test(css), 'eckige Regel gefunden — --radius-* benutzen');
assert.ok(!/border-radius:\s*[1-9][0-9]*px/.test(css), 'freier Radius gefunden — --radius-* benutzen');
assert.ok(!/box-shadow:\s*[0-9]+px/.test(css.replace(/box-shadow:\s*0 0 0 /g, '')), 'freier Schatten gefunden — --shadow-* benutzen');

// ── 8. Keine rohen Farben ausserhalb der Token-Bloecke ────────────────────
//
// Die drei Bloecke oben (Dunkel, Systemvorgabe Hell, Wahl Hell) sind die
// einzige Stelle, an der ein Hexwert stehen darf. Alles darunter mischt aus
// Tokens — sonst bleibt die Regel in Hell unlesbar oder in Dunkel grell, je
// nachdem, in welchem Modus sie geschrieben wurde. Genau so waren die
// Geraeteschilder, die Ereignisarten und die Sprech-Flaechen entstanden.
const nachTokens = css.slice(css.indexOf('@media (pointer: coarse)'));
const ohneKommentare = nachTokens.replace(/\/\*[\s\S]*?\*\//g, '');
const roheFarben = ohneKommentare
  .split('\n')
  .map((z, i) => [i, z.trim()])
  .filter(([, z]) => /#[0-9a-fA-F]{3,8}\b|\brgba?\(/.test(z));
assert.deepEqual(
  roheFarben.map(([, z]) => z.slice(0, 80)),
  [],
  'rohe Farbe ausserhalb der Token-Bloecke — aus Tokens mischen (color-mix)',
);

// ── 9. Keine weisse Schrift auf der Akzentflaeche ─────────────────────────
// In Hell ist der Akzent Navy, in Dunkel das helle Markenblau: Weiss darauf
// ist einmal in Ordnung und einmal unlesbar. Deshalb immer --accent-text.
const unlesbareBloecke = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, , rumpf]) => /background:\s*var\(--accent\)/.test(rumpf)
    && /(^|;|\s)color:\s*(#fff\b|#ffffff\b|white\b|var\(--off-white\))/i.test(rumpf))
  .map(([, sel]) => sel.trim());
assert.deepEqual(unlesbareBloecke, [], `Weiss auf der Akzentflaeche: ${unlesbareBloecke.join(' | ')}`);

// ── 10. Der Umschalter steht in der Oberflaeche, nicht nur in den Tokens ──
// Zwei Modi ohne sichtbaren Weg dazwischen sind einer (lzm-web, Abschnitt 3).
const segment = readFileSync(resolve(hier, '..', 'apps/web/src/views/DarstellungSegment.tsx'), 'utf8');
for (const stueck of ['themeAuto', 'themeLight', 'themeDark', 'aria-pressed']) {
  assert.ok(segment.includes(stueck), `Umschalter: ${stueck} fehlt`);
}
const appTsx = readFileSync(resolve(hier, '..', 'apps/web/src/App.tsx'), 'utf8');
const phoneTsx = readFileSync(resolve(hier, '..', 'apps/web/src/views/PhoneClient.tsx'), 'utf8');
assert.ok(appTsx.includes('<DarstellungSegment'), 'Umschalter fehlt in der Kopfzeile der Konsole');
assert.ok(phoneTsx.includes('<DarstellungSegment'), 'Umschalter fehlt im Beltpack');

console.log('brand:check ok — Oberflaechen-Regeln (lzm-web) eingehalten');
