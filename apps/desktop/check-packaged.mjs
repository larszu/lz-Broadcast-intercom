// Starts the PACKAGED app and asks its core which audio path it runs.
//
// The bundle can build and the installer can be written while the app that
// comes out has no audio: the media engine's worker is a separate binary, one
// per platform and architecture, and nothing else notices when it is missing.
//
// Usage: node check-packaged.mjs [--arch x64]     (after electron-builder)
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const release = path.join(path.dirname(fileURLToPath(import.meta.url)), "release");
const arch = process.argv.includes("--arch") ? process.argv[process.argv.indexOf("--arch") + 1] : null;
const NAME = "LZ Broadcast Intercom";

function executable() {
	for (const dir of readdirSync(release)) {
		const candidates = [
			path.join(release, dir, `${NAME}.app`, "Contents", "MacOS", NAME),
			path.join(release, dir, `${NAME}.exe`),
		];
		const found = candidates.find((candidate) => existsSync(candidate));
		if (found) return found;
	}
	throw new Error(`No unpacked app under ${release}`);
}

const exe = executable();
const port = 4790 + Math.floor(Math.random() * 100);
const env = { ...process.env, PORT: String(port), TLS_PORT: String(port + 300), MEDIA_PORT: String(port + 600), INTERCOM_MDNS: "0" };
const args = [`--user-data-dir=${mkdtempSync(path.join(tmpdir(), "intercom-packaged-"))}`];
// On Apple Silicon, `arch -x86_64` runs the Intel half of a universal app under Rosetta.
const child = arch && process.platform === "darwin" ? spawn("arch", [`-${arch === "x64" ? "x86_64" : arch}`, exe, ...args], { env, stdio: "inherit" }) : spawn(exe, args, { env, stdio: "inherit" });

let status = null;
for (let i = 0; i < 120 && !status; i += 1) {
	await new Promise((resolve) => setTimeout(resolve, 500));
	status = await fetch(`http://localhost:${port}/api/media/status`).then((res) => res.json()).catch(() => null);
}
child.kill();
console.log(`${path.basename(path.dirname(exe))}${arch ? ` (${arch})` : ""}:`, JSON.stringify(status));
if (status?.engine !== "mediasoup") {
	console.error("The packaged app has no media engine — it would ship without audio.");
	process.exit(1);
}
process.exit(0);
