// Announcements: the WAV gate, the rights, who comes first, and both audio paths.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import express from "express";
import { ANNOUNCER_DEVICE_ID as VOICE, defaultAnnouncer, type BeltpackDevice, type CoreState } from "@broadcast/shared";
import {
	ANNOUNCE_HOLD_MS,
	ANNOUNCE_MAX_BYTES,
	ANNOUNCE_MAX_WAITING,
	LISTENERS_WAIT_MS,
	Announcer,
	AnnounceError,
	announceTargets,
	announcerFromBody,
	attachAnnounce,
	parseWav,
	resolveTarget,
	syncAnnouncerDevice,
} from "../src/announce.ts";
import { AdminStore, attachAdmin } from "../src/auth.ts";
import { startMediaEngine, type MediaEngine } from "../src/media/engine.ts";
import { OpusDecoders, TAP_SAMPLE_RATE } from "../src/media/opusTap.ts";
import { activeTalk, talkRecipients } from "../src/media/routing.ts";

const EMERGENCY = "__sys_emergency__";
const PROGRAM = "__sys_program__";

/** A 440 Hz tone. */
function tone(ms: number, rate = 16000): Buffer {
	const pcm = Buffer.alloc(Math.round((ms / 1000) * rate) * 2);
	for (let i = 0; i < pcm.length / 2; i += 1) pcm.writeInt16LE(Math.round(12000 * Math.sin((2 * Math.PI * 440 * i) / rate)), i * 2);
	return pcm;
}

const chunk = (id: string, body: Buffer, size = body.length) => {
	const head = Buffer.alloc(8);
	head.write(id, 0, "latin1");
	head.writeUInt32LE(size, 4);
	return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]);
};
function format({ tag = 1, channels = 1, rate = 16000, bits = 16, align = 2, byteRate = rate * 2 } = {}): Buffer {
	const body = Buffer.alloc(16);
	body.writeUInt16LE(tag, 0);
	body.writeUInt16LE(channels, 2);
	body.writeUInt32LE(rate, 4);
	body.writeUInt32LE(byteRate, 8);
	body.writeUInt16LE(align, 12);
	body.writeUInt16LE(bits, 14);
	return chunk("fmt ", body);
}
function riff(...chunks: Buffer[]): Buffer {
	const body = Buffer.concat([Buffer.from("WAVE"), ...chunks]);
	return chunk("RIFF", body);
}
const wav = (ms: number, rate = 16000) => riff(format({ rate }), chunk("data", tone(ms, rate)));

test("WAV: 16, 24 and 48 kHz pass, extra chunks are skipped", () => {
	for (const rate of [16000, 24000, 48000]) {
		const speech = parseWav(wav(500, rate));
		assert.equal(speech.sampleRate, rate);
		assert.equal(speech.durationMs, 500);
		assert.equal(speech.pcm.length, rate);
	}
	const withExtras = riff(chunk("JUNK", Buffer.alloc(7)), format(), chunk("LIST", Buffer.alloc(26)), chunk("data", tone(100)), chunk("id3 ", Buffer.alloc(3)));
	assert.equal(parseWav(withExtras).durationMs, 100);
});

