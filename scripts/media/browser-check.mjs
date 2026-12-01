/**
 * Two real browser beltpacks talk over WebRTC through a running core.
 *
 * Starts headless Chrome with its fake microphone (a beep), opens two
 * beltpacks, and reads the browsers' own WebRTC statistics:
 *   - the listener receives audio with energy while the other one talks,
 *   - nothing leaves the talker's browser when it is not talking,
 *   - a listener that leaves the channel stops receiving.
 *
 * Usage (core running with the built web UI, as for the smoke test):
 *   npm run test:browser            (BASE=http://host:port, CHROME=/path/to/chrome)
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";

const BASE = process.env.BASE || "http://localhost:4001";
const CHROME =
	process.env.CHROME ||
	[
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		"/usr/bin/google-chrome",
		"/usr/bin/chromium-browser",
		"/usr/bin/chromium",
		"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
	].find((candidate) => existsSync(candidate));

let pass = 0;
let fail = 0;
function check(name, cond, detail = "") {
	if (cond) pass += 1;
	else fail += 1;
	console.log(`  ${cond ? "✓" : "✗"}  ${name}${!cond && detail ? ` — ${detail}` : ""}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, fn, timeoutMs = 15000) {
	const end = Date.now() + timeoutMs;
	let last;
	while (Date.now() < end) {
		last = await fn();
		if (last) return last;
		await sleep(250);
	}
	throw new Error(`timed out waiting for ${what}`);
}
async function api(method, url, body) {
	const res = await fetch(BASE + url, {
		method,
		headers: { "Content-Type": "application/json" },
		body: body ? JSON.stringify(body) : undefined,
	});
	return res.json().catch(() => null);
}

if (!CHROME) {
	console.error("No Chrome found. Set CHROME=/path/to/chrome.");
	process.exit(2);
}

const profile = mkdtempSync(path.join(tmpdir(), "intercom-chrome-"));
const chrome = spawn(
	CHROME,
	[
		"--headless=new",
		"--remote-debugging-port=0",
		`--user-data-dir=${profile}`,
		"--use-fake-device-for-media-stream",
		"--use-fake-ui-for-media-stream",
		"--autoplay-policy=no-user-gesture-required",
		"--no-first-run",
		"--no-sandbox",
		"about:blank",
	],
	{ stdio: ["ignore", "ignore", "pipe"] },
);
function cleanup() {
	chrome.kill();
	try {
		rmSync(profile, { recursive: true, force: true });
	} catch {}
}

const endpoint = await new Promise((resolve, reject) => {
	let text = "";
	const timer = setTimeout(() => reject(new Error("Chrome did not start")), 20000);
	chrome.stderr.on("data", (chunk) => {
		text += chunk;
		const match = text.match(/DevTools listening on (ws:\/\/\S+)/);
		if (match) {
			clearTimeout(timer);
			resolve(match[1]);
		}
	});
});

const cdp = new WebSocket(endpoint);
await new Promise((resolve) => cdp.on("open", resolve));
let nextId = 0;
const waiting = new Map();
cdp.on("message", (raw) => {
	const message = JSON.parse(raw.toString());
	const waiter = waiting.get(message.id);
	if (!waiter) return;
	waiting.delete(message.id);
	if (message.error) waiter.reject(new Error(message.error.message));
	else waiter.resolve(message.result);
});
function send(method, params = {}, sessionId) {
	return new Promise((resolve, reject) => {
		const id = (nextId += 1);
		waiting.set(id, { resolve, reject });
		cdp.send(JSON.stringify({ id, method, params, sessionId }));
	});
}

async function openBeltpack(deviceId) {
	const url = `${BASE}/?client=phone&deviceId=${deviceId}&label=${deviceId}`;
	const { targetId } = await send("Target.createTarget", { url });
	const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
	const evaluate = async (expression) => {
		const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
		if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || "page error");
		return result.result.value;
	};
	/** Audio statistics of every RTCPeerConnection in the page, summed. */
	const audioStats = async () => {
		const proto = await send("Runtime.evaluate", { expression: "RTCPeerConnection.prototype" }, sessionId);
		const all = await send("Runtime.queryObjects", { prototypeObjectId: proto.result.objectId }, sessionId);
		const result = await send(
			"Runtime.callFunctionOn",
			{
				objectId: all.objects.objectId,
				awaitPromise: true,
				returnByValue: true,
				functionDeclaration: `async function () {
					const sum = { connections: this.length, sent: 0, received: 0, energy: 0 };
					for (const pc of this) {
						for (const report of (await pc.getStats()).values()) {
							if (report.type === "outbound-rtp" && report.kind === "audio") sum.sent += report.bytesSent || 0;
							if (report.type === "inbound-rtp" && report.kind === "audio") {
								sum.received += report.bytesReceived || 0;
								sum.energy += report.totalAudioEnergy || 0;
							}
						}
					}
					return sum;
				}`,
			},
			sessionId,
		);
		return result.result.value;
	};
	return { deviceId, evaluate, audioStats };
}

async function station(deviceId) {
	return ((await api("GET", "/api/media/status"))?.stations ?? []).find((item) => item.deviceId === deviceId);
}

