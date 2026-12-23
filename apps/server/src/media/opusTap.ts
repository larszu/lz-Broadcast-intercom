// From RTP/Opus back to the 16 kHz PCM that Vosk and the PCM fallback expect —
// and from PCM to RTP/Opus for the voice the core makes itself.
//
// The core listens in on a talking station through a mediasoup direct
// transport, which hands over whole RTP packets. No jitter buffer: packets are
// decoded as they arrive, which is enough for speech recognition.
import { createRequire } from "node:module";

/** The payload of an RTP packet, or null if it is not a usable one. */
export function rtpPayload(packet: Buffer): Buffer | null {
	if (packet.length < 12 || packet[0] >> 6 !== 2) return null;
	let offset = 12 + (packet[0] & 0x0f) * 4;
	if (packet[0] & 0x10) {
		if (packet.length < offset + 4) return null;
		offset += 4 + packet.readUInt16BE(offset + 2) * 4;
	}
	let end = packet.length;
	if (packet[0] & 0x20) end -= packet[end - 1];
	return end > offset ? packet.subarray(offset, end) : null;
}

export const TAP_SAMPLE_RATE = 16000;

interface OpusCodec {
	encode(pcm: Buffer, frameSize: number): Buffer;
	decode(packet: Buffer): Buffer;
	encoderCTL(ctl: number, value: number): void;
	delete(): void;
}
type OpusConstructor = new (rate: number, channels: number, application?: number) => OpusCodec;

let codec: OpusConstructor | null | undefined;

/** The Opus library (optional dependency), or null when it is missing. */
function loadCodec(): OpusConstructor | null {
	if (codec === undefined) {
		try {
			codec = createRequire(import.meta.url)("opusscript") as OpusConstructor;
		} catch {
			codec = null;
		}
	}
	return codec;
}

export const opusAvailable = (): boolean => loadCodec() !== null;

export const OPUS_FRAME_MS = 20;
const OPUS_VOIP = 2048;
const OPUS_AUDIO = 2049;
const OPUS_SET_BITRATE = 4002;

/** Mono speech to Opus, 20 ms per packet. Takes 16, 24 and 48 kHz as they are. */
export class OpusSpeechEncoder {
	private readonly codec: OpusCodec;
	private readonly frameSize: number;

	constructor(sampleRate: number) {
		const Codec = loadCodec();
		if (!Codec) throw new Error("opusscript is not installed");
		this.codec = new Codec(sampleRate, 1, OPUS_VOIP);
		this.frameSize = (sampleRate * OPUS_FRAME_MS) / 1000;
	}

	encode(frame: Buffer): Buffer {
		return this.codec.encode(frame, this.frameSize);
	}

	close(): void {
		this.codec.delete();
	}
}

/** Stereo programme sound at 48 kHz to Opus, 20 ms per packet. */
export class OpusProgrammeEncoder {
	private readonly codec: OpusCodec;

	constructor() {
		const Codec = loadCodec();
		if (!Codec) throw new Error("opusscript is not installed");
		this.codec = new Codec(48000, 2, OPUS_AUDIO);
		this.codec.encoderCTL(OPUS_SET_BITRATE, 128_000);
	}

	encode(frame: Buffer): Buffer {
		return this.codec.encode(frame, 48 * OPUS_FRAME_MS);
	}

	close(): void {
		this.codec.delete();
	}
}

/** One decoder per talking station: Opus keeps state between packets. */
export class OpusDecoders {
	private readonly decoders = new Map<string, OpusCodec>();

	get available(): boolean {
		return opusAvailable();
	}

	/** RTP packet in, mono Int16 PCM at 16 kHz out. Null for packets that carry no audio. */
	decodeRtp(key: string, packet: Buffer): Buffer | null {
		const Codec = loadCodec();
		const payload = rtpPayload(packet);
		if (!Codec || !payload) return null;
		let decoder = this.decoders.get(key);
		if (!decoder) {
			decoder = new Codec(TAP_SAMPLE_RATE, 1);
			this.decoders.set(key, decoder);
		}
		try {
			// The library returns a view on its own heap: copy before the next call.
			return Buffer.from(decoder.decode(Buffer.from(payload)));
		} catch {
			return null;
		}
	}

	drop(key: string): void {
		this.decoders.get(key)?.delete();
		this.decoders.delete(key);
	}
}
