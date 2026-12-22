/**
 * The README pictures, taken from the running system.
 *
 * WARUM ES DAS GIBT: bis Dezember 2026 stand unter den Bildern „captured from
 * the running app" — von Hand, auf einem 2880x1800-Schirm, mit Daten, die
 * niemand kannte. Nach dem Umbau der Oberflaeche (lzm-web: Anthrazit, Hell
 * und Dunkel, weiche Rundungen) zeigten alle sieben Bilder eine App, die es
 * nicht mehr gibt, und niemand haette sie von Hand in derselben Groesse neu
 * aufgenommen. Jetzt nimmt sie dieser Lauf auf: gleiche Masse, gleiche Daten,
 * jederzeit wiederholbar.
 *
 * Gefahren wird dasselbe Chrome wie in `scripts/media/browser-check.mjs`
 * (CDP ueber WebSocket, kein weiteres Paket). Die Masse treffen die alten
 * Bilder genau: 1440x900 bei doppelter Pixeldichte sind 2880x1800, und
 * 600x1290 sind 1200x2580.
 *
 * Lauf (Kern laeuft mit gebauter Oberflaeche, wie beim Rauchtest):
 *   npm run build
 *   INTERCOM_ADMIN_PASSWORD=check-admin-password npm run dev:server
 *   npm run docs:shots
 *
 * BASE=http://host:port, CHROME=/path/to/chrome, THEME=dark|light,
 * OUT=docs/screenshots setzen, wenn es woanders hin soll.
 */
import { adminCookie } from "./lib/admin-session.mjs";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const BASE = process.env.BASE || "http://localhost:4001";
const THEME = process.env.THEME === "light" ? "light" : "dark";
const WURZEL = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OUT = path.resolve(WURZEL, process.env.OUT || "docs/screenshots");
const CHROME =
	process.env.CHROME ||
	[
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		"/usr/bin/google-chrome",
		"/usr/bin/chromium-browser",
		"/usr/bin/chromium",
		"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
	].find((candidate) => existsSync(candidate));

if (!CHROME) {
	console.error("No Chrome found. Set CHROME=/path/to/chrome.");
	process.exit(2);
}

/* ── Demo-Daten ───────────────────────────────────────────────────────────
   Dieselben Namen wie in den alten Bildern, damit der Unterschied zwischen
   den Fassungen die Gestaltung ist und nicht der Inhalt. Angelegt wird nur,
   was fehlt: ein zweiter Lauf auf demselben Kern erzeugt keine Dubletten. */
const api = async (method, pfad, koerper) => {
	const res = await fetch(BASE + pfad, {
		method,
		headers: { "Content-Type": "application/json" },
		body: koerper ? JSON.stringify(koerper) : undefined,
	});
	if (!res.ok) throw new Error(`${method} ${pfad} → HTTP ${res.status}`);
	return res.json().catch(() => null);
};

const NUTZER = [
	{ name: "Anna Direktion", role: "director" },
	{ name: "Ben Kamera", role: "operator" },
	{ name: "Carla Ton", role: "operator" },
	{ name: "David Buehne", role: "talent" },
];
const GERAETE = [
	{ id: "bp-eth-1", label: "BP Ethernet 1", transport: "ethernet" },
	{ id: "bp-dect-2", label: "BP DECT 2", transport: "dect" },
	{ id: "bp-wifi-3", label: "BP WiFi 3", transport: "wifi" },
];

async function demodaten() {
	const stand = await api("GET", "/api/state");
	const vorhandeneNutzer = Object.values(stand.users || {}).map((u) => u.name);
	for (const nutzer of NUTZER) {
		if (!vorhandeneNutzer.includes(nutzer.name)) await api("POST", "/api/users", nutzer);
	}
	const nachNutzern = await api("GET", "/api/state");
	const nutzerListe = Object.values(nachNutzern.users || {});
	for (const [i, geraet] of GERAETE.entries()) {
		if (nachNutzern.devices?.[geraet.id]) continue;
		const nutzer = nutzerListe[i];
		await api("POST", "/api/devices", { ...geraet, userId: nutzer?.id });
	}
}

/* ── Chrome ──────────────────────────────────────────────────────────────*/
const profil = mkdtempSync(path.join(tmpdir(), "intercom-shots-"));
const chrome = spawn(
	CHROME,
	[
		"--headless=new",
		"--remote-debugging-port=0",
		`--user-data-dir=${profil}`,
		"--hide-scrollbars",
		"--force-device-scale-factor=1",
		"--no-first-run",
		"--no-sandbox",
		"about:blank",
	],
	{ stdio: ["ignore", "ignore", "pipe"] },
);
const aufraeumen = () => {
	chrome.kill();
	try {
		rmSync(profil, { recursive: true, force: true });
	} catch {}
};
process.on("exit", aufraeumen);

const endpoint = await new Promise((resolve, reject) => {
	let text = "";
	const timer = setTimeout(() => reject(new Error("Chrome did not start")), 20000);
	chrome.stderr.on("data", (chunk) => {
		text += chunk;
		const treffer = text.match(/DevTools listening on (ws:\/\/\S+)/);
		if (treffer) {
			clearTimeout(timer);
			resolve(treffer[1]);
		}
	});
});

