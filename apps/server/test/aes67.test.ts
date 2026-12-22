// AES67 receiving against a simulated sender: descriptions, announcements and
// RTP over real UDP multicast on the loopback interface, through a real
// mediasoup worker. No Dante device was involved.
//
// Run: npm test
import assert from "node:assert/strict";
import { createSocket, type Socket } from "node:dgram";
import { createServer } from "node:net";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { deflateSync } from "node:zlib";
import type { Aes67Source, BeltpackDevice, ProgramFeed } from "@broadcast/shared";
import { Aes67Feeds, chooseChannels, isAes67Source } from "../src/aes67/feeds.ts";
import { PcmAssembler } from "../src/aes67/receiver.ts";
import { SapListener, parseSap } from "../src/aes67/sap.ts";
import { parseSdp } from "../src/aes67/sdp.ts";
import { startMediaEngine } from "../src/media/engine.ts";
import { OpusDecoders, TAP_SAMPLE_RATE } from "../src/media/opusTap.ts";

const LOOPBACK = "127.0.0.1";
const GROUP = "239.69.82.194";

interface SdpOptions {
	version?: number;
	address?: string;
	port?: number;
	map?: string;
	extra?: string[];
}
const sdp = ({ version = 1, address = GROUP, port = 5004, map = "L24/48000/2", extra = [] }: SdpOptions = {}) =>
	[
		"v=0",
		`o=- 1423986 ${version} IN IP4 192.0.2.10`,
		"s=Stagebox : PGM",
		`c=IN IP4 ${address}/32`,
		"t=0 0",
		`m=audio ${port} RTP/AVP 97`,
		"i=2 channels: Left, Right",
		"a=recvonly",
		`a=rtpmap:97 ${map}`,
		"a=ptime:1",
		"a=ts-refclk:ptp=IEEE1588-2008:00-1D-C1-FF-FE-00-00-01:0",
		"a=mediaclk:direct=0",
		...extra,
		"",
	].join("\r\n");

const stream = (options?: SdpOptions) => {
	const parsed = parseSdp(sdp(options));
	assert.ok(typeof parsed !== "string", String(parsed));
	return parsed;
};

test("SDP: what the receiver needs is read from the description", () => {
	const { id, ...rest } = stream();
	assert.match(id, /^[0-9a-f]{16}$/);
	assert.deepEqual(rest, { name: "Stagebox : PGM", address: GROUP, port: 5004, payloadType: 97, encoding: "L24", channels: 2 });
	assert.equal(stream({ version: 2, address: "239.69.1.1" }).id, id, "the same session, moved");
	assert.equal(stream({ map: "L16/48000" }).channels, 1, "without a number it is mono");
	assert.equal(stream({ extra: [`a=source-filter: incl IN IP4 ${GROUP} 192.0.2.10`] }).source, "192.0.2.10");
	assert.equal(stream({ extra: ["m=audio 5006 RTP/AVP 97", "c=IN IP4 239.1.1.1/32"] }).port, 5004, "the first stream of a redundant pair");
});

test("SDP: what cannot be received is refused with the reason", () => {
	assert.match(parseSdp("hello") as string, /no SDP/);
	assert.match(parseSdp(sdp({ map: "L24/96000/2" })) as string, /48 kHz.*96/);
	assert.match(parseSdp(sdp({ map: "opus/48000/2" })) as string, /L24 and L16.*OPUS/);
	assert.match(parseSdp(sdp({ map: "L24/48000/200" })) as string, /200 channels/);
	assert.match(parseSdp(sdp({ port: 70000 })) as string, /port/);
	assert.match(parseSdp(sdp({ address: "example.org" })) as string, /address/);
	assert.match(parseSdp("v=0\r\ns=x\r\n") as string, /no audio/);
	assert.match(parseSdp(sdp().replace("a=rtpmap", "a=other")) as string, /encoded/);
	assert.match(parseSdp(`${sdp()}${"a=x\r\n".repeat(3000)}`) as string, /too long/);
});

