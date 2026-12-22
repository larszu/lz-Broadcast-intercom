// electron-builder-Konfiguration der Desktop-Huelle. Erzeugt .exe (Windows) und
// .dmg + .zip (macOS) plus die Auto-Update-Manifeste — dieselbe Gattung
// Artefakte wie beim Cable Planner.
//
// Kein bezahltes Signing-Zertifikat vorhanden: macOS wird ad-hoc signiert
// (identity '-'), damit Gatekeeper auf Apple Silicon die Binary ueberhaupt
// annimmt; Windows bleibt unsigniert (SmartScreen zeigt "Unbekannter
// Herausgeber", bis ein CA-Zertifikat via CSC_LINK hinterlegt ist).
// Signierung: lz-lizenz/docs/signierung.md. Ohne Secrets ad hoc wie bisher.
const { anwenden } = require("./scripts/signierung.cjs");

const year = new Date().getFullYear();

// Ohne Leerzeichen: GitHub macht aus einem Leerzeichen im Dateinamen einen
// Punkt, das Manifest einen Bindestrich — bis v0.3.0 zeigten latest.yml und
// latest-mac.yml deshalb auf Dateien, die es nicht gab (404). Der Name ist
// zugleich die Angabe, an der die App ihr Paket erkennt (src/updates.ts).
const file = "LZ-Broadcast-Intercom-${version}";

const basis = {
	appId: "net.broadcastintercom.app",
	productName: "LZ Broadcast Intercom",
	copyright: `Copyright © ${year} Lars Zumpe`,
	// Auto-Update-Quelle. electron-builder bettet daraus die app-update.yml ins
	// Paket ein; die release.yml haengt latest*.yml + Blockmaps ans Release, der
	// eingebaute Updater findet sie dort.
	publish: [{ provider: "github", owner: "larszu", repo: "lz-Broadcast-intercom", releaseType: "release" }],
	// Nur der Main-Prozess kommt ins asar. Der Kern (server.cjs) und das Web-UI
	// liegen als extraResources daneben (siehe unten) — der Kern, weil ein
	// Kindprozess nicht aus dem asar geforkt werden kann; das UI, weil es der
	// Kern von der Platte ausliefert.
	// electron-updater ist in main.cjs gebuendelt; node_modules braucht es nicht.
	files: ["dist/main.cjs", "dist/preload.cjs", "package.json", "!node_modules/**"],
	extraResources: [
		{ from: "dist/server.cjs", to: "server.cjs" },
		{ from: "../web/dist", to: "web" },
		// The media engine's worker process, one folder per platform-arch.
		{ from: "dist/workers", to: "workers" },
		// Opus decoder for the transcript (JavaScript plus its .wasm).
		{ from: "../../node_modules/opusscript", to: "node_modules/opusscript" },
	],
	// Kein natives Modul im Paket (der Kern ist ein einzelnes gebuendeltes .cjs,
	// vosk bleibt extern), also nichts zu rebuilden. Das spart auf jedem
	// Runner den Electron-Rebuild und haelt den Universal-Merge trivial:
	// beide Arch-asars sind byte-gleich, es bleibt bei EINEM app.asar.
	npmRebuild: false,
	directories: {
		buildResources: "build",
		output: "release",
	},
	mac: {
		category: "public.app-category.utilities",
		// Universal-Build (arm64 + x64 in einer .app): nativ auf Apple Silicon,
		// weiterhin auf Intel. dmg = Download; zip = was der Auto-Updater braucht
		// (Squirrel.Mac spielt Updates nur aus einem zip ein, latest-mac.yml
		// zeigt darauf).
		target: [
			{ target: "dmg", arch: "universal" },
			{ target: "zip", arch: "universal" },
		],
		artifactName: file + "-${arch}.${ext}",
		icon: "build/icon.icns",
		// The media workers are single-architecture binaries that are the same
		// files in both halves of the universal build; say so, or the merge
		// refuses them.
		x64ArchFiles: "Contents/Resources/workers/**",
		// Ad-hoc-Signatur: arm64-macOS laedt vollstaendig unsignierte Binaries
		// nicht, die Platzhalter-Signatur "-" genuegt der OS-Pruefung. Der Nutzer
		// sieht beim ersten Start weiter den "unbekannter Entwickler"-Dialog und
		// oeffnet per Rechtsklick -> Oeffnen (kein Apple-Developer-ID noetig).
		identity: "-",
		hardenedRuntime: false,
		gatekeeperAssess: false,
	},
	win: {
		target: [
			{ target: "nsis", arch: "x64" },
			{ target: "portable", arch: "x64" },
		],
		artifactName: file + "-${arch}.${ext}",
		icon: "build/icon.ico",
	},
	nsis: {
		oneClick: false,
		allowToChangeInstallationDirectory: true,
		perMachine: false,
		shortcutName: "LZ Broadcast Intercom",
		createDesktopShortcut: true,
		createStartMenuShortcut: true,
	},
	portable: {
		artifactName: file + "-portable.${ext}",
	},
};

module.exports = anwenden(basis, { entitlements: "build/entitlements.mac.plist" });