const cdp = new WebSocket(endpoint);
await new Promise((resolve) => cdp.on("open", resolve));
let naechsteId = 0;
const wartend = new Map();
cdp.on("message", (roh) => {
	const nachricht = JSON.parse(roh.toString());
	const warter = wartend.get(nachricht.id);
	if (!warter) return;
	wartend.delete(nachricht.id);
	if (nachricht.error) warter.reject(new Error(nachricht.error.message));
	else warter.resolve(nachricht.result);
});
const send = (method, params = {}, sessionId) =>
	new Promise((resolve, reject) => {
		const id = (naechsteId += 1);
		wartend.set(id, { resolve, reject });
		cdp.send(JSON.stringify({ id, method, params, sessionId }));
	});

const { targetId } = await send("Target.createTarget", { url: "about:blank" });
const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
const an = (method, params) => send(method, params, sessionId);

await an("Page.enable");
await an("Runtime.enable");
await an("Network.enable");
// Die Sitzung des Admins: ohne sie steht vor der Konsole die Anmeldung.
const [cookieName, cookieWert] = adminCookie.split("=");
const url = new URL(BASE);
await an("Network.setCookie", {
	name: cookieName,
	value: cookieWert,
	domain: url.hostname,
	path: "/",
	httpOnly: true,
});

const warte = (ms) => new Promise((r) => setTimeout(r, ms));

async function js(ausdruck) {
	const res = await an("Runtime.evaluate", { expression: ausdruck, awaitPromise: true, returnByValue: true });
	if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || "page error");
	return res.result?.value;
}

async function masse(breite, hoehe) {
	await an("Emulation.setDeviceMetricsOverride", {
		width: breite,
		height: hoehe,
		deviceScaleFactor: 2,
		mobile: breite < 800,
	});
	// Headless Chrome meldet von sich aus „dunkel"; die Wahl steht hier und
	// nicht im Zufall der Umgebung.
	await an("Emulation.setEmulatedMedia", {
		features: [{ name: "prefers-color-scheme", value: THEME }],
	});
}

async function oeffne(pfad) {
	await an("Page.navigate", { url: BASE + pfad });
	await warte(1200);
	// Die Wahl im Kopf schlaegt die Systemvorgabe: beide auf denselben Wert.
	await js(`localStorage.setItem('lzi.darstellung', ${JSON.stringify(THEME)}); document.documentElement.setAttribute('data-theme', ${JSON.stringify(THEME)});`);
	await warte(300);
}

async function schuss(datei) {
	const { data } = await an("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
	const ziel = path.join(OUT, datei);
	writeFileSync(ziel, Buffer.from(data, "base64"));
	console.log(`  ✓  ${path.relative(WURZEL, ziel)}`);
}

/** Klickt den Knopf, dessen Beschriftung genau passt. */
async function klick(text) {
	const getroffen = await js(`(() => {
		const ziel = [...document.querySelectorAll('button, [role="button"], a')]
			.find((el) => el.textContent.trim() === ${JSON.stringify(text)});
		if (!ziel) return false;
		ziel.click();
		return true;
	})()`);
	if (!getroffen) throw new Error(`Bedienpunkt „${text}" nicht gefunden`);
	await warte(600);
}

mkdirSync(OUT, { recursive: true });
await demodaten();
console.log(`Screenshots (${THEME}) → ${path.relative(WURZEL, OUT)}`);

// ── Konsole: 1440x900 bei doppelter Dichte = 2880x1800 ───────────────────
await masse(1440, 900);

await oeffne("/");
// Der Startbildschirm kommt nur ohne geladene Show; mit einer geladenen
// Show steht die Konsole da. `showStart` haengt am ersten Rendern, also
// wird die Seite frisch geoeffnet, nachdem die Show entladen ist.
await schuss("01-start.png");

// Von der Startkarte in die Show — die gespeicherte „demo" oder eine neue.
const geladen = await js(`(async () => {
	const liste = await (await fetch('/api/configs')).json();
	const name = (liste.configs || []).includes('demo') ? 'demo' : null;
	if (name) { await fetch('/api/configs/load', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) }); return 'geladen'; }
	await fetch('/api/configs/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'demo' }) });
	return 'angelegt';
})()`);
console.log(`  ·  Show: ${geladen}`);

await oeffne("/?show=demo");
await js(`localStorage.setItem('wizardDone', '1'); localStorage.setItem('lzi.fuehrung.erledigt', '1');`);
await oeffne("/?show=demo");
await klick("Browse").catch(() => {});
await js(`(() => { const el = [...document.querySelectorAll('li')].find((l) => l.textContent.includes('demo')); el?.click(); return !!el; })()`);
await warte(900);
await schuss("02-monitor.png");

await klick("Setup");
await schuss("03-channels.png");
await klick("Devices & Users");
await schuss("04-devices.png");
await klick("Audio");
await schuss("05-audio.png");

// ── Beltpack: 600x1290 bei doppelter Dichte = 1200x2580 ──────────────────
await masse(600, 1290);
await oeffne("/?mode=client&fresh=1");
await js(`localStorage.removeItem('webClientLabel'); localStorage.removeItem('webClientUserId');`);
await oeffne("/?mode=client");
await schuss("07-phone-client.png");
await klick("Continue →").catch(async () => {
	await js(`document.querySelector('.phoneSetupBtn')?.click()`);
});
await warte(900);
await schuss("08-phone-beltpack.png");

cdp.close();
aufraeumen();
console.log("docs:shots fertig");
