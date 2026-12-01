// Media engine against a real mediasoup worker — no browser, no audio device.
//
// Run: npm test
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { after, before, test } from "node:test";
import type { BeltpackDevice, CoreState } from "@broadcast/shared";
import { MediaError, startMediaEngine, type MediaEngine, type MediaNotification } from "../src/media/engine.ts";
import { activeTalk, talkRecipients } from "../src/media/routing.ts";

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
const tap = { on: false, ended: [] as string[] };
const toldTo = (id: string) => told.filter((item) => item.to === id).map((item) => item.message.type);

before(async () => {
	port = await freePort();
	const started = await startMediaEngine({
		listenIps: ["127.0.0.1"],
		port,
		talkOf: (id) => activeTalk(state, id),
		notify: (to, message) => told.push({ to, message }),
		tap: { wanted: () => tap.on, onRtp: () => {}, onEnd: (id) => tap.ended.push(id) },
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

test("a second engine on the same port falls back instead of throwing", async () => {
	const second = await startMediaEngine({ listenIps: ["127.0.0.1"], port, talkOf: () => null, notify: () => {} });
	assert.equal(second.engine, null);
	assert.equal(second.status.engine, "ws-pcm");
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
