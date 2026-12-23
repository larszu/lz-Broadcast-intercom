// Media engine against a real mediasoup worker — no browser, no audio device.
//
// Run: npm test
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { after, before, test } from "node:test";
import type { BeltpackDevice, CoreState } from "@broadcast/shared";
import { MediaError, startMediaEngine, type MediaEngine, type MediaNotification } from "../src/media/engine.ts";
import { OpusDecoders, TAP_SAMPLE_RATE } from "../src/media/opusTap.ts";
import { activeTalk, talkRecipients, type ActiveTalk } from "../src/media/routing.ts";

function device(id: string, listen: string[], talk?: string): BeltpackDevice {
	return { id, label: id, listenChannelIds: listen, talkChannelId: talk } as BeltpackDevice;
}

function freePort(): Promise<number> {
	return new Promise((resolve) => {
		const probe = createServer().listen(0, "127.0.0.1", () => {
			const { port } = probe.address() as { port: number };
			probe.close(() => resolve(port));
		});
	});
}

const state: Pick<CoreState, "devices" | "matrixRoutes"> = { devices: {}, matrixRoutes: [] };
const OPUS = {
	mid: "0",
	codecs: [{ mimeType: "audio/opus", payloadType: 111, clockRate: 48000, channels: 2, parameters: { useinbandfec: 1 } }],
	encodings: [{ ssrc: 1111 }],
	rtcp: { cname: "test" },
};

let engine: MediaEngine;
let port: number;
const told: Array<{ to: string; message: MediaNotification }> = [];
/** Told about a talker, but the engine did not list that talker for them at that moment. */
const unlisted: string[] = [];
const tap = { on: false, ended: [] as string[], packets: [] as Buffer[] };
const feeds: Record<string, ActiveTalk> = {};
const toldTo = (id: string) => told.filter((item) => item.to === id).map((item) => item.message.type);

before(async () => {
	port = await freePort();
	const started = await startMediaEngine({
		listenIps: ["127.0.0.1"],
		port,
		talkOf: (id) => feeds[id] ?? activeTalk(state, id),
		mayProduceVideo: (id) => id in feeds,
		notify: (to, message) => {
			told.push({ to, message });
			if (message.type === "media_producer" && !engine.announcedTo(to).some((item) => item.producerId === message.payload.producerId)) unlisted.push(to);
		},
		tap: { wanted: () => tap.on, onRtp: (_id, packet) => tap.packets.push(Buffer.from(packet)), onEnd: (id) => tap.ended.push(id) },
	});
	assert.equal(started.status.engine, "mediasoup", JSON.stringify(started.status));
	engine = started.engine!;
});

after(() => engine?.close());

test("recipients: listeners of the channel, never the sender, matrix can cut a path", () => {
	const s = {
		devices: { a: device("a", ["ch1"]), b: device("b", ["ch1"]), c: device("c", ["ch2"]), d: device("d", ["ch1"]) },
		matrixRoutes: [{ fromDeviceId: "a", toDeviceId: "d", channelId: "ch1", enabled: false }],
	};
	assert.deepEqual(talkRecipients(s, "a", "ch1"), ["b"]);
	assert.deepEqual(talkRecipients(s, "b", "ch1"), ["a", "d"], "the cut is one-way and per sender");
	assert.deepEqual(talkRecipients(s, "a", "all"), ["b", "c", "d"], "all-call ignores listen and matrix");
	assert.equal(activeTalk(s, "a"), null);
});

test("a second engine on the same port says why instead of throwing", async () => {
	const second = await startMediaEngine({ listenIps: ["127.0.0.1"], port, talkOf: () => null, notify: () => {} });
	assert.equal(second.engine, null);
	assert.equal(second.status.engine, "none");
});

