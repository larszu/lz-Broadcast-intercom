/**
 * Two real browser beltpacks talk over WebRTC through a running core.
 *
 * Starts headless Chrome with its fake microphone (a beep), opens two
 * beltpacks, and reads the browsers' own WebRTC statistics:
 *   - the listener receives audio with energy while the other one talks,
 *   - nothing leaves the talker's browser when it is not talking,
 *   - a listener that leaves the channel stops receiving,
 *   - a third browser is the source of a programme feed (camera and
 *     microphone): the beltpack hears it and decodes its picture on demand,
 *   - an announcement of another program is heard, with the time it takes.
 *
 * Usage (core running with the built web UI, as for the smoke test):
 *   npm run test:browser            (BASE=http://host:port, CHROME=/path/to/chrome)
 */
import "../lib/admin-session.mjs";
import { toneWav } from "../lib/tone-wav.mjs";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { description, startSender } from "./aes67-sender.mjs";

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
		// The checks read statistics; nobody has to hear the beeps.
		"--mute-audio",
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

async function openBeltpack(deviceId, url = `${BASE}/?client=phone&deviceId=${deviceId}&label=${deviceId}`) {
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
					const sum = { connections: this.length, sent: 0, received: 0, energy: 0, frames: 0, stereo: {} };
					for (const pc of this) {
						const stats = await pc.getStats();
						for (const report of stats.values()) {
							if (report.type === "outbound-rtp" && report.kind === "audio") sum.sent += report.bytesSent || 0;
							if (report.type === "inbound-rtp" && report.kind === "video") sum.frames += report.framesDecoded || 0;
							if (report.type === "inbound-rtp" && report.kind === "audio") {
								sum.received += report.bytesReceived || 0;
								sum.energy += report.totalAudioEnergy || 0;
								sum.stereo[report.id] = /(^|;)stereo=1/.test(stats.get(report.codecId)?.sdpFmtpLine || "");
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
	// Nobody is written down without having chosen it and without seeing it.
	const chosen = async () => (await api("GET", "/api/state")).devices[a.deviceId].transcriptionChannelIds;
	const pageText = (page) => page.evaluate("document.body.innerText");
	const offered = (page) => page.evaluate(`document.querySelectorAll(".phoneChannelCard.selected .phoneListenToggle").length`);
	check("a beltpack does not switch transcription on by itself", (await chosen()).length === 0, JSON.stringify(await chosen()));
	check("…and does not offer it before the admin allows it", (await offered(a)) === 1);
	await api("PATCH", "/api/transcription/settings", { enabled: true });
	await until("the choice on the beltpack", async () => (await offered(a)) === 2);
	check("once allowed it is offered, still off", (await chosen()).length === 0);
	await a.evaluate(`document.querySelectorAll(".phoneChannelCard.selected .phoneListenToggle input")[1].click()`);
	await until("the notice on both beltpacks", async () => /written down|mitgeschrieben/.test(await pageText(a)) && (await pageText(b)).includes(`: ${a.deviceId}`));
	check("chosen: the speaker and the others on the channel see it", (await chosen()).length === 1);
	await api("PATCH", "/api/transcription/settings", { enabled: false });
	await until("the notice to go", async () => !/written down|mitgeschrieben/.test(await pageText(a)));
	check("switched off by the admin, the notice goes", true);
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

	check("the core does not listen in on A unless A is transcribed", (await station(a.deviceId)).tapped === false);
	ws.send(JSON.stringify({ type: "set_transcription_channels", payload: { id: a.deviceId, channelIds: [channelId] } }));
	await api("PATCH", "/api/transcription/settings", { enabled: true });
	await until("the core to listen in", async () => (await station(a.deviceId))?.tapped === true);
	await api("PATCH", "/api/transcription/settings", { enabled: false });
	await until("the core to stop listening in", async () => (await station(a.deviceId))?.tapped === false);
	check("…only while transcription is on, also in the middle of a talk", true);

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

	await api("POST", "/api/control/action", { action: "ptt_stop", deviceId: a.deviceId, slotIndex: 0 });
	await until("A's producer to pause", async () => (await station(a.deviceId))?.paused === true);
	await sleep(500);
	const after = await a.audioStats();
	await sleep(1000);
	check("A stops sending when the talk ends", (await a.audioStats()).sent === after.sent);

	check("no listening in after the talk", (await station(a.deviceId)).tapped === false);

	// ── Announcement of another program: a tone, spoken by the core ──
	// Every stream the beltpack plays is watched for its first sound.
	await b.evaluate(`(() => {
		window.firstSound = 0;
		const context = new AudioContext();
		const property = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "srcObject");
		Object.defineProperty(HTMLMediaElement.prototype, "srcObject", { ...property, set(stream) {
			property.set.call(this, stream);
			if (!stream || !stream.getAudioTracks().length) return;
			const processor = context.createScriptProcessor(256, 1, 1);
			processor.onaudioprocess = (event) => {
				if (!window.firstSound && event.inputBuffer.getChannelData(0).some((value) => Math.abs(value) > 0.02)) window.firstSound = Date.now();
			};
			context.createMediaStreamSource(stream).connect(processor).connect(context.destination);
			(window.watched ??= []).push(processor);
		} });
	})()`);
	await api("PATCH", "/api/automation/announcer", { channelIds: ["ch3"], allowPeople: true });
	// A person of its own: what the show's users may hear is not known here.
	await api("POST", "/api/users", { id: "user-rtccheck", name: "RTC check", role: "admin" });
	await api("PATCH", `/api/devices/${b.deviceId}/user`, { userId: "user-rtccheck" });
	ws.send(JSON.stringify({ type: "set_listen", payload: { id: b.deviceId, channelIds: ["ch3"] } }));
	await sleep(300);
	const announce = async (target, body) => {
		await b.evaluate("window.firstSound = 0");
		const asked = Date.now();
		const res = await fetch(`${BASE}/api/announce?${target}`, { method: "POST", headers: { "Content-Type": "audio/wav" }, body });
		if (res.status !== 202) throw new Error(`announcement refused: ${res.status} ${await res.text()}`);
		return (await until("the announcement at B", () => b.evaluate("window.firstSound"))) - asked;
	};
	const cold = await announce("channel=ch3", toneWav(800, 24000));
	check(`B hears an announcement, the first time after ${cold} ms`, cold < 1000);
	await sleep(1200);
	const warm = [];
	for (let i = 0; i < 5; i += 1) {
		warm.push(await announce("channel=ch3", toneWav(300, 24000)));
		await sleep(700);
	}
	check(`…and from then on after ${warm.join(", ")} ms`, warm.every((ms) => ms < 500));
	const toPerson = announce("user=user-rtccheck", toneWav(1500, 48000));
	const banner = await until("the name on the beltpack", () => b.evaluate(`document.querySelector(".phoneDirectTalk")?.textContent || ""`));
	check("a word to one person names the speaker on the beltpack", banner === "Auto director talks to you" || banner === "Auto director spricht mit dir", banner);
	check(`…and is heard, on a new target after ${await toPerson} ms`, true);
	await until("the banner to go", () => b.evaluate(`!document.querySelector(".phoneDirectTalk")`));
	await api("PATCH", "/api/automation/announcer", { channelIds: [], allowPeople: false });
	await api("DELETE", "/api/users/user-rtccheck");

	// ── Programme feed from a browser: camera and microphone ──
	const created = await api("POST", "/api/feeds", { name: "Check PGM" });
	const feed = created?.feed;
	check("feed created on the Program channel", feed?.channelId === "__sys_program__", JSON.stringify(created));
	const source = await openBeltpack(`feed:${feed.id}`, `${BASE}/?client=feed&feed=${feed.id}`);
	await until("the feed start button", () => source.evaluate(`Boolean(document.querySelector(".feedSourceStartBtn"))`));
	await source.evaluate(`document.querySelector(".feedSourceStartBtn").click()`);
	await until("the feed to be live with picture", async () => {
		const item = ((await api("GET", "/api/feeds"))?.feeds ?? []).find((entry) => entry.id === feed.id);
		return item?.live && item?.video;
	});
	check("feed is live with sound and picture", true);

	ws.send(JSON.stringify({ type: "set_listen", payload: { id: b.deviceId, channelIds: ["__sys_program__"] } }));
	const beforeFeed = await b.audioStats();
	await until("feed sound at B", async () => (await b.audioStats()).received > beforeFeed.received + 2000);
	check("B hears the feed on the Program channel", true);
	check("no picture is fetched before B asks for it", (await b.audioStats()).frames === 0);
	await until("the picture button at B", () => b.evaluate(`Boolean(document.querySelector(".phoneVideoBtn"))`));
	await b.evaluate(`document.querySelector(".phoneVideoBtn").click()`);
	const seen = await until("decoded picture at B", async () => {
		const stats = await b.audioStats();
		return stats.frames > 5 ? stats : null;
	}, 20000);
	check("B decodes the feed's picture", true, JSON.stringify(seen));
	check("the picture is on the page", await b.evaluate(`(() => { const v = document.querySelector(".phoneFeedVideo"); return Boolean(v && v.videoWidth > 0); })()`));
	const withPicture = (await station(b.deviceId)).consuming.length;
	await b.evaluate(`document.querySelector(".phoneVideoBtn").click()`);
	await until("B to stop fetching the picture", async () => (await station(b.deviceId))?.consuming.length === withPicture - 1);
	await sleep(500);
	const off = await b.audioStats();
	await sleep(1000);
	const stillOff = await b.audioStats();
	check("picture off: no more frames, the sound goes on", stillOff.frames === off.frames && stillOff.received > off.received, JSON.stringify({ off, stillOff }));

	ws.send(JSON.stringify({ type: "set_listen", payload: { id: a.deviceId, channelIds: ["ch1"] } }));
	check("a station not on the channel gets nothing from the feed", (await station(a.deviceId)).consuming.length === 0);
	check("DELETE feed → ok", (await api("DELETE", `/api/feeds/${feed.id}`))?.ok === true);
	await until("the feed's media to end", async () => !(await station(`feed:${feed.id}`)));
	check("deleting the feed ends its media", true);

	// ── The same feed as plain RTP from ffmpeg (H.264 and Opus) ──
	// Needs ffmpeg; the runner image may not have it, a developer machine does.
	if (spawnSync("ffmpeg", ["-version"]).status === 0) {
		const rtpFeed = (await api("POST", "/api/feeds", { name: "Check RTP" })).feed;
		const ingest = await api("POST", `/api/feeds/${rtpFeed.id}/ingest`, { video: "h264" });
		check("ingest opens two UDP ports", ingest?.ok && ingest.audio.port !== ingest.video.port, JSON.stringify(ingest));
		const ffmpeg = spawn(
			"ffmpeg",
			[
				"-loglevel", "error", "-re",
				"-f", "lavfi", "-i", "sine=frequency=440",
				"-f", "lavfi", "-i", "testsrc=size=640x360:rate=25",
				"-map", "0:a", "-c:a", "libopus", "-ac", "2", "-ar", "48000",
				"-payload_type", String(ingest.audio.payloadType), "-ssrc", String(ingest.audio.ssrc),
				"-f", "rtp", `rtp://127.0.0.1:${ingest.audio.port}`,
				"-map", "1:v", "-c:v", "libx264", "-profile:v", "baseline", "-level", "3.1", "-pix_fmt", "yuv420p",
				"-tune", "zerolatency", "-g", "25", "-b:v", "600k",
				"-payload_type", String(ingest.video.payloadType), "-ssrc", String(ingest.video.ssrc),
				"-f", "rtp", `rtp://127.0.0.1:${ingest.video.port}`,
			],
			{ stdio: "ignore" },
		);
		try {
			ws.send(JSON.stringify({ type: "set_listen", payload: { id: b.deviceId, channelIds: ["__sys_program__"] } }));
			const before = await b.audioStats();
			await until("ffmpeg's sound at B", async () => (await b.audioStats()).received > before.received + 4000);
			check("B hears the RTP feed", true);
			const now = (await b.audioStats()).stereo;
			check("…in stereo", Object.keys(now).some((id) => !(id in before.stereo) && now[id]), JSON.stringify({ before: before.stereo, now }));
			await until("the picture button at B", () => b.evaluate(`Boolean(document.querySelector(".phoneVideoBtn"))`));
			await b.evaluate(`document.querySelector(".phoneVideoBtn").click()`);
			await until("decoded H.264 at B", async () => (await b.audioStats()).frames > before.frames + 10, 20000);
			check("B decodes the H.264 picture of the RTP feed", true);
		} finally {
			ffmpeg.kill();
			await api("DELETE", `/api/feeds/${rtpFeed.id}`);
		}
	} else {
		console.log("  –  RTP feed from ffmpeg: not run (no ffmpeg on this machine)");
	}

	// ── An AES67 stream, from a simulated sender to this machine ──
	const before = await b.audioStats();
	const aesFeed = (await api("POST", "/api/feeds", { name: "Check AES67" })).feed;
	const aesStream = { from: "127.0.0.1", to: "127.0.0.1", port: 15004, channels: 2, name: "Check tone" };
	const aesSet = await api("POST", `/api/feeds/${aesFeed.id}/aes67`, { sdp: description(aesStream) });
	check("a pasted SDP is taken", aesSet?.feed?.aes67?.name === "Check tone", JSON.stringify(aesSet));
	const stopSender = await startSender({ ...aesStream, announce: false });
	try {
		ws.send(JSON.stringify({ type: "set_listen", payload: { id: b.deviceId, channelIds: ["__sys_program__"] } }));
		await until("the AES67 stream at B", async () => {
			const heard = await b.audioStats();
			return heard.received > before.received + 4000 && heard.energy > before.energy + 0.01;
		});
		check("B hears the AES67 stream", true);
		const now = (await b.audioStats()).stereo;
		check("…in stereo", Object.keys(now).some((id) => !(id in before.stereo) && now[id]), JSON.stringify({ before: before.stereo, now }));
		const row = (await api("GET", "/api/feeds")).feeds.find((item) => item.id === aesFeed.id);
		check("the feed is live", row?.live === true, JSON.stringify(row));
	} finally {
		stopSender();
		await api("DELETE", `/api/feeds/${aesFeed.id}`);
	}
	ws.close();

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
