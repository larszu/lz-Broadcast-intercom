#!/usr/bin/env node
/**
 * App-Symbol und Startbild der Handy-Apps erzeugen — Lauf: `npm run app:bilder`
 *
 * ─── WARUM ES DAS GIBT ───────────────────────────────────────────────────
 *
 * `npx cap add ios|android` legt das Capacitor-Logo als App-Symbol ab. Von
 * Hand in Xcode und in sechs Android-Ordnern zu ersetzen waere ein Schritt,
 * den nach dem naechsten Markenwechsel niemand wiederfindet. Also ein
 * Skript, das aus einer Quelle alles erzeugt.
 *
 * Quelle ist `scripts/app-symbol.svg`, die unveraenderte Kopie von
 * `svg/lz-broadcast-intercom.svg` aus larszu/lz-icons — dasselbe Zeichen wie
 * an der Desktop-App. NICHT `favicon.svg`: das ist die Kleinfassung fuer
 * 16 px, mit dickem Strich und ohne Tally-Punkt. Aendert sich das Motiv, die
 * Datei neu kopieren und dieses Skript laufen lassen. Drei Dinge muessen
 * anders werden als am Desktop:
 *
 *   0. **Kein Rand, kein Schatten.** Die Vorlage liegt im macOS-Raster:
 *      824er Flaeche auf 1024er Leinwand.
 *   1. **Keine runden Ecken.** iOS legt seine eigene Maske (Squircle)
 *      darueber, Android ebenso. Ein schon gerundetes Bild bekommt dadurch
 *      zweimal runde Ecken, und in der Luecke dazwischen steht ein dunkler
 *      Saum.
 *   2. **Kein Alphakanal.** Der App Store weist Symbole mit Transparenz
 *      zurueck. `sips` rechnet sie auf dem Markengrund zusammen.
 *
 * Das Startbild zeigt dasselbe Zeichen klein auf Anthrazit — derselbe Grund,
 * den die Oberflaeche danach traegt (`--bg`, `#1E1F23`). Es steht nur die
 * Zehntelsekunde zwischen Start und erstem Bild der WebView; wichtig ist
 * allein, dass dort nicht Weiss aufblitzt.
 *
 * Android bekommt zusaetzlich das **adaptive** Symbol: dort schneidet das
 * System eine beliebige Form (Kreis, Squircle, Tropfen) aus der Vordergrund-
 * ebene, und zwar nur aus den inneren 72 % der Kante. Deshalb wird das
 * Zeichen dafuer kleiner auf die Flaeche gesetzt — sonst saebelt ein rundes
 * Symbol dem Buegel die Enden ab.
 *
 * ─── VORAUSSETZUNG ───────────────────────────────────────────────────────
 *
 * `rsvg-convert` (Homebrew: `brew install librsvg`) und `sips` (macOS). Der
 * Lauf gehoert nicht in die CI: die erzeugten Bilder liegen im Repo, der
 * Lauf ist nur noetig, wenn sich das Zeichen oder die Markenfarbe aendert.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** Markengrund des Startbilds — derselbe Wert wie `backgroundColor` in capacitor.config.json. */
const GRUND = "#1E1F23";
const QUELLE = "scripts/app-symbol.svg";

const IOS_SYMBOL = "ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png";
const IOS_START = "ios/App/App/Assets.xcassets/Splash.imageset";

/** Android-Symbolgroessen je Dichte (mdpi 48 dp … xxxhdpi 192 dp). */
const ANDROID_DICHTEN = [
  ["mdpi", 48],
  ["hdpi", 72],
  ["xhdpi", 96],
  ["xxhdpi", 144],
  ["xxxhdpi", 192],
];
/** Startbild hochkant und quer, je Dichte (Breite x Hoehe). */
const ANDROID_START = [
  ["port-mdpi", 320, 480],
  ["port-hdpi", 480, 800],
  ["port-xhdpi", 720, 1280],
  ["port-xxhdpi", 960, 1600],
  ["port-xxxhdpi", 1280, 1920],
  ["land-mdpi", 480, 320],
  ["land-hdpi", 800, 480],
  ["land-xhdpi", 1280, 720],
  ["land-xxhdpi", 1600, 960],
  ["land-xxxhdpi", 1920, 1280],
];

