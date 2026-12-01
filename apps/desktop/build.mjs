// Baut die beiden JS-Buendel der Desktop-Huelle mit esbuild:
//
//   dist/main.cjs    — der Electron-Main-Prozess (src/main.ts)
//   dist/preload.cjs — Preload des Fensters (src/preload.ts), Token-Bruecke
//   dist/server.cjs  — der Intercom-Kern (apps/server/src/index.ts), inklusive
//                      @broadcast/shared, express, ws, cors, adm-zip in EINER
//                      Datei
//
// Warum buendeln statt node_modules mitliefern: der Kern ist ein
// Workspace-Paket, dessen Abhaengigkeiten ins Wurzel-node_modules gehoisted
// werden. Was genau dort landet, haengt von der npm-Version ab — electron-
// builder eine verlaessliche Dateiliste zu geben ist damit fragil. Ein einziges
// gebuendeltes .cjs ist reproduzierbar und braucht zur Laufzeit keine
// node_modules. Es liegt als extraResource neben dem asar (siehe
// electron-builder.js), weil ein Kindprozess nicht aus dem asar geforkt wird.
import { build } from "esbuild";
import { chmodSync, copyFileSync, existsSync, rmSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, "dist");
const serverEntry = path.join(here, "..", "server", "src", "index.ts");

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const common = {
	bundle: true,
	platform: "node",
	// Electron 45 bringt Node 24 mit; der Kern und der Main-Prozess laufen beide
	// in diesem Node. mediasoup verlangt Node >= 22.
	target: "node22",
	format: "cjs",
	outExtension: { ".js": ".cjs" },
	logLevel: "info",
};

// Main-Prozess. `electron` ist zur Laufzeit vorhanden und darf NICHT gebuendelt
// werden.
await build({
	...common,
	entryPoints: { main: path.join(here, "src", "main.ts"), preload: path.join(here, "src", "preload.ts") },
	outdir: dist,
	external: ["electron"],
});

// Intercom-Kern. `vosk` ist eine optionale native Abhaengigkeit (Spracherkennung)
// und wird per createRequire zur Laufzeit geladen — der Kern faengt ihr Fehlen
// bereits ab. `bufferutil`/`utf-8-validate` sind optionale native Beschleuniger
// von `ws`, ebenfalls guarded. Alle drei bleiben extern, damit esbuild nicht an
// nativem Code scheitert; fehlen sie zur Laufzeit, laeuft der Kern ohne sie.
//
// Der Kern ist ESM und nutzt `import.meta.url` (fuer __dirname und
// createRequire). Im CJS-Bundle waere `import.meta.url` leer -> fileURLToPath
// wuerfe beim Start. Deshalb wird es auf eine aus `__filename` berechnete
// file://-URL umdefiniert; `__filename`/`require` liefert die CJS-Ausgabe
// nativ. So laeuft server.cjs als forkbares CJS und die __dirname-Ableitung
// bleibt gueltig (im gepackten Betrieb ueberschreiben ohnehin die Env-Variablen
// WEB_DIST/INTERCOM_DATA_DIR die abgeleiteten Pfade).
await build({
	...common,
	entryPoints: { server: serverEntry },
	outdir: dist,
	// `mediasoup` (Opus/WebRTC) is bundled: its JavaScript is plain, and the
	// worker binary it starts lies next to the bundle (see below; the main
	// process points MEDIASOUP_WORKER_BIN at it). `opusscript` loads a .wasm
	// from its own folder and is shipped as that folder (electron-builder.js).
	external: ["vosk", "opusscript", "bufferutil", "utf-8-validate"],
	define: { "import.meta.url": "__importMetaUrl" },
	banner: { js: "const __importMetaUrl = require('node:url').pathToFileURL(__filename).href;" },
});

// The mediasoup worker for this machine's platform and architecture. A
// universal macOS build needs a second one for Intel; the release workflow
// builds it and puts it into dist/workers/darwin-x64/ before packaging.
const workerName = process.platform === "win32" ? "mediasoup-worker.exe" : "mediasoup-worker";
const workerSource = path.join(here, "..", "..", "node_modules", "mediasoup", "worker", "out", "Release", workerName);
const workerDir = path.join(dist, "workers", `${process.platform}-${process.arch}`);
if (existsSync(workerSource)) {
	mkdirSync(workerDir, { recursive: true });
	copyFileSync(workerSource, path.join(workerDir, workerName));
	chmodSync(path.join(workerDir, workerName), 0o755);
	console.log("desktop: mediasoup worker ->", workerDir);
} else {
	// Said, not hidden: without the worker the packaged app has no audio.
	console.error(`desktop: NO mediasoup worker at ${workerSource} — the app would start without audio.`);
	process.exitCode = 1;
}

console.log("desktop: main.cjs + preload.cjs + server.cjs gebaut ->", dist);
