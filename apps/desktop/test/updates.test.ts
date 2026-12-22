// The desktop app's updates: three steps, each asked for; only the file the
// manifest describes; whatever goes wrong, the installed app stays.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { DesktopUpdateState } from "@broadcast/shared";
import {
	downloadVerified, expectedFile, FILE_PREFIX, notesText, offerFrom, problemOf, releasePage, UpdateError, Updates, updateWay, verifyFile,
	type Manifest, type ManifestFile, type Offer, type UpdatePort,
} from "../src/updates";

const sha = (data: Buffer) => createHash("sha512").update(data).digest("base64");
const SOME_SHA = sha(Buffer.from("x"));
const manifest = (version: string, ...urls: string[]): Manifest => ({ version, files: urls.map((url) => ({ url, sha512: SOME_SHA, size: 1 })) });
const is = (problem: string) => (error: unknown) => error instanceof UpdateError && error.problem === problem;

test("which way: a Mac without Developer ID and a portable .exe cannot replace themselves", () => {
	const way = (platform: string, portable: boolean, codesign: string | null) => updateWay({ platform, portable, codesign });
	assert.equal(way("darwin", false, "Signature=adhoc\nTeamIdentifier=not set\n"), "installer");
	assert.equal(way("darwin", false, null), "installer");
	assert.equal(way("darwin", false, "Authority=Developer ID Application\nTeamIdentifier=ABCDE12345\n"), "restart");
	assert.equal(way("win32", false, null), "restart");
	assert.equal(way("win32", true, null), "page");
	assert.equal(way("linux", false, null), "page");
	assert.equal(releasePage("1.2.3"), "https://github.com/larszu/lz-Broadcast-intercom/releases/tag/v1.2.3");
});

test("the manifest must name this product, version, architecture and format", () => {
	const mac = manifest("0.4.0", "LZ-Broadcast-Intercom-0.4.0-universal.zip", "LZ-Broadcast-Intercom-0.4.0-universal.dmg");
	assert.equal(offerFrom(mac, "darwin", "installer").file.url, "LZ-Broadcast-Intercom-0.4.0-universal.dmg");
	assert.equal(offerFrom(mac, "darwin", "restart").file.url, "LZ-Broadcast-Intercom-0.4.0-universal.zip");
	assert.throws(() => offerFrom(mac, "win32", "restart"), is("package"), "another platform");
	assert.throws(() => offerFrom(manifest("0.4.0", "LZ-Broadcast-Intercom-0.3.0-x64.exe"), "win32", "restart"), is("package"), "another version");
	assert.throws(() => offerFrom(manifest("0.4.0", "LZ-Cable-Planner-0.4.0-x64.exe"), "win32", "restart"), is("package"), "another product");
	assert.throws(() => offerFrom(manifest("0.4.0", "LZ-Broadcast-Intercom-0.4.0-arm64.exe"), "win32", "restart"), is("package"), "another architecture");
	assert.throws(() => offerFrom(manifest("../0.4.0"), "win32", "restart"), is("package"));
	const bare: Manifest = { version: "0.4.0", files: [{ url: "LZ-Broadcast-Intercom-0.4.0-x64.exe", sha512: "" }] };
	assert.throws(() => offerFrom(bare, "win32", "restart"), is("package"), "no checksum");
});

test("electron-builder writes the file names the app looks for, without a space", () => {
	const config = require("../electron-builder.js");
	const name = (pattern: string, arch: string, ext: string) => pattern.replace("${version}", "1.2.3").replace("${arch}", arch).replace("${ext}", ext);
	assert.equal(name(config.mac.artifactName, "universal", "dmg"), expectedFile("darwin", "installer", "1.2.3"));
	assert.equal(name(config.mac.artifactName, "universal", "zip"), expectedFile("darwin", "restart", "1.2.3"));
	assert.equal(name(config.win.artifactName, "x64", "exe"), expectedFile("win32", "restart", "1.2.3"));
	for (const part of [config.mac, config.win, config.portable]) assert.match(part.artifactName, new RegExp(`^${FILE_PREFIX}-[^ ]+$`));
	assert.equal(config.publish[0].repo, "lz-Broadcast-intercom");
});

test("release notes arrive as HTML and are shown as text", () => {
	assert.equal(notesText("<h2>What&#39;s Changed</h2>\n<ul>\n<li>A &amp; B by <a href=\"https://x\">@y</a></li>\n<li>C</li>\n</ul>"), "What's Changed\n• A & B by @y\n• C");
	assert.equal(notesText(null), "");
	assert.equal(notesText("abcdef", 3), "abc…");
});

async function serve(handler: RequestListener, run: (base: string) => Promise<void>) {
	const server = createServer(handler);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
	} finally {
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
	}
}

