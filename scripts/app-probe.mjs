/**
 * Die Oberflaeche unter einer FREMDEN Herkunft pruefen — `npm run app:probe`
 *
 * ─── WARUM ES DAS GIBT ───────────────────────────────────────────────────
 *
 * Die Handy-App laeuft nicht dort, wo der Kern steht: ihre Seite kommt aus
 * dem Paket (capacitor://localhost bzw. https://localhost), der Kern aus
 * dem Netz. Der Dev-Server versteckt genau diesen Unterschied — dort ist
 * alles dieselbe Herkunft, und ein absoluter Pfad funktioniert, der in der
 * App ins Leere zeigt.
 *
 * Also wird hier die gebaute Oberflaeche auf einem EIGENEN Port
 * ausgeliefert, window.Capacitor vor dem ersten Skript gesetzt und der
 * ganze Weg einmal gegangen: Verbindungsschritt, falsche Adresse, richtige
 * Adresse, Beltpack. Das deckt CORS, den WebSocket ueber die Grenze und die
 * gespeicherte Adresse ab. NICHT ab deckt es, was nur die echte WebView
 * verbietet: Mixed Content, App Transport Security, das selbst ausgestellte
 * Zertifikat. Das prueft scripts/app-durchlauf.js in Simulator und Emulator.
 *
 * Lauf (Kern laeuft, wie beim Rauchtest):
 *   npm run build
 *   INTERCOM_ADMIN_PASSWORD=... MOCK_DEVICES=1 node apps/server/dist/index.js
 *   npm run app:probe                 # THEME=light fuer den hellen Satz
 *
 * Gefahren wird dasselbe Chrome wie in scripts/screenshots.mjs (CDP ueber
 * WebSocket, kein weiteres Paket). Die Bilder landen in OUT (Standard:
 * ein Ordner unter dem Systemtemp), nicht im Repo.
 */
import { createServer } from "node:http";
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const DIST = process.env.DIST || path.resolve(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "apps/web/dist");
const KERN = process.env.KERN || "http://127.0.0.1:4001";
const PORT = 8099;
const OUT = process.env.OUT || path.join(tmpdir(), "lzi-app-probe");
const THEME = process.env.THEME === "light" ? "light" : "dark";

const typen = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".woff2": "font/woff2", ".txt": "text/plain", ".webmanifest": "application/manifest+json" };
const srv = createServer((req, res) => {
	const roh = decodeURIComponent(req.url.split("?")[0]);
	let datei = path.join(DIST, roh);
	if (!existsSync(datei) || roh === "/") datei = path.join(DIST, "index.html");
	res.writeHead(200, { "Content-Type": typen[path.extname(datei)] || "application/octet-stream" });
	res.end(readFileSync(datei));
});
await new Promise((r) => srv.listen(PORT, r));

const profil = mkdtempSync(path.join(tmpdir(), "app-probe-"));
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
	"--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profil}`,
	"--no-first-run", "--disable-gpu", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
]);
process.on("exit", () => { chrome.kill(); srv.close(); try { rmSync(profil, { recursive: true, force: true }); } catch {} });

const endpoint = await new Promise((resolve, reject) => {
	let text = ""; const timer = setTimeout(() => reject(new Error("Chrome startet nicht")), 20000);
	chrome.stderr.on("data", (c) => { text += c; const m = text.match(/DevTools listening on (ws:\/\/\S+)/); if (m) { clearTimeout(timer); resolve(m[1]); } });
});
const cdp = new WebSocket(endpoint);
await new Promise((r) => cdp.on("open", r));
let id = 0; const wartend = new Map(); const logs = [];
cdp.on("message", (roh) => {
	const n = JSON.parse(roh.toString());
	if (n.method === "Runtime.consoleAPICalled") logs.push(n.params.args.map((a) => a.value ?? a.description).join(" "));
	if (n.method === "Log.entryAdded") logs.push(`[${n.params.entry.level}] ${n.params.entry.text}`);
	const w = wartend.get(n.id); if (!w) return; wartend.delete(n.id);
	n.error ? w.reject(new Error(n.error.message)) : w.resolve(n.result);
});
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const i = (id += 1); wartend.set(i, { resolve, reject }); cdp.send(JSON.stringify({ id: i, method, params, sessionId })); });
const { targetId } = await send("Target.createTarget", { url: "about:blank" });
const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
const an = (m, p) => send(m, p, sessionId);
await an("Page.enable"); await an("Runtime.enable"); await an("Log.enable");
await an("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await an("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: THEME }] });
// Die native Huelle vortaeuschen — VOR dem ersten Skript der Seite.
await an("Page.addScriptToEvaluateOnNewDocument", {
	source: `window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android', platform: 'android',
		nativePromise: async (plugin, methode) => {
			window.__suche = (window.__suche || []).concat(methode);
			const { hostname, port } = new URL(${JSON.stringify(KERN)});
			return methode === 'search' ? { cores: window.__suche.length < 5 ? [] : [{ name: 'Probe-Kern', hosts: ['127.0.0.2', hostname], port: Number(port) }] } : {};
		} };`,
});
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
const js = async (ausdruck) => {
	const res = await an("Runtime.evaluate", { expression: ausdruck, awaitPromise: true, returnByValue: true });
	if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || "Fehler auf der Seite");
	return res.result?.value;
};
const schuss = async (name) => {
	const { data } = await an("Page.captureScreenshot", { format: "png" });
	writeFileSync(path.join(OUT, name), Buffer.from(data, "base64"));
	console.log(`  Bild: ${path.join(OUT, name)}`);
};
import { mkdirSync } from "node:fs";
mkdirSync(OUT, { recursive: true });

