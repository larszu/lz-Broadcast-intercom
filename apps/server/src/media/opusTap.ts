// From RTP/Opus back to the 16 kHz PCM that Vosk and the PCM fallback expect.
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
	decode(packet: Buffer): Buffer;
	delete(): void;
}

/** One decoder per talking station: Opus keeps state between packets. */
export class OpusDecoders {
	private readonly decoders = new Map<string, OpusCodec>();
	private Codec: (new (rate: number, channels: number) => OpusCodec) | null | undefined;
	/** Set when the decoder library is missing. */
	unavailable?: string;

	private load(): typeof this.Codec {
		if (this.Codec !== undefined) return this.Codec;
		try {
			this.Codec = createRequire(import.meta.url)("opusscript");
		} catch (error) {
			this.Codec = null;
			this.unavailable = `opusscript is not installed (${error instanceof Error ? error.message : String(error)})`;
		}
		return this.Codec;
	}

	get available(): boolean {
		return Boolean(this.load());
	}

	/** RTP packet in, mono Int16 PCM at 16 kHz out. Null for packets that carry no audio. */
	decodeRtp(key: string, packet: Buffer): Buffer | null {
		const Codec = this.load();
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