function werkzeugDa(name) {
  try {
    execFileSync(name, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Die 824er Flaeche aus der macOS-Vorlage loesen, ohne Rand und Schatten. */
function ausDemRaster(svg) {
  const teile = svg.match(/^<svg[^>]*>([\s\S]*?<\/defs>)<g transform="translate\(100 100\)">([\s\S]*)<\/g><\/svg>\s*$/);
  if (!teile) throw new Error(`${QUELLE} hat nicht den Aufbau aus lz-icons (svg/<produkt>.svg).`);
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 824 824" width="824" height="824">' +
    teile[1] +
    teile[2].replace(/ filter="url\(#as\)"/, "") +
    "</svg>"
  );
}

/** Das Zeichen ohne Rundung und ohne Haarlinie — randlos auf dem Markengrund. */
function randlos(svg) {
  return (
    svg
      .replace(/rx="185"/g, 'rx="0"')
      // Die Haarlinie zeichnet den Rand der gerundeten Kachel nach; ohne
      // Rundung laege sie als Kasten im Bild.
      .replace(/<rect x="3" y="3"[^>]*\/>/, "")
  );
}

/** Nur das Zeichen: die beiden Grundflaechen der Kachel fallen weg. */
function nurZeichen(svg) {
  return svg.replace(/<rect x="0" y="0" width="824" height="824"[^>]*\/>/g, "");
}

function inneres(svg) {
  return nurZeichen(svg)
    .replace(/^<svg[^>]*>/, "")
    .replace(/<\/svg>\s*$/, "");
}

/** Dasselbe Zeichen klein und mittig auf einer Flaeche `breite` x `hoehe`. */
function startbild(svg, breite, hoehe, anteil = 0.3) {
  const mass = Math.round(Math.min(breite, hoehe) * anteil);
  const x = Math.round((breite - mass) / 2);
  const y = Math.round((hoehe - mass) / 2);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${breite}" height="${hoehe}" viewBox="0 0 ${breite} ${hoehe}">` +
    `<rect width="${breite}" height="${hoehe}" fill="${GRUND}"/>` +
    `<g transform="translate(${x} ${y}) scale(${mass / 824})">${inneres(svg)}</g>` +
    `</svg>`
  );
}

/**
 * Vordergrund des adaptiven Android-Symbols: das Zeichen auf 58 % der Kante,
 * mittig, transparent drumherum. Sicher sichtbar ist nur ein Kreis von 66 der
 * 108 dp; bei 58 % liegt auch der Tally-Punkt oben rechts noch darin.
 */
function adaptiv(svg, kante) {
  const mass = Math.round(kante * 0.58);
  const rand = Math.round((kante - mass) / 2);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${kante}" height="${kante}" viewBox="0 0 ${kante} ${kante}">` +
    `<g transform="translate(${rand} ${rand}) scale(${mass / 824})">${inneres(svg)}</g>` +
    `</svg>`
  );
}

function male(svgText, breite, hoehe, ziel, tmp, { alpha = false } = {}) {
  mkdirSync(dirname(ziel), { recursive: true });
  const datei = join(tmp, `${breite}x${hoehe}-${Math.random().toString(36).slice(2)}.svg`);
  writeFileSync(datei, svgText);
  execFileSync("rsvg-convert", ["-w", String(breite), "-h", String(hoehe), datei, "-o", ziel]);
  if (!alpha) {
    // Alphakanal weg: auf dem Markengrund zusammenrechnen.
    execFileSync(
      "sips",
      ["-s", "format", "png", "--padColor", GRUND.slice(1), "-p", String(hoehe), String(breite), ziel, "--out", ziel],
      { stdio: "ignore" },
    );
  }
}

if (!werkzeugDa("rsvg-convert")) {
  console.error("rsvg-convert fehlt — `brew install librsvg`. Die Bilder im Repo bleiben, wie sie sind.");
  process.exit(1);
}
if (!existsSync(QUELLE)) {
  console.error(`${QUELLE} fehlt.`);
  process.exit(1);
}

const tmp = mkdtempSync(join(tmpdir(), "app-bilder-"));
const svg = ausDemRaster(readFileSync(QUELLE, "utf8"));
const flach = randlos(svg);
try {
  if (existsSync("ios")) {
    male(flach, 1024, 1024, IOS_SYMBOL, tmp);
    console.log(`${IOS_SYMBOL} · 1024x1024, ohne Rundung, ohne Alpha`);
    const start = startbild(flach, 2732, 2732);
    for (const name of ["splash-2732x2732.png", "splash-2732x2732-1.png", "splash-2732x2732-2.png"]) {
      male(start, 2732, 2732, join(IOS_START, name), tmp);
    }
    console.log(`${IOS_START}/splash-2732x2732*.png · Zeichen auf ${GRUND}`);
  }

  if (existsSync("android")) {
    const res = "android/app/src/main/res";
    for (const [dichte, kante] of ANDROID_DICHTEN) {
      male(flach, kante, kante, `${res}/mipmap-${dichte}/ic_launcher.png`, tmp);
      male(flach, kante, kante, `${res}/mipmap-${dichte}/ic_launcher_round.png`, tmp);
      // Der Vordergrund der adaptiven Form wird groesser angelegt: Android
      // skaliert ihn auf 108 dp und schneidet davon den Rand ab.
      const gross = Math.round((kante * 108) / 48);
      male(adaptiv(flach, gross), gross, gross, `${res}/mipmap-${dichte}/ic_launcher_foreground.png`, tmp, {
        alpha: true,
      });
    }
    console.log(`${res}/mipmap-*/ic_launcher*.png · ${ANDROID_DICHTEN.length} Dichten, mit adaptivem Vordergrund`);

    for (const [ordner, breite, hoehe] of ANDROID_START) {
      male(startbild(flach, breite, hoehe), breite, hoehe, `${res}/drawable-${ordner}/splash.png`, tmp);
    }
    male(startbild(flach, 480, 320), 480, 320, `${res}/drawable/splash.png`, tmp);
    console.log(`${res}/drawable*/splash.png · hochkant und quer, Zeichen auf ${GRUND}`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