try {
	const media = await api("GET", "/api/media/status");
	check("core runs the media engine", media?.engine === "mediasoup", JSON.stringify(media));
	if (media?.engine !== "mediasoup") throw new Error("nothing to test without the media engine");

	const a = await openBeltpack("web-rtccheck-a");
	const b = await openBeltpack("web-rtccheck-b");
	await until("both beltpacks to receive over WebRTC", async () => (await station(a.deviceId))?.receiving && (await station(b.deviceId))?.receiving);
	check("both beltpacks have a receive transport", true);
	check("the page says which audio path it is on", /WebRTC/.test(await a.evaluate(`document.querySelector(".phoneConn")?.title || ""`)));

	// Microphone on at A (Chrome's fake device beeps).
	await until("the microphone button", () => a.evaluate(`Boolean(document.querySelector(".phoneMicEnableBtn"))`));
	await a.evaluate(`document.querySelector(".phoneMicEnableBtn").click()`);
	await until("A's producer", async () => (await station(a.deviceId))?.producing);
	check("A produces, paused while silent", (await station(a.deviceId)).paused === true);
	await sleep(1500);
	const silent = await a.audioStats();
	await sleep(1000);
	const stillSilent = await a.audioStats();
	check("nothing leaves A's browser while it is not talking", stillSilent.sent === silent.sent, `${silent.sent} -> ${stillSilent.sent} bytes`);

	// Talk, opened the way a Companion key does it.
	await api("POST", "/api/control/action", { action: "ptt_start", deviceId: a.deviceId, slotIndex: 0 });
	const channelId = (await api("GET", "/api/state")).devices[a.deviceId].talkChannelId;
	const ws = new WebSocket(BASE.replace(/^http/, "ws") + "/ws");
	await new Promise((resolve) => ws.on("open", resolve));
	ws.send(JSON.stringify({ type: "set_listen", payload: { id: b.deviceId, channelIds: [channelId] } }));

	// A third station without WebRTC: the core decodes A's Opus for it.
	const pcmChunk = new Promise((resolve) => {
		ws.on("message", (raw) => {
			const message = JSON.parse(raw.toString());
			if (message.type === "audio_chunk" && message.payload.fromDeviceId === a.deviceId) resolve(message.payload);
		});
	});
	ws.send(JSON.stringify({ type: "register_device", payload: { id: "web-rtccheck-c", label: "PCM only", transport: "wifi", channelIds: [channelId] } }));
	ws.send(JSON.stringify({ type: "set_listen", payload: { id: "web-rtccheck-c", channelIds: [channelId] } }));
	const chunk = await Promise.race([pcmChunk, sleep(8000).then(() => null)]);
	const pcm = chunk ? Buffer.from(chunk.audio, "base64") : Buffer.alloc(0);
	check("a station without WebRTC gets the talk as 16 kHz PCM", chunk?.sampleRate === 16000 && pcm.length === 640, JSON.stringify({ rate: chunk?.sampleRate, bytes: pcm.length }));
	check("A is listened in on only as long as needed", (await station(a.deviceId)).tapped === true);

	await until("B to consume A", async () => (await station(b.deviceId))?.consuming.length === 1);
	const heard = await until("audio at B", async () => {
		const stats = await b.audioStats();
		return stats.received > 2000 && stats.energy > 0 ? stats : null;
	});
	check("B receives A's audio with energy", true, JSON.stringify(heard));
	const talking = await a.audioStats();
	check("A sends while talking", talking.sent > stillSilent.sent, `${stillSilent.sent} -> ${talking.sent} bytes`);

	// B leaves the channel: the core cuts it, whatever B's browser wants.
	ws.send(JSON.stringify({ type: "set_listen", payload: { id: b.deviceId, channelIds: [] } }));
	await until("B's consumer to close", async () => (await station(b.deviceId))?.consuming.length === 0);
	await sleep(500);
	const cut = await b.audioStats();
	await sleep(1000);
	const stillCut = await b.audioStats();
	check(`B hears nothing after leaving ${channelId}`, stillCut.received === cut.received, `${cut.received} -> ${stillCut.received} bytes`);

	// And back.
	ws.send(JSON.stringify({ type: "set_listen", payload: { id: b.deviceId, channelIds: [channelId] } }));
	await until("audio at B again", async () => (await b.audioStats()).received > stillCut.received + 2000);
	check("B hears A again after rejoining", true);
	ws.close();

	await api("POST", "/api/control/action", { action: "ptt_stop", deviceId: a.deviceId, slotIndex: 0 });
	await until("A's producer to pause", async () => (await station(a.deviceId))?.paused === true);
	await sleep(500);
	const after = await a.audioStats();
	await sleep(1000);
	check("A stops sending when the talk ends", (await a.audioStats()).sent === after.sent);

	check("no listening in after the talk", (await station(a.deviceId)).tapped === false);

	await api("DELETE", "/api/devices/web-rtccheck-c");
	await api("DELETE", `/api/devices/${a.deviceId}`);
	await api("DELETE", `/api/devices/${b.deviceId}`);
} catch (error) {
	check(`browser check ran through`, false, error instanceof Error ? error.message : String(error));
} finally {
	cdp.close();
	cleanup();
}

console.log(`\n──────────────────\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