test("channels: the first two unless chosen, and only ones that exist", () => {
	const eight = stream({ map: "L24/48000/8" });
	assert.deepEqual([(chooseChannels(eight) as Aes67Source).left, (chooseChannels(eight) as Aes67Source).right], [1, 2]);
	assert.deepEqual([(chooseChannels(eight, 7, 7) as Aes67Source).left, (chooseChannels(eight, 7, 7) as Aes67Source).right], [7, 7]);
	assert.equal((chooseChannels(stream({ map: "L24/48000/1" })) as Aes67Source).right, 1);
	for (const wrong of [0, 9, 1.5, "2", null]) assert.match(chooseChannels(eight, wrong) as string, /1 to 8/);
	const good = chooseChannels(eight) as Aes67Source;
	assert.ok(isAes67Source(good));
	for (const patch of [{ left: 9 }, { port: 0 }, { address: "x" }, { encoding: "L20" }, { channels: 0 }, { payloadType: 300 }]) {
		assert.ok(!isAes67Source({ ...good, ...patch }), JSON.stringify(patch));
	}
	assert.ok(!isAes67Source(null));
});

function sap(payload: string, { deleted = false, hash = 1, type = true, zip = false } = {}): Buffer {
	const head = Buffer.from([0x20 | (deleted ? 4 : 0) | (zip ? 1 : 0), 0, 0, hash, 192, 0, 2, 10]);
	const body = Buffer.concat([Buffer.from(type ? "application/sdp\0" : ""), Buffer.from(payload)]);
	return Buffer.concat([head, zip ? deflateSync(body) : body]);
}

test("SAP: announced, changed, deleted, forgotten", () => {
	const seen: string[] = [];
	const list = new SapListener({ interfaces: () => [], announced: (item) => seen.push(item.address) });
	list.handle(sap(sdp()), 0);
	list.handle(sap(sdp({ map: "L24/96000/2" }).replace("1423986", "7"), { hash: 9 }), 0);
	assert.deepEqual(list.list(0).map((item) => item.name), ["Stagebox : PGM"], "96 kHz is not offered");
	list.handle(sap(sdp({ version: 2, address: "239.69.1.1" }), { hash: 2 }), 1000);
	assert.deepEqual(list.list(1000).map((item) => item.address), ["239.69.1.1"], "one entry, at its new address");
	assert.deepEqual(seen, [GROUP, "239.69.1.1"]);
	list.handle(sap(sdp(), { hash: 1, deleted: true }), 1000);
	assert.equal(list.list(1000).length, 1, "taking back the old announcement does not touch the new one");
	list.handle(sap("o=- 1423986 2 IN IP4 192.0.2.10", { hash: 2, deleted: true }), 1000);
	assert.equal(list.list(1000).length, 0);
	list.handle(sap(sdp()), 0);
	assert.equal(list.list(60 * 60 * 1000 + 1).length, 0, "silent for an hour");
	for (let i = 0; i < 700; i += 1) list.handle(sap(sdp().replace("1423986", String(i)), { hash: i & 0xff }).fill(i >> 8, 2, 3), 0);
	assert.equal(list.list(0).length, 500, "a flood does not fill the memory");
});

test("SAP: other forms of the packet, and damaged ones", () => {
	assert.equal(parseSap(sap(sdp(), { type: false }))?.payload, sdp());
	assert.equal(parseSap(sap(sdp(), { zip: true }))?.payload, sdp());
	assert.equal(parseSap(sap(sdp()).fill(0x40, 0, 1)), null, "another version");
	assert.equal(parseSap(Buffer.concat([Buffer.from([0x20, 0, 0, 1, 1, 2, 3, 4]), Buffer.from("text/plain\0v=0")])), null);
	const whole = sap(sdp(), { zip: true });
	const list = new SapListener({ interfaces: () => [] });
	for (let i = 0; i < 3000; i += 1) {
		const packet = Buffer.from((i % 2 ? whole : sap(sdp())).subarray(0, 1 + ((i * 7) % whole.length)));
		packet[(i * 13) % packet.length] = (i * 31) & 0xff;
		list.handle(packet, 0);
	}
});