await an("Page.navigate", { url: `http://localhost:${PORT}/` });
await warte(1500);
await js(`localStorage.setItem('lzi.darstellung', ${JSON.stringify(THEME)}); document.documentElement.setAttribute('data-theme', ${JSON.stringify(THEME)});`);
await warte(300);

console.log("1) Verbindungsschritt sichtbar?");
console.log("   Titel:", await js(`document.querySelector('.phoneSetupCard h1')?.textContent`));
console.log("   Feld: ", await js(`document.querySelector('.phoneSetupInput')?.placeholder`));
await schuss(`01-verbinden-${THEME}.png`);

console.log("1b) Gefundener Kern: erst Suche, dann Liste; Antippen verbindet?");
await js(`document.querySelector('.verbindenGefunden .phoneSetupHint')?.textContent`).then((text) => console.log("   zuerst:", text));
await warte(5000);
console.log("   Liste:", await js(`document.querySelector('.verbindenKern')?.innerText`));
await schuss(`01b-gefunden-${THEME}.png`);
await js(`document.querySelector('.verbindenKern').click()`);
await warte(6000);
console.log("   gespeicherte Adresse:", await js(`localStorage.getItem('lzi.kern')`), "· Suche beendet:", await js(`window.__suche.at(-1) === 'stop'`));
await js(`localStorage.removeItem('lzi.kern'); localStorage.removeItem('lzi.kern.zuletzt')`);
await an("Page.reload", {});
await warte(1500);

console.log("2) Falsche Adresse → klare Antwort?");
await js(`(() => { const i = document.querySelector('.phoneSetupInput');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(i, '10.255.255.1:4001'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
await js(`document.querySelector('.phoneSetupBtn').click()`);
await warte(5500);
console.log("   Fehlertext:", await js(`document.querySelector('.verbindenFehler')?.textContent`));
await schuss(`02-fehler-${THEME}.png`);

console.log("3) Richtige Adresse (fremde Herkunft!) → Beltpack?");
await js(`(() => { const i = document.querySelector('.phoneSetupInput');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(i, ${JSON.stringify(KERN)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
await js(`document.querySelector('.phoneSetupBtn').click()`);
await warte(3000);
console.log("   gespeicherte Adresse:", await js(`localStorage.getItem('lzi.kern')`));
console.log("   Adresszeile:        ", await js(`location.search`));
console.log("   Ueberschrift jetzt: ", await js(`document.querySelector('.phoneSetupCard h1, .phoneHeader h1')?.textContent`));
console.log("   Wechsel-Knopf da:", await js(`Boolean(document.querySelector('.phoneSetupWechsel'))`));
await schuss(`03-einrichtung-${THEME}.png`);

console.log("4) Einrichtung bestaetigen → Sprechtaste und Kanaele?");
await js(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.className.includes('phoneSetupBtn')); b && b.click(); })()`);
await warte(3500);
console.log("   verbunden:", await js(`document.querySelector('.phoneConn')?.textContent`));
console.log("   Kanaele:  ", await js(`document.querySelectorAll('.phoneSlot, .phoneChannelRow, .pttSliderTrack').length`));
await schuss(`04-beltpack-${THEME}.png`);

console.log("\nKonsole der Seite:");
for (const z of logs.filter((l) => /lzi-app|error|Error|failed/i.test(l)).slice(0, 12)) console.log("  ", z);
process.exit(0);
