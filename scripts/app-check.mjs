#!/usr/bin/env node
/*
  Prueft die Handy-Apps (Capacitor, `ios/` und `android/`) — `npm run app:check`

  ─── WARUM ES DAS GIBT ──────────────────────────────────────────────────

  Die Oberflaeche ist dieselbe wie im Browser, aber die App laeuft unter
  einer anderen Herkunft: `capacitor://localhost` auf iOS,
  `https://localhost` auf Android. Dort fuehrt jeder absolute Pfad ins
  Leere. Im Browser faellt das nie auf — die Seite kommt ja vom Kern. Ein
  `fetch("/api/...")`, das jemand in einem Jahr dazuschreibt, ist also im
  Browser richtig und in der App tot, und zwar still: das Beltpack steht
  dann einfach ohne Kanaele da.

  Deshalb pruefen die Regeln unten genau das Paar, das ein Mensch nicht
  dauerhaft im Kopf behaelt:

   1. Jeder Weg zum Kern geht ueber `kernUrl`/`kernWsUrl` (lib/kern.ts).
   2. Die Rechte, ohne die ein Beltpack am Gurt nutzlos ist, stehen in
      Info.plist und AndroidManifest.xml — Mikrofon, lokales Netz,
      Klartext im LAN, Weiterlaufen im Hintergrund.
   3. Der Verbindungsschritt ist eingehaengt, sonst startet die App in eine
      leere Oberflaeche ohne Adresse.
   4. Die kopierte Web-Ausgabe liegt nicht im Repo (sie entsteht bei
      `cap sync` und waere sonst ein zweiter, veralteter Stand).
*/
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const fehler = [];
const pruefe = (bedingung, text) => {
  if (!bedingung) fehler.push(text);
};

function lies(pfad) {
  return existsSync(pfad) ? readFileSync(pfad, "utf8") : "";
}

/** Alle .ts/.tsx unter einem Ordner. */
function quellen(ordner) {
  const raus = [];
  for (const name of readdirSync(ordner)) {
    const voll = join(ordner, name);
    if (statSync(voll).isDirectory()) raus.push(...quellen(voll));
    else if (/\.tsx?$/.test(name)) raus.push(voll);
  }
  return raus;
}

