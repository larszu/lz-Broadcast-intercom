#!/usr/bin/env node
/*
  Den Weg durch die App im Android-Emulator fahren (scripts/app-durchlauf.js),
  ueber die Fernsteuerung der WebView. Sie ist nur im Debug-Bau offen.
    node scripts/android-durchlauf.mjs <Adresse oder Link>
  Der Rechner heisst im Emulator 10.0.2.2.
*/
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import WebSocket from "ws";

const adresse = process.argv[2];
const APP_ID = process.env.APP_ID || "de.zumpelars.lzintercom";
if (!adresse) {
  console.error("Aufruf: android-durchlauf.mjs <Adresse>");
  process.exit(2);
}
const adb = (...a) => execFileSync("adb", a, { encoding: "utf8" }).trim();
const pid = adb("shell", "pidof", APP_ID).split(/\s+/)[0];
adb("forward", "tcp:9333", `localabstract:webview_devtools_remote_${pid}`);
const ziele = await (await fetch("http://127.0.0.1:9333/json")).json();
const seite = ziele.find((z) => z.type === "page" && z.url.startsWith("https://localhost"));
if (!seite) throw new Error(`keine App-Seite: ${JSON.stringify(ziele)}`);

const ws = new WebSocket(seite.webSocketDebuggerUrl);
await new Promise((ja, nein) => ws.on("open", ja).on("error", nein));
const ende = new Promise((ja) => {
  const uhr = setTimeout(() => ja("keine Antwort nach 150 s"), 150000);
  ws.on("message", (roh) => {
    const n = JSON.parse(roh.toString());
    if (n.method !== "Runtime.consoleAPICalled") return;
    const zeile = n.params.args.map((a) => a.value ?? a.description).join(" ");
    if (!zeile.startsWith("[lzi-probe]")) return;
    console.log(zeile);
    if (zeile.includes("FERTIG")) {
      clearTimeout(uhr);
      ja(zeile);
    }
  });
});
ws.send(JSON.stringify({ id: 1, method: "Runtime.enable" }));
const skript = readFileSync(new URL("./app-durchlauf.js", import.meta.url), "utf8");
ws.send(JSON.stringify({ id: 2, method: "Runtime.evaluate", params: { expression: `window.__lziAdresse=${JSON.stringify(adresse)};\n${skript}` } }));
const ergebnis = await ende;
ws.close();
if (!ergebnis.includes("FERTIG ok")) {
  console.log(`::error::die App erreicht den Kern nicht oder bekommt kein Mikrofon: ${ergebnis}`);
  process.exit(1);
}