test("WAV: everything else is refused with a reason", () => {
	const data = chunk("data", tone(100));
	const good = wav(100);
	const riffSize = (size: number) => {
		const file = Buffer.from(good);
		file.writeUInt32LE(size, 4);
		return file;
	};
	const cases: Array<[Buffer, RegExp]> = [
		[Buffer.alloc(0), /too short/],
		[Buffer.alloc(200), /RIFF/],
		[Buffer.concat([Buffer.from("OggS"), good.subarray(4)]), /RIFF/],
		[good.subarray(0, good.length - 10), /RIFF size/],
		[Buffer.concat([good, Buffer.alloc(4)]), /RIFF size/],
		[riffSize(0xffffffff), /RIFF size/],
		[riff(format(), chunk("data", tone(100), 0xffffffff)), /longer than the file/],
		[riff(format(), chunk("data", tone(100), 999_999)), /longer than the file/],
		[riff(format(), data, Buffer.from("LI")), /cut off/],
		[riff(format({ tag: 3 }), data), /16-bit PCM/],
		[riff(format({ tag: 0xfffe }), data), /16-bit PCM/],
		[riff(format({ bits: 8 }), data), /16-bit PCM/],
		[riff(format({ channels: 2 }), data), /mono/],
		[riff(format({ rate: 44100 }), data), /sample rate/],
		[riff(format({ rate: 0 }), data), /sample rate/],
		[riff(format({ align: 4 }), data), /contradicts/],
		[riff(format({ byteRate: 1 }), data), /contradicts/],
		[riff(format(), format(), data), /two format/],
		[riff(chunk("fmt ", Buffer.alloc(4)), data), /too short/],
		[riff(data, format()), /before its format/],
		[riff(format(), data, data), /two data/],
		[riff(format(), chunk("data", Buffer.alloc(0)), chunk("LIST", Buffer.alloc(8))), /no sound/],
		[riff(format(), chunk("data", Buffer.alloc(3))), /half a sample/],
		[riff(format(), chunk("LIST", Buffer.alloc(8))), /no data/],
		[riff(...Array.from({ length: 70 }, () => chunk("JUNK", Buffer.alloc(0))), format(), data), /too many/],
	];
	for (const [file, reason] of cases) {
		assert.throws(() => parseWav(file), (error) => error instanceof AnnounceError && error.status === 400 && reason.test(error.message), String(reason));
	}
	assert.equal(parseWav(wav(15_000)).durationMs, 15_000);
	assert.throws(() => parseWav(wav(15_100)), (error) => error instanceof AnnounceError && error.status === 413);
});

test("WAV: random damage never throws anything but AnnounceError", () => {
	const good = wav(50);
	for (let round = 0; round < 3000; round += 1) {
		const file = Buffer.from(good.subarray(0, 20 + ((round * 37) % (good.length - 20))));
		for (let hit = 0; hit < 4; hit += 1) file[(round * 7919 + hit * 104729) % Math.min(60, file.length)] = (round * 31 + hit * 17) & 0xff;
		try {
			parseWav(file);
		} catch (error) {
			assert.ok(error instanceof AnnounceError, String(error));
		}
	}
});

// ── A small system ──────────────────────────────────────────────────────────

const device = (id: string, listen: string[], extra: Partial<BeltpackDevice> = {}) => ({ id, label: id, listenChannelIds: listen, ...extra }) as BeltpackDevice;

function system(settings = {}): CoreState {
	const state = {
		channels: {
			ch1: { id: "ch1", name: "DIR", color: "", type: "group" },
			ch2: { id: "ch2", name: "CAM", color: "", type: "group" },
			[EMERGENCY]: { id: EMERGENCY, name: "Emergency", color: "", type: "emergency" },
			[PROGRAM]: { id: PROGRAM, name: "Program", color: "", type: "program" },
		},
		users: { u1: { id: "u1", name: "Käthe" }, u2: { id: "u2", name: "Ben" }, u3: { id: "u3", name: "ben" } },
		devices: {
			a: device("a", ["ch2"], { userId: "u1" }),
			b: device("b", ["ch2"]),
			c: device("c", ["ch1"]),
		},
		matrixRoutes: [],
		announcer: { ...defaultAnnouncer(), ...settings },
	} as unknown as CoreState;
	syncAnnouncerDevice(state);
	return state;
}

/** Stands in for the media engine: it takes the packets and has no listeners to wait for. */
function deaf() {
	const packets: Array<{ data: Buffer; at: number }> = [];
	const engine = {
		openVoice: async () => ({ payloadType: 100, ssrc: 1, closed: false, send: (data: Buffer) => packets.push({ data, at: performance.now() }) }),
		sync: async () => {},
		allListening: () => true,
	} as unknown as MediaEngine;
	return { engine, packets };
}

function voice(state: CoreState, engine: MediaEngine | null = deaf().engine) {
	const log: string[] = [];
	const announcer: Announcer = new Announcer({
		state: () => state,
		engine: () => engine,
		present: (id) => !id.startsWith("lost"),
		talk: (target) => {
			if (state.devices[VOICE]) state.devices[VOICE].talkChannelId = target;
			log.push(target ? `on ${target}` : "off");
			void engine?.sync();
			announcer.stateChanged();
		},
		line: (target, text) => log.push(`line ${target} ${text}`),
		event: (text) => {
			log.push(text);
			announcer.stateChanged();
		},
	});
	const press = (id: string, target: string | undefined) => {
		state.devices[id].talkChannelId = target;
		announcer.stateChanged();
	};
	return { announcer, log, press };
}

