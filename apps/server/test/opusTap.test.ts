// RTP/Opus back to 16 kHz PCM — with real Opus packets, encoded here.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { OpusDecoders, TAP_SAMPLE_RATE, rtpPayload } from "../src/media/opusTap.ts";

const OpusScript = createRequire(import.meta.url)("opusscript");

function rtp(payload: Buffer, { csrc = 0, extensionWords = -1, padding = 0 } = {}): Buffer {
	const header = Buffer.alloc(12 + csrc * 4);
	header[0] = 0x80 | csrc | (extensionWords >= 0 ? 0x10 : 0) | (padding ? 0x20 : 0);
	header[1] = 111;
	const extension = extensionWords >= 0 ? Buffer.alloc(4 + extensionWords * 4) : Buffer.alloc(0);
	if (extensionWords >= 0) extension.writeUInt16BE(extensionWords, 2);
	const pad = Buffer.alloc(padding);
	if (padding) pad[padding - 1] = padding;
	return Buffer.concat([header, extension, payload, pad]);
}

test("rtpPayload skips CSRCs, header extension and padding", () => {
	const payload = Buffer.from([1, 2, 3, 4, 5]);
	assert.deepEqual(rtpPayload(rtp(payload)), payload);
	assert.deepEqual(rtpPayload(rtp(payload, { csrc: 2 })), payload);
	assert.deepEqual(rtpPayload(rtp(payload, { extensionWords: 0 })), payload);
	assert.deepEqual(rtpPayload(rtp(payload, { csrc: 1, extensionWords: 3, padding: 4 })), payload);
	assert.equal(rtpPayload(rtp(Buffer.alloc(0))), null, "no payload");
	assert.equal(rtpPayload(Buffer.from([0x80, 0, 0])), null, "too short");
	assert.equal(rtpPayload(Buffer.concat([Buffer.from([0x40]), Buffer.alloc(20)])), null, "not RTP version 2");
});

test("a 440 Hz tone survives Opus and comes out as 16 kHz PCM", () => {
	const encoder = new OpusScript(48000, 1);
	const decoders = new OpusDecoders();
	assert.equal(decoders.available, true);
	let samples = 0;
	let energy = 0;
	let crossings = 0;
	let last = 0;
	for (let frame = 0; frame < 50; frame += 1) {
		const pcm = Buffer.alloc(960 * 2);
		for (let i = 0; i < 960; i += 1) {
			pcm.writeInt16LE(Math.round(12000 * Math.sin((2 * Math.PI * 440 * (frame * 960 + i)) / 48000)), i * 2);
		}
		const out = decoders.decodeRtp("a", rtp(Buffer.from(encoder.encode(pcm, 960)), { extensionWords: 1 }))!;
		assert.equal(out.length, (TAP_SAMPLE_RATE / 50) * 2, "20 ms at 16 kHz, 16 bit");
		if (frame < 10) continue; // let the codec settle
		for (let i = 0; i < out.length; i += 2) {
			const value = out.readInt16LE(i);
			energy += value * value;
			if (last <= 0 && value > 0) crossings += 1;
			last = value;
			samples += 1;
		}
	}
	const rms = Math.sqrt(energy / samples);
	assert.ok(rms > 6000 && rms < 10000, `level kept (rms ${rms.toFixed(0)}, sine of 12000 is 8485)`);
	const hz = crossings / (samples / TAP_SAMPLE_RATE);
	assert.ok(Math.abs(hz - 440) < 5, `pitch kept (${hz.toFixed(1)} Hz)`);

	assert.equal(decoders.decodeRtp("a", Buffer.from([1, 2, 3])), null, "not RTP");
	decoders.drop("a");
	decoders.drop("never-seen");
});