// ── 1 · Kein Weg am Kern-Modul vorbei ───────────────────────────────────
const OHNE_KERN = new Set(["apps/web/src/lib/kern.ts"]);
for (const datei of quellen("apps/web/src")) {
  if (OHNE_KERN.has(datei)) continue;
  const inhalt = lies(datei);
  const ohneKommentar = inhalt.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const direkt = ohneKommentar.match(/fetch\(\s*["'`]\/[^"'`]*/g) || [];
  for (const treffer of direkt) {
    pruefe(false, `${datei}: ${treffer.trim()}… — absoluter Pfad. In der App zeigt er auf das Paket, nicht auf den Kern. kernUrl() benutzen.`);
  }
  const ws = ohneKommentar.match(/new WebSocket\(([^)]*)\)/g) || [];
  for (const treffer of ws) {
    pruefe(
      /kernWsUrl/.test(treffer),
      `${datei}: ${treffer} — der WebSocket muss ueber kernWsUrl() gehen, sonst spricht die App mit sich selbst.`,
    );
  }
}

// ── 2 · Die Konfiguration der Huelle ────────────────────────────────────
const konf = JSON.parse(lies("capacitor.config.json") || "{}");
pruefe(konf.appId === "de.zumpelars.lzintercom", "capacitor.config.json: appId muss de.zumpelars.lzintercom bleiben — eine Aenderung macht aus dem Update eine zweite App.");
pruefe(konf.webDir === "apps/web/dist", "capacitor.config.json: webDir muss auf apps/web/dist zeigen.");
pruefe(
  konf.ios?.backgroundColor === "#1E1F23" && konf.android?.backgroundColor === "#1E1F23",
  "capacitor.config.json: backgroundColor muss #1E1F23 sein (--bg der Oberflaeche), sonst blitzt beim Start eine fremde Farbe auf.",
);
pruefe(konf.server?.cleartext === true, "capacitor.config.json: server.cleartext muss an sein — der Kern im Produktionsnetz spricht http.");

// ── 3 · iOS: die Rechte, ohne die es am Gurt nicht geht ─────────────────
if (existsSync("ios")) {
  const plist = lies("ios/App/App/Info.plist");
  for (const [schluessel, warum] of [
    ["NSMicrophoneUsageDescription", "ohne den Satz stuerzt die App beim ersten Druck auf die Sprechtaste ab"],
    ["NSLocalNetworkUsageDescription", "ohne ihn fragt iOS nie nach dem lokalen Netz, und der Kern bleibt unerreichbar"],
    ["NSAllowsLocalNetworking", "ohne ATS-Ausnahme blockt iOS die http-Verbindung zum Kern"],
  ]) {
    pruefe(plist.includes(schluessel), `ios/App/App/Info.plist: ${schluessel} fehlt — ${warum}.`);
  }
  const dienst = lies("apps/server/src/discovery.ts").match(/SERVICE_TYPE = "([^"]+)"/)?.[1];
  pruefe(
    plist.includes(`<string>_${dienst}._tcp</string>`),
    `ios/App/App/Info.plist: NSBonjourServices nennt nicht _${dienst}._tcp (SERVICE_TYPE des Kerns) — iOS liefert dann nie einen Treffer.`,
  );
  pruefe(
    lies("ios/App/App/CoreFinderPlugin.swift").includes(`"_${dienst}._tcp."`) && lies("ios/App/App/SceneDelegate.swift").includes("CoreFinderPlugin()"),
    `ios/App/App: die Suche nach dem Kern (CoreFinderPlugin) fragt nicht nach _${dienst}._tcp oder ist nicht angemeldet.`,
  );
  pruefe(
    /<key>UIBackgroundModes<\/key>\s*<array>[\s\S]*?<string>audio<\/string>/.test(plist),
    "ios/App/App/Info.plist: UIBackgroundModes/audio fehlt — iOS friert die WebView ein, sobald der Bildschirm ausgeht, und das Beltpack ist mitten in der Sendung still.",
  );
}

// ── 4 · Android: dasselbe, anders geschrieben ───────────────────────────
if (existsSync("android")) {
  const manifest = lies("android/app/src/main/AndroidManifest.xml");
  for (const recht of ["RECORD_AUDIO", "MODIFY_AUDIO_SETTINGS", "ACCESS_NETWORK_STATE", "CHANGE_WIFI_MULTICAST_STATE"]) {
    pruefe(manifest.includes(recht), `android/app/src/main/AndroidManifest.xml: ${recht} fehlt.`);
  }
  const java = "android/app/src/main/java/de/zumpelars/lzintercom";
  const dienst = lies("apps/server/src/discovery.ts").match(/SERVICE_TYPE = "([^"]+)"/)?.[1];
  pruefe(
    lies(`${java}/CoreFinder.java`).includes(`"_${dienst}._tcp"`) && lies(`${java}/MainActivity.java`).includes("registerPlugin(CoreFinderPlugin.class)"),
    `${java}: die Suche nach dem Kern (CoreFinder) fragt nicht nach _${dienst}._tcp oder ist nicht angemeldet.`,
  );
  pruefe(
    manifest.includes('android:usesCleartextTraffic="true"'),
    "android/app/src/main/AndroidManifest.xml: usesCleartextTraffic fehlt — ab Android 9 blockt das System die http-Verbindung zum Kern.",
  );
  pruefe(
    existsSync("android/app/src/main/res/xml/network_security_config.xml"),
    "android/app/src/main/res/xml/network_security_config.xml fehlt — die Klartext-Ausnahme gehoert sichtbar in eine eigene Datei, nicht versteckt ins Manifest.",
  );
}

// ── 5 · Der Verbindungsschritt haengt in der App ────────────────────────
const app = lies("apps/web/src/App.tsx");
pruefe(existsSync("apps/web/src/views/KernVerbinden.tsx"), "apps/web/src/views/KernVerbinden.tsx fehlt.");
pruefe(
  app.includes("KernVerbinden") && app.includes("istNativeHuelle"),
  "apps/web/src/App.tsx: der Verbindungsschritt ist nicht eingehaengt — die App startet dann ohne Adresse in eine leere Oberflaeche.",
);
pruefe(
  lies("apps/web/src/main.tsx").includes("huelleVorbereiten()"),
  "apps/web/src/main.tsx: huelleVorbereiten() fehlt — ohne den Aufruf fehlt der App die sichere Flaeche unter Dynamic Island und Homebalken.",
);

// ── 6 · Kein zweiter, veralteter Stand der Web-Ausgabe im Repo ──────────
let verfolgt = "";
try {
  verfolgt = execFileSync("git", ["ls-files", "ios", "android"], { encoding: "utf8" });
} catch {
  /* kein Git-Baum (Tarball): dann ist auch nichts verfolgt */
}
for (const pfad of ["ios/App/App/public", "android/app/src/main/assets/public"]) {
  pruefe(!verfolgt.includes(pfad), `${pfad} liegt im Repo — die kopierte Web-Ausgabe entsteht bei \`cap sync\` und waere hier ein zweiter, veralteter Stand.`);
}

if (fehler.length) {
  console.error("app:check fehlgeschlagen:\n");
  for (const zeile of fehler) console.error(`  · ${zeile}`);
  process.exit(1);
}
console.log("app:check ok — Handy-Apps (iOS/Android) vollstaendig eingerichtet");
