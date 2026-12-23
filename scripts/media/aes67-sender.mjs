#!/usr/bin/env node
// A simulated AES67 device: announces one stream over SAP and sends L24 test
// tones, 440 Hz on channel 1 and 660 Hz on channel 2. For trying out the
// programme feed without a Dante device; it has no PTP clock, so nothing but
// this core should listen to it.
//
//   node scripts/media/aes67-sender.mjs [--interface 127.0.0.1] [--to 239.69.82.194] [--port 5004] [--channels 2] [--name "Test tone"]
//
// The core listens on its LAN addresses. For a core and a sender on one machine
// without a network, start the core with INTERCOM_AES67_INTERFACES=127.0.0.1.
import { createSocket } from "node:dgram";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const SAMPLES = 48; // 1 ms
const isMulticast = (address) => /^2(2[4-9]|3\d)\./.test(address);

export function description({ from, to, port, channels, name }) {
	return [
		"v=0",
		`o=- ${port} 1 IN IP4 ${from}`,
		`s=${name}`,
		`c=IN IP4 ${to}${isMulticast(to) ? "/32" : ""}`,
		"t=0 0",
		`m=audio ${port} RTP/AVP 97`,
		`a=rtpmap:97 L24/48000/${channels}`,
		"a=ptime:1",
		"",
	].join("\r\n");
}

/** Sends until the returned function is called. */
export async function startSender({ from, to, port, channels = 2, name = "Test tone", announce = true }) {
	const socket = createSocket("udp4");
	await new Promise((resolve, reject) => {
		socket.once("error", reject);
		socket.bind(0, from, resolve);
	});
	if (isMulticast(to)) {
		socket.setMulticastInterface(from);
		socket.setMulticastTTL(1);
	}
	const sdp = description({ from, to, port, channels, name });
	const sap = (deleted) =>
		Buffer.concat([Buffer.from([deleted ? 0x24 : 0x20, 0, 0x4c, 0x5a, ...from.split(".").map(Number)]), Buffer.from(`application/sdp\0${sdp}`)]);
	const say = (deleted = false) => socket.send(sap(deleted), 9875, "239.255.255.255");
	const announcing = announce ? setInterval(say, 5000) : undefined;
	if (announce) say();

	const start = performance.now();
	let index = 0;
	const sending = setInterval(() => {
		for (const due = performance.now() - start; index < due; index += 1) {
			const packet = Buffer.alloc(12 + SAMPLES * channels * 3);
			packet[0] = 0x80;
			packet[1] = 97;
			packet.writeUInt16BE(index & 0xffff, 2);
			packet.writeUInt32BE((index * SAMPLES) >>> 0, 4);
			packet.writeUInt32BE(0x4c5a0067, 8);
			for (let i = 0; i < SAMPLES; i += 1) {
				for (let channel = 0; channel < Math.min(2, channels); channel += 1) {
					const phase = (2 * Math.PI * (channel ? 660 : 440) * (index * SAMPLES + i)) / 48000;
					packet.writeIntBE(Math.round(Math.sin(phase) * 0x1fffff), 12 + (i * channels + channel) * 3, 3);
				}
			}
			socket.send(packet, port, to);
		}
	}, 4);
	return () => {
		clearInterval(announcing);
		clearInterval(sending);
		if (announce) say(true);
		setTimeout(() => socket.close(), 50);
	};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const lan = Object.values(networkInterfaces()).flat().find((entry) => entry.family === "IPv4" && !entry.internal)?.address;
	const { values } = parseArgs({
		options: {
			interface: { type: "string", default: lan ?? "127.0.0.1" },
			to: { type: "string", default: "239.69.82.194" },
			port: { type: "string", default: "5004" },
			channels: { type: "string", default: "2" },
			name: { type: "string", default: "Test tone" },
		},
	});
	const stream = { from: values.interface, to: values.to, port: Number(values.port), channels: Number(values.channels), name: values.name };
	const stop = await startSender(stream);
	console.log(`Sending "${stream.name}" to ${stream.to}:${stream.port}. Its description, for pasting:\n\n${description(stream)}`);
	process.once("SIGINT", () => {
		stop();
		setTimeout(() => process.exit(), 100);
	});
}
