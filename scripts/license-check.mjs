// Licence guard: nothing under GPL, AGPL, SSPL or an unclear licence may end
// up in what is shipped (LICENSE, point 6; THIRD_PARTY.md).
//
// Reads the lockfiles, not the network:
//   * npm — package-lock.json, every package that is not dev-only;
//   * Cargo — every Cargo.lock under vendor/, with the licence from the
//     crate's manifest in the local registry when it has been fetched
//     (`cargo fetch`), and a plain statement when it has not.
//
// Run: npm run license:check
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FORBIDDEN = /\b(A?GPL|SSPL|LGPL|EUPL|CC-BY-NC|BUSL|Commons Clause)\b/i;
const ALLOWED = /^(MIT|MIT-0|ISC|0BSD|BSD-2-Clause|BSD-3-Clause|Apache-2\.0|MPL-2\.0|BlueOak-1\.0\.0|CC0-1\.0|CC-BY-4\.0|CC-BY-3\.0|Unlicense|Python-2\.0|Zlib|Unicode-3\.0|Unicode-DFS-2016|BSL-1\.0|OpenSSL|NCSA|CDLA-Permissive-2\.0|WTFPL)$/i;

/**
 * An SPDX expression is fine when one side of every OR is allowed and every
 * side of an AND is. `LGPL OR MIT` passes — the MIT side is taken.
 */
export function verdict(licence) {
	if (!licence || typeof licence !== "string") return "unclear";
	const text = licence.replace(/[()]/g, " ").replace(/\s+WITH\s+\S+/gi, "").replace(/\//g, " OR ");
	const alternatives = text.split(/\s+OR\s+/i).map((part) => part.split(/\s+AND\s+/i).map((item) => item.trim()).filter(Boolean));
	if (alternatives.some((all) => all.length > 0 && all.every((item) => ALLOWED.test(item)))) return "ok";
	return FORBIDDEN.test(licence) ? "forbidden" : "unclear";
}

// Packages whose licence field is missing or unusual, looked at by hand.
const REVIEWED = {
	// name: "why it is fine"
	// The SIL Open Font License permits bundling and redistributing the font
	// files with an application; it only forbids selling the fonts on their own
	// and requires the licence to travel with them (it does, in the package).
	// Public Sans is the brand typeface and is shipped locally on purpose: the
	// system runs in event networks without internet, and fetching a font from
	// a CDN would also leak visitors (GDPR). Read 2026-12-22.
	"@fontsource-variable/public-sans": "OFL-1.1 — bundling the font with the app is allowed; licence ships in the package",
};

function npmFindings() {
	const lock = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8"));
	const findings = [];
	let count = 0;
	for (const [location, pkg] of Object.entries(lock.packages)) {
		if (!location || pkg.dev || pkg.link || !location.includes("node_modules/")) continue;
		const name = location.slice(location.lastIndexOf("node_modules/") + 13);
		count += 1;
		let licence = pkg.license;
		if (!licence) {
			try {
				const manifest = JSON.parse(readFileSync(path.join(root, location, "package.json"), "utf8"));
				licence = typeof manifest.license === "string" ? manifest.license : manifest.license?.type ?? manifest.licenses?.map((item) => item.type).join(" OR ");
			} catch {
				// Optional package for another platform: not installed here.
				if (pkg.optional) continue;
			}
		}
		const result = verdict(licence);
		if (result !== "ok" && !REVIEWED[name]) findings.push(`npm   ${name}@${pkg.version}: ${licence || "no licence stated"} (${result})`);
	}
	return { count, findings };
}

function cargoLocks(dir, found = []) {
	if (!existsSync(dir)) return found;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === "target" || entry.name === "node_modules") continue;
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) cargoLocks(full, found);
		else if (entry.name === "Cargo.lock") found.push(full);
	}
	return found;
}

function crateLicence(name, version) {
	const registry = path.join(process.env.CARGO_HOME || path.join(homedir(), ".cargo"), "registry", "src");
	if (!existsSync(registry)) return undefined;
	for (const index of readdirSync(registry)) {
		const manifest = path.join(registry, index, `${name}-${version}`, "Cargo.toml");
		if (!existsSync(manifest)) continue;
		const text = readFileSync(manifest, "utf8");
		return text.match(/^license\s*=\s*"([^"]+)"/m)?.[1] ?? (/^license-file\s*=/m.test(text) ? "license-file" : "");
	}
	return undefined;
}

function cargoFindings() {
	const findings = [];
	let count = 0;
	let unknown = 0;
	for (const lockFile of cargoLocks(path.join(root, "vendor"))) {
		const text = readFileSync(lockFile, "utf8");
		for (const block of text.split("[[package]]").slice(1)) {
			const name = block.match(/name = "([^"]+)"/)?.[1];
			const version = block.match(/version = "([^"]+)"/)?.[1];
			if (!name || !version || !/source = "registry/.test(block)) continue;
			count += 1;
			const licence = crateLicence(name, version);
			if (licence === undefined) {
				unknown += 1;
				continue;
			}
			const result = verdict(licence);
			if (result !== "ok" && !REVIEWED[name]) findings.push(`cargo ${name}@${version}: ${licence || "no licence stated"} (${result}) — ${path.relative(root, lockFile)}`);
		}
	}
	return { count, unknown, findings };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const npm = npmFindings();
	const cargo = cargoFindings();
	console.log(`npm:   ${npm.count} shipped packages read from package-lock.json`);
	console.log(`cargo: ${cargo.count} crates in vendor/ lockfiles${cargo.unknown ? `, ${cargo.unknown} not fetched on this machine and NOT checked` : ""}`);
	const findings = [...npm.findings, ...cargo.findings];
	if (findings.length > 0) {
		console.error(`\n${findings.length} package(s) with a forbidden or unclear licence:\n  ${findings.join("\n  ")}`);
		console.error("\nReplace the package, or — after reading its licence — add it to REVIEWED in scripts/license-check.mjs with the reason.");
		process.exit(1);
	}
	console.log("No GPL, AGPL, SSPL or unclear licence in what is shipped.");
}