const RATE = 48000;
/** 440 Hz on channel 1, 1500 Hz on channel 2, silence on the others. */
function rtp(index: number, { channels = 2, encoding = "L24", samples = 48, ssrc = 7, base = 0, payloadType = 97 } = {}): Buffer {
	const width = encoding === "L24" ? 3 : 2;
	const packet = Buffer.alloc(12 + samples * channels * width);
	packet[0] = 0x80;
	packet[1] = payloadType;
	packet.writeUInt16BE(index & 0xffff, 2);
	packet.writeUInt32BE((base + index * samples) >>> 0, 4);
	packet.writeUInt32BE(ssrc, 8);
	for (let i = 0; i < samples; i += 1) {
		for (let channel = 0; channel < Math.min(2, channels); channel += 1) {
			const value = 0.4 * Math.sin((2 * Math.PI * (channel ? 1500 : 440) * (index * samples + i)) / RATE);
			const at = 12 + (i * channels + channel) * width;
			if (width === 3) packet.writeIntBE(Math.round(value * 0x7fffff), at, 3);
			else packet.writeInt16BE(Math.round(value * 0x7fff), at);
		}
	}
	return packet;
}

/** How much of a tone is in one channel of 16-bit PCM, 0 to about 1. */
function toneIn(pcm: Buffer, hz: number, rate: number, channels = 1, channel = 0): number {
	let re = 0;
	let im = 0;
	const count = Math.floor(pcm.length / 2 / channels);
	for (let i = 0; i < count; i += 1) {
		const value = pcm.readInt16LE((i * channels + channel) * 2) / 32768;
		re += value * Math.cos((2 * Math.PI * hz * i) / rate);
		im += value * Math.sin((2 * Math.PI * hz * i) / rate);
	}
	return (2 * Math.hypot(re, im)) / count;
}

function assemble(patch: Partial<Aes67Source> = {}) {
	const frames: Array<{ pcm: Buffer; timestamp: number; jumped: boolean }> = [];
	const assembler = new PcmAssembler(
		{ payloadType: 97, encoding: "L24", channels: 2, left: 1, right: 2, ...patch },
		(pcm, timestamp, jumped) => frames.push({ pcm: Buffer.from(pcm), timestamp, jumped }),
	);
	return { assembler, frames, pcm: () => Buffer.concat(frames.map((frame) => frame.pcm)) };
}

test("RTP: L24 and L16 become the same 16-bit frames, with the chosen channels", () => {
	for (const encoding of ["L24", "L16"] as const) {
		const { assembler, frames, pcm } = assemble({ encoding, channels: 8, left: 2, right: 1 });
		for (let i = 0; i < 100; i += 1) assert.ok(assembler.push(rtp(i, { encoding, channels: 8, base: 0xffffffff - 2000 })));
		assert.equal(frames.length, 5);
		assert.deepEqual(frames.map((frame) => (frame.timestamp - (0xffffffff - 2000)) >>> 0), [0, 960, 1920, 2880, 3840], "across the wrap of the timestamp");
		assert.ok(Math.abs(toneIn(pcm(), 1500, RATE, 2, 0) - 0.4) < 0.01, "left is channel 2");
		assert.ok(Math.abs(toneIn(pcm(), 440, RATE, 2, 1) - 0.4) < 0.01, "right is channel 1");
		assert.ok(toneIn(pcm(), 440, RATE, 2, 0) < 0.01);
		assert.equal(assembler.lost, 0);
	}
});