const speech = (ms: number, rate = 16000) => parseWav(wav(ms, rate));

async function until(what: string, fn: () => boolean, ms = 4000): Promise<void> {
	const end = Date.now() + ms;
	while (!fn()) {
		if (Date.now() > end) throw new Error(`timed out: ${what}`);
		await sleep(5);
	}
}

test("rights: nothing is allowed until the admin says so", () => {
	const closed = system();
	assert.equal(closed.devices[VOICE], undefined, "no station without a permission");
	assert.deepEqual(announceTargets(closed), []);
	const { announcer } = voice(closed);
	const refused = (state: CoreState, target: string, status: number) =>
		assert.throws(() => voice(state).announcer.add(target, "high", speech(20)), (error) => error instanceof AnnounceError && error.status === status, target);
	assert.throws(() => announcer.add("ch2", "normal", speech(20)), /not allowed/);
	refused(closed, "user:u1", 403);
	refused(closed, EMERGENCY, 409);

	const cam = system({ channelIds: ["ch2"] });
	assert.deepEqual(cam.devices[VOICE].channelIds, ["ch2"]);
	assert.equal(cam.devices[VOICE].label, "Auto director");
	assert.deepEqual(announceTargets(cam), [{ id: "ch2", name: "CAM", kind: "channel" }]);
	refused(cam, "ch1", 403);
	refused(cam, "user:u1", 403);
	refused(cam, EMERGENCY, 409);
	refused(cam, "nope", 404);
	refused(system({ allowPeople: true }), "user:nobody", 404);

	const all = system({ channelIds: ["ch2"], allowPeople: true, allowEmergency: true });
	assert.deepEqual(announceTargets(all).map((item) => `${item.kind}:${item.name}`), ["channel:CAM", "channel:Emergency", "user:Käthe", "user:Ben", "user:ben"]);
});

test("settings: checked field by field, Program and Emergency cannot be ticked as channels", () => {
	const state = system();
	assert.deepEqual(announcerFromBody({ channelIds: ["ch2", "ch2"], name: "  Auto\n regie " }, state), {
		name: "Auto regie",
		channelIds: ["ch2"],
		allowPeople: false,
		allowEmergency: false,
	});
	delete (state.channels.ch1 as Partial<typeof state.channels.ch1>).type;
	assert.deepEqual(announcerFromBody({ channelIds: ["ch1"] }, state).channelIds, ["ch1"], "a channel from an older config has no type");
	for (const body of [{ channelIds: ["constructor"] }, { name: "" }, { name: 7 }, { name: "x".repeat(41) }, { channelIds: "ch2" }, { channelIds: ["nope"] }, { channelIds: [PROGRAM] }, { channelIds: [EMERGENCY] }, { allowPeople: "yes" }]) {
		assert.throws(() => announcerFromBody(body, state), AnnounceError, JSON.stringify(body));
	}
});

test("targets by id or name, exactly one", () => {
	const state = system();
	assert.equal(resolveTarget(state, { channel: "ch2" }), "ch2");
	assert.equal(resolveTarget(state, { channel: " cam " }), "ch2");
	assert.equal(resolveTarget(state, { user: "KÄTHE" }), "user:u1");
	const status = (query: Record<string, unknown>) => {
		try {
			resolveTarget(state, query);
		} catch (error) {
			return (error as AnnounceError).status;
		}
		return 0;
	};
	assert.equal(status({}), 400);
	assert.equal(status({ channel: "ch1", user: "u1" }), 400);
	assert.equal(status({ channel: ["ch1", "ch2"] }), 400);
	assert.equal(status({ channel: " " }), 400);
	assert.equal(status({ user: "Ben" }), 400, "two people of that name");
	assert.equal(status({ channel: "all" }), 404, "an all-call is not on offer");
	assert.equal(status({ channel: "__proto__" }), 404);
	assert.equal(status({ channel: "constructor" }), 404);
	assert.equal(status({ user: "nobody" }), 404);
});