test("talk resumes the producer and only entitled listeners may consume", async () => {
	state.devices = { a: device("a", ["ch1"]), b: device("b", ["ch1"]), c: device("c", ["ch2"]) };
	const caps: any = await engine.request("a", "capabilities", undefined);
	assert.ok(caps.codecs.some((codec: any) => codec.mimeType === "audio/opus"));

	const send: any = await engine.request("a", "create_transport", { direction: "send" });
	assert.ok(send.iceCandidates.every((candidate: any) => candidate.port === port), "one port for all media");
	const { id: producerId } = (await engine.request("a", "produce", { kind: "audio", rtpParameters: OPUS })) as { id: string };
	await engine.request("b", "create_transport", { direction: "recv" });
	await engine.request("c", "create_transport", { direction: "recv" });

	const a = () => engine.snapshot().find((item) => item.deviceId === "a")!;
	assert.equal(a().paused, true, "silent station forwards nothing");
	await assert.rejects(engine.request("b", "consume", { producerId, rtpCapabilities: caps }), /Not allowed/);

	state.devices.a.talkChannelId = "ch1";
	await engine.sync();
	assert.equal(a().paused, false);
	assert.deepEqual(toldTo("b"), ["media_producer"]);
	assert.deepEqual(toldTo("c"), []);
	assert.deepEqual(unlisted, [], "whoever is told may ask at once who is talking, and gets the same answer");

	await assert.rejects(engine.request("c", "consume", { producerId, rtpCapabilities: caps }), MediaError);
	const consumer: any = await engine.request("b", "consume", { producerId, rtpCapabilities: caps });
	assert.equal(consumer.kind, "audio");
	await engine.request("b", "resume_consumer", { consumerId: consumer.id });
	await assert.rejects(engine.request("c", "resume_consumer", { consumerId: consumer.id }), /not found/);

	// Same listeners, talk off and on again: no new announcement, consumer survives.
	state.devices.a.talkChannelId = undefined;
	await engine.sync();
	assert.equal(a().paused, true);
	state.devices.a.talkChannelId = "ch1";
	await engine.sync();
	assert.deepEqual(toldTo("b"), ["media_producer"]);
	assert.deepEqual(engine.snapshot().find((item) => item.deviceId === "b")!.consuming, [producerId]);

	// b leaves the channel while a talks: cut on the server, not by the client's goodwill.
	state.devices.b.listenChannelIds = [];
	await engine.sync();
	assert.deepEqual(toldTo("b"), ["media_producer", "media_producer_closed"]);
	assert.deepEqual(engine.snapshot().find((item) => item.deviceId === "b")!.consuming, []);
	await assert.rejects(engine.request("b", "consume", { producerId, rtpCapabilities: caps }), /Not allowed/);

	// All-call reaches everyone with a receive transport, with the new channel id.
	state.devices.a.talkChannelId = "all";
	await engine.sync();
	const last = told.filter((item) => item.to === "c").at(-1)!.message;
	assert.deepEqual(last, { type: "media_producer", payload: { producerId, fromDeviceId: "a", channelId: "all", kind: "audio" } });
	assert.equal(toldTo("b").at(-1), "media_producer");

	// A station that reconnects its receive side is told again.
	const before = toldTo("c").length;
	await engine.request("c", "create_transport", { direction: "recv" });
	assert.equal(toldTo("c").length, before + 1);

	await engine.removePeer("a");
	assert.equal(toldTo("b").at(-1), "media_producer_closed");
	assert.equal(toldTo("c").at(-1), "media_producer_closed");
	await assert.rejects(engine.request("b", "consume", { producerId, rtpCapabilities: caps }), /Producer not found/);
});

test("requests are validated", async () => {
	await assert.rejects(engine.request("x", "nope", {}), /Unknown media method/);
	await assert.rejects(engine.request("x", "create_transport", { direction: "up" }), /direction/);
	await assert.rejects(engine.request("x", "produce", { kind: "audio", rtpParameters: OPUS }), /Send transport not ready/);
	await engine.request("x", "create_transport", { direction: "send" });
	await assert.rejects(engine.request("x", "produce", { kind: "video", rtpParameters: OPUS }), /Only audio/);
	await assert.rejects(engine.request("x", "connect_transport", { transportId: "other" }), /Transport not found/);
});

test("the core listens in only while a station talks and it is wanted", async () => {
	state.devices = { t: device("t", ["ch1"]) };
	await engine.request("t", "create_transport", { direction: "send" });
	await engine.request("t", "produce", { kind: "audio", rtpParameters: OPUS });
	const t = () => engine.snapshot().find((item) => item.deviceId === "t")!;

	tap.on = true;
	await engine.sync();
	assert.equal(t().tapped, false, "silent: nothing to listen to");

	state.devices.t.talkChannelId = "ch1";
	await engine.sync();
	assert.equal(t().tapped, true);

	tap.on = false;
	await engine.sync();
	assert.equal(t().tapped, false);
	assert.deepEqual(tap.ended, ["t"]);

	tap.on = true;
	await engine.sync();
	state.devices.t.talkChannelId = undefined;
	await engine.sync();
	assert.deepEqual(tap.ended, ["t", "t"], "talk off ends the tap, so the last line can be flushed");

	state.devices.t.talkChannelId = "ch1";
	await engine.sync();
	await engine.removePeer("t");
	assert.deepEqual(tap.ended, ["t", "t", "t"]);
});