test("RTP: order, copies, holes and restarts", () => {
	const straight = assemble();
	for (let i = 0; i < 100; i += 1) straight.assembler.push(rtp(i));

	const mixed = assemble();
	for (let i = 0; i < 100; i += 2) {
		mixed.assembler.push(rtp(i));
		if (i === 0) mixed.assembler.push(rtp(1));
		else for (const index of [i + 1, i, i - 1]) mixed.assembler.push(rtp(index));
	}
	assert.ok(mixed.pcm().equals(straight.pcm()), "swapped and doubled packets change nothing");

	const swapped = assemble();
	for (let i = 0; i < 100; i += 2) for (const index of i === 0 ? [0, 1] : [i + 1, i]) swapped.assembler.push(rtp(index));
	assert.ok(swapped.pcm().equals(straight.pcm()));
	assert.equal(swapped.assembler.lost, 0);

	const hole = assemble();
	for (let i = 0; i < 100; i += 1) if (i !== 30 && i !== 31) hole.assembler.push(rtp(i));
	assert.equal(hole.assembler.lost, 96);
	const expected = Buffer.from(straight.pcm());
	expected.fill(0, 30 * 48 * 4, 32 * 48 * 4);
	assert.ok(hole.pcm().equals(expected), "exactly the lost packets are silent");

	const pause = assemble();
	for (let i = 0; i < 40; i += 1) pause.assembler.push(rtp(i));
	for (let i = 1000; i < 1040; i += 1) pause.assembler.push(rtp(i));
	assert.deepEqual(pause.frames.map((frame) => [frame.timestamp, frame.jumped]), [[0, true], [960, false], [48000, true], [48960, false]]);
	assert.equal(pause.assembler.lost, 0, "a pause is not loss");

	const restarted = assemble();
	for (let i = 0; i < 20; i += 1) restarted.assembler.push(rtp(i, { base: 5_000_000 }));
	for (let i = 0; i < 20; i += 1) restarted.assembler.push(rtp(i, { ssrc: 8, base: 100 }));
	assert.deepEqual(restarted.frames.map((frame) => frame.timestamp), [5_000_000, 100]);

	const foreign = assemble();
	assert.equal(foreign.assembler.push(rtp(0, { payloadType: 98 })), false);
	assert.equal(foreign.assembler.push(rtp(0).subarray(0, 50)), false);
	assert.equal(foreign.assembler.push(Buffer.from("x")), false);
});

/** A device on the network: it announces a stream and sends it, 1 ms per packet. */
class Sender {
	private readonly socket: Socket = createSocket("udp4");
	private timer?: ReturnType<typeof setInterval>;
	private index = 0;

	async open(): Promise<this> {
		await new Promise<void>((resolve) => this.socket.bind(0, LOOPBACK, resolve));
		this.socket.setMulticastInterface(LOOPBACK);
		this.socket.setMulticastLoopback(true);
		return this;
	}
	announce(port: number, options: SdpOptions, hash: number): void {
		this.socket.send(sap(sdp(options), { hash }), port, "239.255.255.255");
	}
	play(address: string, port: number): void {
		clearInterval(this.timer);
		const start = performance.now() - this.index;
		this.timer = setInterval(() => {
			while (this.index < performance.now() - start) {
				this.socket.send(rtp(this.index, { channels: 8 }), port, address);
				this.index += 1;
			}
		}, 5);
	}
	pause(): void {
		clearInterval(this.timer);
	}
	close(): void {
		this.pause();
		this.socket.close();
	}
}

function freePort(type: "tcp" | "udp"): Promise<number> {
	return new Promise((resolve) => {
		if (type === "tcp") {
			const probe = createServer().listen(0, LOOPBACK, () => {
				const { port } = probe.address() as { port: number };
				probe.close(() => resolve(port));
			});
		} else {
			const probe = createSocket("udp4").bind(0, () => {
				const { port } = probe.address();
				probe.close(() => resolve(port));
			});
		}
	});
}

async function until(what: string, fn: () => boolean | Promise<boolean>, ms = 15_000): Promise<void> {
	const end = Date.now() + ms;
	while (!(await fn())) {
		if (Date.now() > end) throw new Error(`timed out: ${what}`);
		await sleep(20);
	}
}

const ending: Array<() => void> = [];
after(() => ending.forEach((end) => end()));