test("routing: listeners and matrix as for any station; one person gets it on all stations; the voice hears nothing", () => {
	const state = system({ channelIds: ["ch2"], allowPeople: true });
	assert.deepEqual(talkRecipients(state, VOICE, "ch2"), ["a", "b"]);
	state.matrixRoutes = [{ fromDeviceId: VOICE, toDeviceId: "b", channelId: "ch2", enabled: false }];
	assert.deepEqual(talkRecipients(state, VOICE, "ch2"), ["a"]);
	assert.deepEqual(talkRecipients(state, VOICE, "user:u1"), ["a"]);
	assert.deepEqual(talkRecipients(state, VOICE, "user:u2"), []);
	assert.deepEqual(talkRecipients(state, "a", "all"), ["b", "c"]);
});

test("the whole sentence goes out in real time, not in one burst", async () => {
	const state = system({ channelIds: ["ch2"] });
	const { engine, packets } = deaf();
	const { announcer, log } = voice(state, engine);
	announcer.add("ch2", "normal", speech(410, 24000), "Camera 2 stand by");
	assert.equal(state.devices[VOICE].talkChannelId, "ch2", "on air at once");
	await until("the end", () => log.includes("off"));
	assert.deepEqual(log, ["on ch2", "line ch2 Camera 2 stand by", "off"]);
	assert.equal(packets.length, 21, "410 ms are 21 packets of 20 ms, the last one filled up");
	assert.ok(packets.at(-1)!.at - packets[0].at > 200, "in real time, not in one burst");
});

test("without the media engine nobody could hear it: refused, and not in the transcript", () => {
	const state = system({ channelIds: ["ch2"] });
	const { announcer, log } = voice(state, null);
	assert.throws(() => announcer.add("ch2", "high", speech(20), "unheard"), (error) => error instanceof AnnounceError && error.status === 503);
	assert.throws(() => announcer.add("ch1", "high", speech(20)), (error) => error instanceof AnnounceError && error.status === 403, "rights come first");
	assert.deepEqual(log, []);
});

test("people first: normal waits and is dropped, high is heard along", async () => {
	const state = system({ channelIds: ["ch1", "ch2"] });
	const { announcer, log, press } = voice(state);
	press("b", "ch2");
	announcer.add("ch2", "normal", speech(40), "too late");
	assert.deepEqual(log, []);
	announcer.add("ch1", "normal", speech(40));
	assert.deepEqual(log, ["on ch1"], "another channel is not held up");
	await until("off", () => log.includes("off"));
	announcer.add("ch2", "high", speech(40), "urgent");
	assert.ok(log.includes("line ch2 urgent"), "high does not wait");
	await until("the drop", () => log.some((text) => /CAM dropped: someone is talking/.test(text)), ANNOUNCE_HOLD_MS + 1500);
	assert.ok(!log.includes("line ch2 too late"), "what was never said is not in the transcript");
});

test("people first: the wait ends when the channel is free; a running one steps back", async () => {
	const state = system({ channelIds: ["ch2"] });
	const { announcer, log, press } = voice(state);
	press("b", "ch2");
	announcer.add("ch2", "normal", speech(2000));
	await sleep(50);
	assert.deepEqual(log, []);
	press("b", undefined);
	assert.deepEqual(log, ["on ch2"]);
	press("c", "ch1");
	assert.deepEqual(log, ["on ch2"], "talk elsewhere does not matter");
	press("c", "all");
	assert.deepEqual(log, ["on ch2", "off", "Announcement to CAM stopped: someone is talking"]);

	press("c", undefined);
	announcer.add("ch2", "high", speech(100));
	press("b", "ch2");
	assert.equal(state.devices[VOICE].talkChannelId, "ch2", "a running high one goes on");
	await until("its end", () => log.filter((text) => text === "off").length === 2);

	press("b", undefined);
	state.devices.lost1 = device("lost1", [], { talkChannelId: "ch2" });
	announcer.add("ch2", "normal", speech(20));
	assert.equal(state.devices[VOICE].talkChannelId, "ch2", "a station that vanished while talking blocks nothing");
});

