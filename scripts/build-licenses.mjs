// Writes the "Open-source licences" page that every shipped form of the
// intercom carries: the desktop app, the browser UI the core serves, and —
// through the same file — the images and packages built from this repository.
//
// Source of truth is what is actually installed: every non-dev package of
// package-lock.json with the licence text found in its folder, plus the
// notices of material that is not an npm package (vendor/, libopus, the
// media worker, Electron).
//
// Run: node scripts/build-licenses.mjs     (part of `npm run build`)
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "apps", "web", "public", "open-source-licenses.txt");
const read = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim() : "");

function licenceText(dir) {
	if (!existsSync(dir)) return "";
	const file = readdirSync(dir).find((name) => /^(licen[sc]e|copying)(\.|-|$)/i.test(name));
	return file ? read(path.join(dir, file)) : "";
}

const lock = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8"));
const packages = [];
for (const [location, pkg] of Object.entries(lock.packages)) {
	if (!location.includes("node_modules/") || pkg.dev || pkg.link) continue;
	const dir = path.join(root, location);
	if (!existsSync(dir)) continue;
	packages.push({ name: location.slice(location.lastIndexOf("node_modules/") + 13), version: pkg.version, licence: pkg.license || "see text", text: licenceText(dir) });
}
packages.sort((a, b) => a.name.localeCompare(b.name));

const rule = "=".repeat(78);
const sections = [
	`LZ Broadcast Intercom — open-source licences\n\nThis product contains the third-party software listed below. LZ Broadcast\nIntercom itself is proprietary (see LICENSE); nothing here changes the terms\nof the listed components.`,
	`${rule}\ntalktome — Apache-2.0 — origin of the media pattern, the client protocol and\nthe material under vendor/talktome\n${rule}\n\n${read(path.join(root, "vendor", "talktome", "NOTICE"))}\n\n${read(path.join(root, "vendor", "talktome", "LICENSE"))}`,
	`${rule}\nmediasoup worker (C++), started as its own process — ISC\nBuilt from mediasoup; contains libuv (MIT), OpenSSL (Apache-2.0), libsrtp\n(BSD-3-Clause), usrsctp (BSD-3-Clause), abseil-cpp (Apache-2.0), flatbuffers\n(Apache-2.0), libwebrtc parts (BSD-3-Clause).\n${rule}\n\n${licenceText(path.join(root, "node_modules", "mediasoup"))}`,
	`${rule}\nlibopus (inside opusscript) — BSD-3-Clause\n${rule}\n\n${read(path.join(root, "node_modules", "opusscript", "build", "COPYING.libopus"))}`,
	`${rule}\nDesktop app only: Electron (MIT), Chromium (BSD-3-Clause and others), Node.js\n(MIT). Their full notices are the files LICENSE and LICENSES.chromium.html\nnext to the application.\n${rule}`,
	...packages.map((pkg) => `${rule}\n${pkg.name} ${pkg.version} — ${pkg.licence}\n${rule}\n\n${pkg.text || "(The package ships no licence file; the licence named above applies.)"}`),
];

mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, `${sections.join("\n\n\n")}\n`);
const without = packages.filter((pkg) => !pkg.text).length;
console.log(`open-source-licenses.txt: ${packages.length} packages, ${without} without a licence file of their own`);