test("a stream that is announced plays on its feed's channel, follows the device, and ends", { timeout: 90_000 }, async () => {
	const sapPort = await freePort("udp");
	const port = await freePort("udp");
	const heard: Buffer[] = [];
	const decoders = new OpusDecoders();
	const listener = { id: "b", label: "b", listenChannelIds: ["pgm"] } as BeltpackDevice;
	const feeds: Record<string, ProgramFeed> = { f: { id: "f", name: "PGM", channelId: "pgm" } };
	const started = await startMediaEngine({
		listenIps: [LOOPBACK],
		port: await freePort("tcp"),
		talkOf: (id) => (id === "feed:f" && feeds.f ? { channelId: "pgm", recipients: [listener.id] } : null),
		notify: () => {},
		tap: { wanted: () => true, onRtp: (id, packet) => heard.push(decoders.decodeRtp(id, packet) ?? Buffer.alloc(0)), onEnd: () => {} },
	});
	assert.ok(started.engine, JSON.stringify(started.status));
	const engine = started.engine;
	ending.push(() => engine.close());

	const moved: string[] = [];
	const log: string[] = [];
	const aes67 = new Aes67Feeds({
		feeds: () => feeds,
		interfaces: () => [LOOPBACK],
		openVoice: (id) => engine.openVoice(`feed:${id}`, true),
		closeVoice: (id) => void engine.removePeer(`feed:${id}`),
		moved: (feed) => moved.push(feed.aes67!.address),
		log: (text) => log.push(text),
		sapPort,
	});
	ending.push(() => aes67.close());
	const sender = await new Sender().open();
	ending.push(() => sender.close());

	const map = "L24/48000/8";
	await until("the announcement", () => {
		sender.announce(sapPort, { map, port }, 1);
		return aes67.streams().length === 1;
	});
	feeds.f.aes67 = chooseChannels(aes67.streams()[0], 2, 2) as Aes67Source;
	aes67.sync();
	assert.equal(aes67.status("f").receiving, false);
	sender.play(GROUP, port);
	await until("sound on the channel", () => heard.length > 60);
	assert.equal(aes67.status("f").receiving, true);
	const settled = Buffer.concat(heard.slice(20, 60));
	assert.ok(toneIn(settled, 1500, TAP_SAMPLE_RATE) > 0.25, `channel 2 is heard (${toneIn(settled, 1500, TAP_SAMPLE_RATE)})`);
	assert.ok(toneIn(settled, 440, TAP_SAMPLE_RATE) < 0.02, "channel 1 is not");

	// The device moves its stream: the feed goes with it, with the same channels.
	const elsewhere = "239.69.82.195";
	sender.play(elsewhere, port);
	await until("the move", () => {
		sender.announce(sapPort, { map, port, version: 2, address: elsewhere }, 2);
		return moved.length > 0;
	});
	assert.deepEqual(moved, [elsewhere]);
	assert.equal(feeds.f.aes67?.left, 2);
	heard.length = 0;
	await until("sound from the new address", () => heard.length > 20);

	sender.pause();
	await until("the end of the stream to show", () => !aes67.status("f").receiving);
	await until("the message about it", () => log.some((text) => /nothing arrives/.test(text)));

	delete feeds.f.aes67;
	aes67.sync();
	await until("the feed's place in the router to go", () => !engine.snapshot().some((peer) => peer.deviceId === "feed:f"));
});

test("a source from a broken show file is refused, once", () => {
	const log: string[] = [];
	const feeds = { f: { id: "f", name: "PGM", channelId: "pgm", aes67: { address: "nonsense" } } } as unknown as Record<string, ProgramFeed>;
	const aes67 = new Aes67Feeds({
		feeds: () => feeds,
		interfaces: () => [],
		openVoice: async () => null,
		closeVoice: () => {},
		moved: () => {},
		log: (text) => log.push(text),
		sapPort: 0,
	});
	aes67.sync();
	aes67.sync();
	aes67.close();
	assert.deepEqual(log, ["Feed PGM: the stored stream is not usable, choose it again"]);
});