test("said in time or not at all, and what became of it can be asked", async () => {
	const state = system({ channelIds: ["ch2"] });
	const { announcer, press } = voice(state);
	press("b", "ch2");
	const late = announcer.add("ch2", "normal", speech(200), "", 100);
	const patient = announcer.add("ch2", "normal", speech(200), "", 1900);
	assert.deepEqual(announcer.status(late), { state: "waiting" });
	await sleep(300);
	assert.deepEqual(announcer.status(late), { state: "dropped", reason: "too late" });
	press("b", undefined);
	assert.deepEqual(announcer.status(patient), { state: "running" });
	// Behind a running one the time runs as well.
	const behind = announcer.add("ch2", "high", speech(200), "", 20);
	await until("the end", () => announcer.status(patient)?.state === "done");
	assert.deepEqual(announcer.status(behind), { state: "dropped", reason: "too late" });
	assert.equal(announcer.status("nobody"), null);
	assert.equal(state.devices[VOICE].talkChannelId, undefined);
});

test("queue: one at a time, high first, bounded, cancellable, and rights are checked again", async () => {
	const state = system({ channelIds: ["ch1", "ch2"], allowPeople: true });
	const { announcer, log } = voice(state);
	const running = announcer.add("ch1", "normal", speech(3000));
	announcer.add("ch2", "normal", speech(20), "second");
	const gone = announcer.add("ch2", "normal", speech(20), "cancelled");
	announcer.add("user:u1", "high", speech(20), "first");
	announcer.add("ch1", "normal", speech(20), "no longer allowed");
	announcer.add("ch2", "normal", speech(20), "third");
	assert.equal(ANNOUNCE_MAX_WAITING, 5);
	assert.throws(() => announcer.add("ch2", "high", speech(20)), (error) => error instanceof AnnounceError && error.status === 429);
	assert.equal(announcer.cancel(gone), true);
	assert.equal(announcer.cancel(gone), false);
	assert.equal(announcer.cancel("nope"), false);
	state.announcer!.channelIds = ["ch2"];
	syncAnnouncerDevice(state);
	announcer.stateChanged();
	assert.equal(announcer.cancel(running), false, "taken away while it was running");
	await until("the third", () => log.includes("line ch2 third") && log.at(-1) === "off");
	assert.deepEqual(log.filter((text) => text.startsWith("line")), ["line user:u1 first", "line ch2 second", "line ch2 third"]);

	const left = [announcer.add("ch2", "normal", speech(14_000)), announcer.add("ch2", "normal", speech(14_000))];
	assert.throws(() => announcer.add("ch2", "normal", speech(14_000)), /Too many/, "seconds count as well");
	for (const id of left.reverse()) announcer.cancel(id);
});

// ── REST ────────────────────────────────────────────────────────────────────