test("download: only the described file gets its name, nothing else stays behind", async () => {
	const data = Buffer.alloc(300_000, 7);
	const good: ManifestFile = { url: "app.dmg", sha512: sha(data), size: data.length };
	const target = path.join(mkdtempSync(path.join(tmpdir(), "intercom-update-")), "app.dmg");
	const clean = () => assert.ok(!existsSync(target) && !existsSync(`${target}.part`));
	const never = new AbortController().signal;
	let requests = 0;
	const answer: RequestListener = (req, res) => {
		requests += 1;
		if (req.url === "/missing") return void res.writeHead(404).end();
		if (req.url === "/cut") {
			res.writeHead(200, { "content-length": String(data.length) });
			res.write(data.subarray(0, 1000));
			return void setTimeout(() => res.destroy(), 20);
		}
		if (req.url === "/hangs") {
			res.writeHead(200);
			return void res.write(data.subarray(0, 1000));
		}
		res.end(data);
	};
	let gone = "";
	await serve(answer, async (base) => {
		gone = base;
		await assert.rejects(downloadVerified(`${base}/missing`, good, target, () => {}, never), is("download"));
		await assert.rejects(downloadVerified(`${base}/ok`, { ...good, sha512: SOME_SHA }, target, () => {}, never), is("integrity"));
		clean();
		await assert.rejects(downloadVerified(`${base}/ok`, { ...good, size: 1000 }, target, () => {}, never), is("integrity"), "longer than announced");
		clean();
		await assert.rejects(downloadVerified(`${base}/cut`, good, target, () => {}, never));
		clean();
		const abort = new AbortController();
		setTimeout(() => abort.abort(), 50);
		await assert.rejects(downloadVerified(`${base}/hangs`, good, target, () => {}, abort.signal));
		clean();

		const seen: number[] = [];
		await downloadVerified(`${base}/ok`, good, target, (percent) => seen.push(percent), never);
		assert.deepEqual(readFileSync(target), data);
		assert.equal(seen.at(-1), 100);
		const before = requests;
		await downloadVerified(`${base}/ok`, good, target, () => {}, never);
		assert.equal(requests, before, "a right file is not loaded twice");

		writeFileSync(target, "tampered");
		await assert.rejects(verifyFile(target, good), is("integrity"), "changed between download and install");
		await downloadVerified(`${base}/ok`, good, target, () => {}, never);
		await verifyFile(target, good);
	});
	await assert.rejects(downloadVerified(`${gone}/ok`, good, `${target}2`, () => {}, never), (error) => problemOf(error, "download") === "offline");
});

const OFFER: Offer = { version: "0.4.0", releaseDate: "2027-01-02T03:04:05.000Z", notes: "• New", file: { url: "f", sha512: SOME_SHA } };

function run(port: Partial<UpdatePort>) {
	const calls: string[] = [];
	const states: DesktopUpdateState[] = [];
	const updates = new Updates({
		current: "0.3.0",
		way: "restart",
		check: async () => (calls.push("check"), OFFER),
		download: async () => void calls.push("download"),
		install: async () => void calls.push("install"),
		changed: (state) => states.push(state),
		...port,
	});
	return { updates, calls, states, phases: () => states.map((state) => state.phase) };
}

test("a check only looks; download and install wait to be asked", async () => {
	const { updates, calls } = run({});
	await updates.download();
	await updates.install();
	assert.deepEqual(calls, [], "nothing before a check");
	await updates.check(true);
	assert.deepEqual(calls, ["check"], "found at start, nothing downloaded");
	assert.deepEqual(updates.state, { phase: "available", way: "restart", current: "0.3.0", version: "0.4.0", releaseDate: OFFER.releaseDate, notes: "• New" });
	await updates.install();
	assert.deepEqual(calls, ["check"], "not without a download");
	await updates.download();
	assert.equal(updates.state.phase, "ready");
	assert.deepEqual(calls, ["check", "download"], "downloaded, not installed");
	await updates.check();
	assert.equal(updates.state.phase, "ready", "looking again does not throw the download away");
	await updates.install();
	assert.deepEqual(calls, ["check", "download", "install"]);
});

test("offline: silent at start, said when asked; the next try works", async () => {
	let online = false;
	const { updates } = run({
		check: async () => {
			if (!online) throw Object.assign(new Error("net::ERR_INTERNET_DISCONNECTED"));
			return null;
		},
	});
	await updates.check(true);
	assert.equal(updates.state.phase, "idle");
	await updates.check();
	assert.equal(updates.state.problem, "offline");
	online = true;
	await updates.check();
	assert.equal(updates.state.phase, "current");
	assert.equal(updates.state.problem, undefined);
});

test("asked while the quiet look at start still runs: the answer is said", async () => {
	let fail = (_error: Error) => {};
	const { updates } = run({ check: () => new Promise((_resolve, reject) => { fail = reject; }) });
	const atStart = updates.check(true);
	await updates.check();
	fail(new Error("net::ERR_INTERNET_DISCONNECTED"));
	await atStart;
	assert.equal(updates.state.problem, "offline", "not a window that keeps saying 'checking'");
});

test("cancel goes back to the offer; a failed download can be tried again", async () => {
	let mode = "hang";
	const { updates, phases } = run({
		download: (_offer, onPercent, signal) => new Promise((resolve, reject) => {
			onPercent(41.7);
			if (mode === "hang") signal.addEventListener("abort", () => reject(new Error("cancelled")));
			else if (mode === "bad") reject(Object.assign(new Error("sha512 checksum mismatch"), { code: "ERR_CHECKSUM_MISMATCH" }));
			else resolve();
		}),
	});
	await updates.check();
	const loading = updates.download();
	assert.equal(updates.state.percent, 41);
	updates.cancel();
	await loading;
	assert.equal(updates.state.phase, "available");
	mode = "bad";
	await updates.download();
	assert.equal(updates.state.problem, "integrity");
	assert.equal(updates.state.version, "0.4.0");
	mode = "good";
	await updates.download();
	assert.equal(updates.state.phase, "ready");
	assert.ok(!phases().includes("idle"));
});

test("the portable version downloads nothing itself; a stuck installer is said", async () => {
	const portable = run({ way: "page" });
	await portable.updates.check();
	await portable.updates.download();
	assert.deepEqual(portable.calls, ["check"]);

	const stuck = run({ install: async () => { throw new Error("nope"); } });
	await stuck.updates.check();
	await stuck.updates.download();
	await stuck.updates.install();
	assert.equal(stuck.updates.state.problem, "install");
	stuck.updates.installFailed(new Error("late"));
	assert.equal(stuck.states.filter((state) => state.phase === "problem").length, 1);
});
