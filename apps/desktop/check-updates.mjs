// Takes the PACKAGED app through an update, against a stand-in for GitHub.
//
// The unit tests cover the sequence; this covers what only the packaged app
// has: the embedded update channel (app-update.yml), electron-updater reading
// a release, the buttons' bridge into the window, and the file names. Chromium
// is told that github.com is this machine — the app itself knows no test mode.
//
//   offline            → silent at start, said when asked
//   new release        → offered, nothing downloaded
//   file altered       → refused, nothing left behind
//   file as described  → ready; the installer itself is NOT started
//
// Usage: node check-updates.mjs [--shots <dir>]     (after electron-builder)
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generate } from "selfsigned";
import { updateCheckFixture } from "./update-check-fixture.mjs";

const NAME = "LZ Broadcast Intercom";
const VERSION = "99.0.0";
const mac = process.platform === "darwin";
const release = path.join(path.dirname(fileURLToPath(import.meta.url)), "release");
const exe = readdirSync(release)
	.map((dir) => (mac ? path.join(release, dir, `${NAME}.app`, "Contents", "MacOS", NAME) : path.join(release, dir, `${NAME}.exe`)))
	.find(existsSync);
if (!exe) throw new Error(`No unpacked app under ${release}`);
const shots = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : null;

// A Developer ID app takes Squirrel.Mac's ZIP path. Its local updater requires
// a genuinely signed app, so serve the actual ZIP produced by electron-builder
// (under the fixture's future version URL), never a synthetic ZIP/DMG.
const bundle = mac ? path.resolve(exe, "..", "..", "..") : null;
const signing = bundle ? spawnSync("codesign", ["-dv", "--verbose=2", bundle], { encoding: "utf8", timeout: 5000 }) : null;
if (signing && (signing.error || signing.status !== 0)) throw new Error("Cannot inspect packaged macOS signature");
const fixture = updateCheckFixture({ platform: process.platform, version: VERSION, signing: signing ? `${signing.stdout}${signing.stderr}` : null, artifacts: readdirSync(release) });
if (mac && process.env.EXPECT_SIGNED_MAC === "1" && fixture.way !== "restart") throw new Error("The macOS release package must have a Developer ID signature");
if (mac && fixture.way === "restart") {
	for (const [command, args] of [["codesign", ["--verify", "--deep", "--strict", bundle]], ["xcrun", ["stapler", "validate", bundle]]]) {
		const result = spawnSync(command, args, { stdio: "inherit", timeout: 120_000 });
		if (result.error || result.status !== 0) throw new Error(`${command}: signed/notarized app verification failed`);
	}
}
const { file } = fixture;
const installer = readFileSync(path.join(release, fixture.artifact));
if (mac && fixture.way === "restart" && !installer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) throw new Error("Packager did not produce a ZIP file");
const altered = Buffer.from(installer);
altered[Math.floor(altered.length / 2)] ^= 1;
const sha512 = createHash("sha512").update(installer).digest("base64");
const manifest = `version: ${VERSION}\nfiles:\n  - url: ${file}\n    sha512: ${sha512}\n    size: ${installer.length}\npath: ${file}\nsha512: ${sha512}\nreleaseDate: '2099-01-02T03:04:05.000Z'\n`;
const repo = "/larszu/lz-Broadcast-intercom/releases";
const feed = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><id>x</id><link href="https://github.com${repo}/tag/v${VERSION}"/><title>v${VERSION}</title><content type="html">&lt;ul&gt;&lt;li&gt;First change&lt;/li&gt;&lt;li&gt;Second change&lt;/li&gt;&lt;/ul&gt;</content></entry></feed>`;

let body = altered;
const asked = [];
const { private: key, cert } = await generate([{ name: "commonName", value: "github.com" }], { keySize: 2048 });
const github = createServer({ key, cert }, (req, res) => {
	asked.push(req.url);
	const send = (type, content) => res.writeHead(200, { "content-type": type, "content-length": Buffer.byteLength(content) }).end(content);
	if (req.url === `${repo}.atom`) return send("application/atom+xml", feed);
	if (req.url === `${repo}/latest`) return send("application/json", JSON.stringify({ tag_name: `v${VERSION}` }));
	if (req.url.startsWith(`${repo}/download/v${VERSION}/latest`)) return send("text/yaml", manifest);
	if (req.url === `${repo}/download/v${VERSION}/${file}`) return send("application/octet-stream", body);
	return res.writeHead(404).end();
});

const port = 4890 + Math.floor(Math.random() * 80);
const [githubPort, debugPort] = [port + 900, port + 1000];
const downloaded = path.join(homedir(), "Downloads", file);
const app = spawn(exe, [
	`--user-data-dir=${mkdtempSync(path.join(tmpdir(), "intercom-updates-"))}`,
	`--remote-debugging-port=${debugPort}`,
	`--host-resolver-rules=MAP github.com:443 127.0.0.1:${githubPort}`,
	"--ignore-certificate-errors",
], {
	env: { ...process.env, PORT: String(port), TLS_PORT: String(port + 300), MEDIA_PORT: String(port + 600), INTERCOM_MDNS: "0", INTERCOM_ADMIN_PASSWORD: "check-admin-password" },
	stdio: "ignore",
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, look, ms = 60_000) {
	const end = Date.now() + ms;
	for (;;) {
		const found = await look().catch(() => undefined);
		if (found) return found;
		if (Date.now() > end) throw new Error(`timed out: ${what} (last state: ${JSON.stringify(await bridge("get()").catch(() => null))})`);
		await sleep(300);
	}
}
let failed = 0;
function check(name, ok, detail = "") {
	if (!ok) failed += 1;
	console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : ` — ${detail}`}`);
}