test("REST: key, statuses and answers of the contract", async () => {
	const state = system({ channelIds: ["ch2"], allowPeople: true });
	const { announcer, log } = voice(state);
	const store = new AdminStore(mkdtempSync(path.join(tmpdir(), "intercom-announce-")), "a-long-password");
	const key = await store.issueControlKey();
	const events: string[] = [];
	const app = express();
	attachAdmin(app, store, (text) => events.push(text));
	attachAnnounce(app, announcer, () => state);
	const server = app.listen(0, "127.0.0.1");
	await new Promise((resolve) => server.once("listening", resolve));
	const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	const call = async (method: string, url: string, body?: Buffer, headers: Record<string, string> = {}) => {
		const res = await fetch(base + url, { method, body, headers: { Authorization: `Bearer ${key}`, "Content-Type": "audio/wav", ...headers } });
		return { status: res.status, json: (await res.json()) as any };
	};
	try {
		const short = wav(60);
		assert.equal((await call("POST", "/api/announce?channel=CAM", short, { Authorization: "" })).status, 401);
		assert.equal((await call("POST", "/api/announce?channel=CAM", short, { Authorization: "Bearer wrong" })).status, 401);
		assert.equal((await call("GET", "/api/announce/targets", undefined, { Authorization: "" })).status, 401);
		assert.equal((await call("DELETE", "/api/announce/x", undefined, { Authorization: "" })).status, 401);
		assert.equal((await call("GET", "/api/announce/targets", undefined, { Authorization: "", "x-api-key": key })).status, 200, "the older header works too");
		assert.deepEqual((await call("GET", "/api/announce/targets")).json[0], { id: "ch2", name: "CAM", kind: "channel" });

		const ok = await call("POST", `/api/announce?channel=cam&priority=normal&text=${encodeURIComponent("Kamera 2,\nbitte  Totale")}`, short);
		assert.equal(ok.status, 202);
		assert.deepEqual(Object.keys(ok.json), ["id", "durationMs", "state"]);
		assert.equal(ok.json.durationMs, 60);
		await until("the sentence", () => log.includes("off"));
		assert.ok(log.includes("line ch2 Kamera 2, bitte Totale"), "one line, from the text and not from the sound");
		assert.deepEqual(await call("GET", `/api/announce/${ok.json.id}`), { status: 200, json: { state: "done" } });
		assert.equal((await call("GET", `/api/announce/${ok.json.id}`, undefined, { Authorization: "" })).status, 401);
		assert.equal((await call("GET", "/api/announce/unknown")).status, 404);

		const status = async (query: string, body?: Buffer, headers = {}) => (await call("POST", `/api/announce?${query}`, body, headers)).status;
		assert.equal(await status("", short), 400);
		assert.equal(await status("channel=CAM&user=u1", short), 400);
		assert.equal(await status("channel=CAM&priority=urgent", short), 400);
		for (const ms of ["-1", "1.5", "soon", ""]) assert.equal(await status(`channel=CAM&maxWaitMs=${ms}`, short), 400);
		assert.equal(await status(`channel=CAM&text=${"x".repeat(501)}`, short), 400);
		assert.equal(await status("channel=CAM", Buffer.from("not a wav")), 400);
		assert.equal(await status("channel=CAM"), 400, "no body");
		assert.equal(await status("channel=CAM", short, { "Content-Type": "application/octet-stream" }), 400);
		assert.equal(await status("channel=CAM", short, { "Content-Encoding": "gzip" }), 400);
		assert.equal(await status("channel=DIR", short), 403);
		assert.equal(await status("channel=nope", short), 404);
		assert.equal(await status("channel=Emergency", short), 409);
		assert.equal(await status("channel=CAM", Buffer.alloc(ANNOUNCE_MAX_BYTES + 1)), 413);
		assert.equal(await status("channel=CAM", wav(16_000)), 413);

		const long = await call("POST", "/api/announce?user=u1", wav(5000));
		for (let i = 0; i < ANNOUNCE_MAX_WAITING; i += 1) assert.equal(await status("channel=CAM", short), 202);
		assert.equal(await status("channel=CAM", short), 429);
		assert.equal((await call("DELETE", `/api/announce/${long.json.id}`)).status, 200);
		assert.equal((await call("DELETE", `/api/announce/${long.json.id}`)).status, 404);
		assert.ok(![...events, ...log].join().includes(key), "the key is in no message");

		await store.revokeControlKey();
		assert.equal(await status("channel=CAM", short), 401, "a revoked key is dead at once, remembered or not");
		await until("silence", () => state.devices[VOICE].talkChannelId === undefined);
	} finally {
		server.closeAllConnections();
		server.close();
	}
});

// ── Opus through a real mediasoup worker ────────────────────────────────────

let engine: MediaEngine | null = null;
after(() => engine?.close());