test("the core hears a talk to its last packet", async () => {
	state.devices = { v: device("v", [], "ch1") };
	tap.on = true;
	const voice = await engine.openVoice("v");
	await engine.sync();
	const missing: number[] = [];
	for (let round = 0; round < 20; round += 1) {
		tap.packets.length = 0;
		state.devices.v.talkChannelId = "ch1";
		await engine.sync();
		for (let i = 0; i < 10; i += 1) {
			const packet = Buffer.alloc(16);
			packet[0] = 0x80;
			packet[1] = voice.payloadType;
			packet.writeUInt16BE(round * 10 + i, 2);
			packet.writeUInt32BE((round * 10 + i) * 960, 4);
			packet.writeUInt32BE(voice.ssrc, 8);
			voice.send(packet);
		}
		state.devices.v.talkChannelId = undefined;
		await engine.sync();
		missing.push(10 - tap.packets.length);
	}
	assert.deepEqual(missing, Array(20).fill(0));
	tap.on = false;
	await engine.removePeer("v");
});

test("a feed arrives as plain RTP, passes the router and reaches the listeners of its channel", async () => {
	state.devices = { l: device("l", ["prog"]), m: device("m", ["ch1"]) };
	feeds["feed:f"] = { channelId: "prog", recipients: ["l"] };
	await engine.request("l", "create_transport", { direction: "recv" });
	await engine.request("m", "create_transport", { direction: "recv" });
	told.length = 0;
	tap.packets.length = 0;
	tap.on = true;

	const ingest = await engine.openIngest("feed:f");
	assert.equal(ingest.audio.payloadType, 100);
	assert.equal(ingest.video, undefined);
	assert.deepEqual(toldTo("l"), ["media_producer"]);
	assert.deepEqual(toldTo("m"), [], "not on the feed's channel");
	const announced = told[0].message.payload as { producerId: string; fromDeviceId: string; channelId: string };
	assert.equal(announced.fromDeviceId, "feed:f");
	assert.equal(announced.channelId, "prog");
	const caps = await engine.request("l", "capabilities", undefined);
	await engine.request("l", "consume", { producerId: announced.producerId, rtpCapabilities: caps });
	await assert.rejects(engine.request("m", "consume", { producerId: announced.producerId, rtpCapabilities: caps }), /Not allowed/);

	// One second of a 440 Hz tone as Opus over UDP, the way ffmpeg would send it.
	const OpusScript = createRequire(import.meta.url)("opusscript");
	const encoder = new OpusScript(48000, 1);
	const socket = createSocket("udp4");
	for (let frame = 0; frame < 50; frame += 1) {
		const pcm = Buffer.alloc(960 * 2);
		for (let i = 0; i < 960; i += 1) {
			pcm.writeInt16LE(Math.round(12000 * Math.sin((2 * Math.PI * 440 * (frame * 960 + i)) / 48000)), i * 2);
		}
		const header = Buffer.alloc(12);
		header[0] = 0x80;
		header[1] = ingest.audio.payloadType;
		header.writeUInt16BE(frame, 2);
		header.writeUInt32BE(frame * 960, 4);
		header.writeUInt32BE(ingest.audio.ssrc, 8);
		socket.send(Buffer.concat([header, Buffer.from(encoder.encode(pcm, 960))]), ingest.audio.port, "127.0.0.1");
		await sleep(4);
	}
	for (let i = 0; i < 100 && tap.packets.length < 45; i += 1) await sleep(20);
	socket.close();
	assert.ok(tap.packets.length >= 45, `the router forwarded ${tap.packets.length} of 50 packets`);
	assert.ok(((await engine.received("feed:f")).audio ?? 0) > 1000);

	const decoders = new OpusDecoders();
	let crossings = 0;
	let samples = 0;
	let last = 0;
	tap.packets.forEach((packet, index) => {
		const out = decoders.decodeRtp("f", packet)!;
		if (index < 10) return;
		for (let i = 0; i < out.length; i += 2) {
			const value = out.readInt16LE(i);
			if (last <= 0 && value > 0) crossings += 1;
			last = value;
			samples += 1;
		}
	});
	const hz = crossings / (samples / TAP_SAMPLE_RATE);
	assert.ok(Math.abs(hz - 440) < 8, `the tone is still 440 Hz behind the router (${hz.toFixed(1)})`);

	// With picture: a second port, and only feeds may bring video.
	const withVideo = await engine.openIngest("feed:f", "h264");
	assert.equal(withVideo.video!.codec, "video/H264");
	assert.notEqual(withVideo.video!.port, withVideo.audio.port);
	assert.equal(engine.snapshot().find((item) => item.deviceId === "feed:f")!.video, true);
	assert.deepEqual(
		told.filter((item) => item.to === "l" && item.message.type === "media_producer").map((item) => (item.message.payload as any).kind).slice(-2),
		["audio", "video"],
	);
	await engine.request("m", "create_transport", { direction: "send" });
	await assert.rejects(engine.request("m", "produce", { kind: "video", rtpParameters: OPUS }), /Only audio/);

	await engine.removePeer("feed:f");
	assert.equal(engine.hasPeer("feed:f"), false);
	tap.on = false;
	delete feeds["feed:f"];
});