let socket;
let nextId = 1;
const cdp = (method, params = {}) => new Promise((resolve, reject) => {
	const id = nextId++;
	const listener = (event) => {
		const message = JSON.parse(event.data);
		if (message.id !== id) return;
		socket.removeEventListener("message", listener);
		if (message.error || message.result.exceptionDetails) reject(new Error(JSON.stringify(message.error ?? message.result.exceptionDetails)));
		else resolve(message.result);
	};
	socket.addEventListener("message", listener);
	socket.send(JSON.stringify({ id, method, params }));
});
const page = async (expression) => (await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.value;
const bridge = (call) => page(`window.intercomDesktop.updates.${call}`);
const phase = (wanted) => until(`phase ${wanted}`, async () => {
	const state = await bridge("get()");
	return state.phase === wanted ? state : null;
});
const click = (label) => until(`button "${label}"`, () => page(`(() => { const b = [...document.querySelectorAll("button, li")].find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)})); b?.click(); return Boolean(b); })()`), 10_000);
const shot = async (name) => {
	if (!shots) return;
	await sleep(400);
	writeFileSync(path.join(shots, `${name}.png`), Buffer.from((await cdp("Page.captureScreenshot")).data, "base64"));
};
const loaded = () => asked.some((url) => url.endsWith(file));

try {
	const target = await until("window", async () => {
		const pages = await fetch(`http://127.0.0.1:${debugPort}/json`).then((res) => res.json());
		return pages.find((item) => item.type === "page" && item.url.startsWith(`http://localhost:${port}`));
	});
	socket = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
	await until("window ready", () => page("Boolean(window.intercomDesktop?.updates) && document.readyState === 'complete'"));

	check("offline at start: nothing is said", (await phase("idle")).problem === undefined);
	await bridge("check()");
	const offline = await bridge("get()");
	check("offline when asked: named as that", offline.phase === "problem" && offline.problem === "offline", JSON.stringify(offline));

	await new Promise((resolve) => github.listen(githubPort, "127.0.0.1", resolve));
	await bridge("check()");
	const offer = await bridge("get()");
	check("the release is offered with version, date and changes", offer.phase === "available" && offer.version === VERSION && offer.releaseDate?.startsWith("2099") && offer.notes === "• First change\n• Second change", JSON.stringify(offer));
	await sleep(1500);
	check("nothing was downloaded without being asked", !loaded());
	check("this copy takes the right way", offer.way === fixture.way, offer.way);

	// The operator's window: signed in, a show open. The rest by its buttons.
	await page(`(async () => {
		const post = (url, body) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
		await post("/api/admin/login", { password: "check-admin-password" });
		await post("/api/configs/new", { name: "update-check" });
		await post("/api/users", { name: "Operator", role: "operator" });
		await post("/api/configs/save", {});
		localStorage.setItem("wizardDone", "1");
		location.reload();
	})()`);
	await sleep(1000);
	await click("Browse");
	await click("update-check");
	await click(`Update ${VERSION}`);
	await shot("1-available");

	await click("Download");
	const refused = await until("an answer to the altered file", async () => {
		const state = await bridge("get()");
		return ["problem", "ready"].includes(state.phase) ? state : null;
	});
	check("an altered file is refused", loaded() && refused.phase === "problem" && refused.problem === "integrity", JSON.stringify(refused));
	if (fixture.way === "installer") check("and nothing of it stays", !existsSync(downloaded) && !existsSync(`${downloaded}.part`));
	await shot("2-refused");

	body = installer;
	const station = new WebSocket(`ws://localhost:${port}/ws`);
	station.addEventListener("open", () => station.send(JSON.stringify({ type: "register_device", payload: { id: "update-check", label: "Camera 1", transport: "wifi" } })));
	await click("Try again");
	check("the described file is taken", (await phase("ready")).phase === "ready");
	if (fixture.way === "installer") check("and lies in Downloads", existsSync(downloaded));
	await until("connected stations in the window", () => page(`/connected right now: 1/.test(document.querySelector("[role=dialog]")?.textContent)`), 10_000);
	check("the window says that a station would be cut off", true);
	await shot("3-ready");
	await sleep(1500);
	check("the app keeps running until the operator installs", app.exitCode === null && (await fetch(`http://localhost:${port}/api/state`)).ok);
} catch (error) {
	check(error.message, false);
} finally {
	app.kill();
	github.close();
	if (fixture.way === "installer") rmSync(downloaded, { force: true });
}
if (failed) process.exit(1);
process.exit(0);