test("Opus: the sentence passes the router, only for its listeners, and waits for them to open", async (t) => {
	const port = await new Promise<number>((resolve) => {
		const probe = createServer().listen(0, "127.0.0.1", () => {
			const found = (probe.address() as AddressInfo).port;
			probe.close(() => resolve(found));
		});
	});
	const state = system({ channelIds: ["ch2"], allowPeople: true });
	const packets: Array<{ data: Buffer; at: number }> = [];
	const told: string[] = [];
	let opened = Infinity;
	const started = await startMediaEngine({
		listenIps: ["127.0.0.1"],
		port,
		talkOf: (id) => activeTalk(state, id),
		notify: (to, message) => {
			told.push(`${to} ${message.type}`);
			if (message.type !== "media_producer") return;
			// A browser on a slow phone: it takes a moment to consume.
			void (async () => {
				await sleep(60);
				const rtpCapabilities = await engine!.request(to, "capabilities", undefined);
				const consumer: any = await engine!.request(to, "consume", { producerId: message.payload.producerId, rtpCapabilities });
				await engine!.request(to, "resume_consumer", { consumerId: consumer.id });
				opened = performance.now();
			})();
		},
		tap: { wanted: () => true, onRtp: (_id, packet) => packets.push({ data: Buffer.from(packet), at: performance.now() }), onEnd: () => {} },
	});
	assert.equal(started.status.engine, "mediasoup", JSON.stringify(started.status));
	engine = started.engine!;
	for (const id of ["a", "c"]) await engine.request(id, "create_transport", { direction: "recv" });
	const { announcer, log } = voice(state, engine);
	announcer.prepare();

	let previous: { asked: number; heard: number; timestamp: number } | undefined;
	for (const rate of [16000, 24000, 48000]) {
		packets.length = 0;
		log.length = 0;
		// Long enough that a clock standing still in the silence shows on a busy machine too.
		if (previous) await sleep(300);
		const asked = performance.now();
		const cold = opened === Infinity;
		announcer.add("ch2", "normal", speech(1000, rate));
		await until("the end", () => log.includes("off"));
		// The last ones may still be on their way back from the worker.
		await until("every packet", () => packets.length >= 50);
		await engine.sync();
		assert.equal(packets.length, 50, `${rate} Hz: every 20 ms packet arrives`);
		if (cold) assert.ok(packets[0].at >= Math.min(opened, asked + LISTENERS_WAIT_MS), "not a word before the listener is there, or the wait for it is over");
		t.diagnostic(`${rate} Hz, ${cold ? "listener opens first (60 ms)" : "listener ready"}: first packet after ${(packets[0].at - asked).toFixed(1)} ms`);

		const decoders = new OpusDecoders();
		let crossings = 0;
		let samples = 0;
		let last = 0;
		packets.forEach(({ data }, index) => {
			const out = decoders.decodeRtp("x", data)!;
			if (index < 10 || index > 45) return;
			for (let i = 0; i < out.length; i += 2) {
				const value = out.readInt16LE(i);
				if (last <= 0 && value > 0) crossings += 1;
				last = value;
				samples += 1;
			}
		});
		decoders.drop("x");
		const hz = crossings / (samples / TAP_SAMPLE_RATE);
		assert.ok(Math.abs(hz - 440) < 10, `${rate} Hz: still 440 Hz (${hz.toFixed(1)})`);
		const sequence = packets.map(({ data }) => data.readUInt16BE(2));
		assert.ok(sequence.every((value, index) => index === 0 || value === ((sequence[index - 1] + 1) & 0xffff)), "no gap");
		const now = { asked, heard: packets[0].at, timestamp: packets[0].data.readUInt32BE(4) };
		if (previous) {
			// A clock that gains on the wall clock adds delay with every sentence.
			// Each sentence began between being asked for and being heard, so the
			// distance between two has bounds that hold at any load.
			const byClock = ((now.timestamp - previous.timestamp) >>> 0) / 48;
			const [least, most] = [now.asked - previous.heard, now.heard - previous.asked];
			assert.ok(
				byClock > least - 1 && byClock < most + 1,
				`the RTP clock follows the silence (${byClock.toFixed(1)} ms, possible are ${least.toFixed(1)} to ${most.toFixed(1)})`,
			);
		}
		previous = now;
	}
	assert.deepEqual(told, ["a media_producer"], "c is not on the channel; a second sentence needs no new round trip");

	// Cancelled: the producer pauses, nothing more goes out.
	const id = announcer.add("user:u1", "high", speech(5000));
	await until("sound", () => packets.length > 55);
	announcer.cancel(id);
	await engine.sync();
	assert.equal(engine.snapshot().find((item) => item.deviceId === VOICE)!.paused, true);
	const sent = packets.length;
	await sleep(100);
	assert.equal(packets.length, sent);

	// Taken down and set up again: the voice opens a new producer by itself.
	await engine.removePeer(VOICE);
	announcer.add("ch2", "normal", speech(100));
	await until("sound again", () => packets.length > sent);
	await until("the end", () => state.devices[VOICE].talkChannelId === undefined);
});
