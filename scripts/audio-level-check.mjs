#!/usr/bin/env node
// ───────────────────────────────────────────────────────────────────────────
// Eine Rechnung fuer den Mikrofon-Pegel.
//
// BEFUND (Defektformen-Sweep, Form `zwei-rechnungen`). Zwei Ansichten derselben
// App rechneten den Pegel mit ZWEI verschiedenen Formeln — Spektrum-Mittel
// gegen Zeitbereichs-RMS —, beide als „%" auf demselben Balken. Eine der
// Ansichten gibt es nicht mehr; die Rechnung bleibt an einer Stelle.
//
// WAS DIESER LAUF PRUEFT:
//
//   1. Das VERHALTEN der einen Funktion — Stille, Vollausschlag, Monotonie.
//   2. Dass die beiden alten Formeln auf demselben Signal WIRKLICH weit
//      auseinanderliegen. Das ist die Begruendung des Befundes, nicht der
//      Fix: waeren sie gleich, waere die ganze Zusammenlegung Kosmetik.
//   3. Quelltext: keine Ansicht rechnet selbst.
//
// Der Lauf importiert `apps/web/src/lib/audio.ts` direkt — Node 22 zieht die
// Typen beim Laden ab, es braucht also keinen Build und keinen Bundler.
//
// Lauf: `npm run audio:check`
// ───────────────────────────────────────────────────────────────────────────
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { mikrofonPegel } from '../apps/web/src/lib/audio.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const lies = (p) => readFileSync(join(ROOT, p), 'utf8')

let pass = 0
let fail = 0
const check = (name, cond, detail = '') => {
	if (cond) {
		pass++
		console.log(`  PASS  ${name}`)
	} else {
		fail++
		console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
	}
}

// ── Hilfsmittel: ein Zeitbereichs-Puffer mit gegebener Amplitude ───────────
/** Sinus mit Amplitude `a` (0..1), so wie `getByteTimeDomainData` ihn liefert. */
const zeitbereich = (a, n = 2048) => {
	const d = new Uint8Array(n)
	for (let i = 0; i < n; i += 1) {
		d[i] = Math.max(0, Math.min(255, Math.round(128 + a * 127 * Math.sin((2 * Math.PI * i * 8) / n))))
	}
	return d
}

console.log('Mikrofon-Pegel — eine Rechnung')

check('Stille ist 0 %', mikrofonPegel(zeitbereich(0)) === 0)
check('ein leerer Puffer kracht nicht und ist 0 %', mikrofonPegel(new Uint8Array(0)) === 0)
check(
	'Vollausschlag erreicht die Obergrenze',
	mikrofonPegel(zeitbereich(1)) === 100,
	`gemessen ${mikrofonPegel(zeitbereich(1))}`,
)
check(
	'lauter ist nie kleiner als leiser',
	[0.1, 0.2, 0.4, 0.8].every((a, i, arr) => i === 0 || mikrofonPegel(zeitbereich(a)) >= mikrofonPegel(zeitbereich(arr[i - 1]))),
)
check(
	'doppelte Amplitude liest sich doppelt so hoch',
	// DIESE Zusicherung fehlte zuerst, und die Gegenprobe hat es gezeigt: mit
	// `rms = summeQuadrate / n` — also der Wurzel unterschlagen — blieb der
	// Lauf gruen. Ein Quadrat ist aber kein Pegel: leise Sprache faellt damit
	// fast auf null, und die VOX-Schwelle wird unbrauchbar. Der Unterschied
	// ist genau die Kennlinie, nicht der Einzelwert.
	(() => {
		const leise = mikrofonPegel(zeitbereich(0.1))
		const laut = mikrofonPegel(zeitbereich(0.2))
		const faktor = laut / leise
		return faktor > 1.8 && faktor < 2.2
	})(),
	`0.1 -> ${mikrofonPegel(zeitbereich(0.1))} %, 0.2 -> ${mikrofonPegel(zeitbereich(0.2))} %`,
)
check(
	'normale Sprache liegt im ablesbaren Bereich, nicht am Anschlag',
	// Ohne diese Zusicherung koennte die Dehnung so gross sein, dass jeder
	// Ton 100 % zeigt — ein Balken, der immer voll ist, sagt nichts.
	(() => {
		const p = mikrofonPegel(zeitbereich(0.2))
		return p > 5 && p < 95
	})(),
	`0.2 Amplitude -> ${mikrofonPegel(zeitbereich(0.2))} %`,
)

// ── Die Begruendung: die beiden alten Formeln waren NICHT dieselbe Groesse ──
console.log('\nDie beiden alten Formeln')

/** Die alte Softclient-Formel, hier nur zum Vergleich nachgebaut. */
const altSoftclient = (spektrum) => {
	const avg = spektrum.reduce((a, b) => a + b, 0) / spektrum.length
	return Math.min(100, Math.round((avg / 255) * 100))
}

// Ein Spektrum, wie es bei Sprache aussieht: wenige laute Bins, der Rest
// nahe null. Genau daran scheiterte das Mittel ueber alle Bins.
const sprachSpektrum = new Uint8Array(128)
for (let i = 0; i < sprachSpektrum.length; i += 1) sprachSpektrum[i] = i < 12 ? 220 : 6
const alt = altSoftclient(sprachSpektrum)
const neu = mikrofonPegel(zeitbereich(0.5))
check(
	'Spektrum-Mittel und Zeitbereichs-RMS liegen um mehr als Faktor 2 auseinander',
	neu > alt * 2,
	`alt ${alt} % gegen neu ${neu} % — waeren sie gleich, waere die Zusammenlegung Kosmetik`,
)

// ── Keine Ansicht rechnet selbst ─────────────────────────
console.log('\nVerdrahtung')

for (const datei of ['apps/web/src/views/PhoneClient.tsx']) {
	const src = lies(datei)
	check(`${datei} holt die Rechnung aus lib/audio`, /from ["']\.\.\/lib\/audio["']/.test(src))
	check(
		`${datei} rechnet den Pegel nicht selbst`,
		// Beide alten Formeln auf einmal: die eine erkennt man am
		// Spektrum-Abgriff, die andere an der nackten Dehnungszahl.
		!src.includes('getByteFrequencyData') && !/rms\s*\*\s*400/.test(src),
	)
}

console.log(`\n${pass} bestanden, ${fail} fehlgeschlagen`)
process.exit(fail === 0 ? 0 : 1)
