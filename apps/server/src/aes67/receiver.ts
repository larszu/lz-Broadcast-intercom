// An AES67 stream into a programme feed: L24 or L16 at 48 kHz comes in over
// UDP, two of its channels go out as Opus into the media router.
//
// NO PTP. A receiver that plays in step with other devices has to follow the
// network clock. This one passes the sound on to browsers, whose jitter buffers
// follow the timestamps of the sender anyway; those are carried over.
import { createSocket, type Socket } from "node:dgram";
import type { Aes67Source } from "@broadcast/shared";
import type { VoiceInput } from "../media/engine.js";
import { OPUS_FRAME_MS, OpusProgrammeEncoder, rtpPayload } from "../media/opusTap.js";
import { isMulticast } from "./sdp.js";

const RATE = 48000;
const FRAME = (RATE * OPUS_FRAME_MS) / 1000;
/** A packet that is this far overtaken is not waited for any longer. */
const REORDER_SAMPLES = 4 * 48;
/** A longer hole is silence on the wire, not lost packets. */
const MAX_GAP_SAMPLES = RATE / 10;
/** Without a packet for this long the stream counts as gone. */
const LIVE_MS = 2000;

/** RTP packets in, 16-bit stereo frames of 20 ms with their timestamp out. */
export class PcmAssembler {
	private readonly waiting = new Map<number, Buffer>();
	private frame = Buffer.alloc(FRAME * 4);
	private filled = 0;
	/** Timestamp of the next sample to append. */
	private next?: number;
	private ssrc?: number;
	private jumped = false;
	/** Samples that never arrived and were replaced by silence. */
	lost = 0;

	constructor(
		private readonly source: Pick<Aes67Source, "payloadType" | "encoding" | "channels" | "left" | "right">,
		/** `jumped`: the timestamps started anew with this frame. */
		private readonly onFrame: (frame: Buffer, timestamp: number, jumped: boolean) => void,
	) {}

	/** False when the packet is not one of this stream. */
	push(packet: Buffer): boolean {
		const payload = rtpPayload(packet);
		const { encoding, channels, payloadType } = this.source;
		if (!payload || (packet[1] & 0x7f) !== payloadType) return false;
		const step = (encoding === "L24" ? 3 : 2) * channels;
		if (payload.length % step !== 0) return false;
		const timestamp = packet.readUInt32BE(4);
		const ssrc = packet.readUInt32BE(8);
		if (ssrc !== this.ssrc) {
			this.ssrc = ssrc;
			this.next = undefined;
		}
		if (this.next === undefined) this.restart(timestamp);
		const ahead = this.ahead(timestamp);
		// Late, or a copy that came in over a second interface.
		if (ahead < 0 && ahead > -RATE) return true;
		if (ahead < 0 || ahead > MAX_GAP_SAMPLES) this.restart(timestamp);
		this.waiting.set(timestamp, this.pick(payload, step));
		this.drain();
		return true;
	}

	/** Signed distance to the next expected sample, across the 32-bit wrap. */
	private ahead(timestamp: number): number {
		return (timestamp - (this.next ?? timestamp)) | 0;
	}

	private restart(timestamp: number): void {
		this.waiting.clear();
		this.filled = 0;
		this.next = timestamp;
		this.jumped = true;
	}

	/** The two wanted channels, 16 bit little endian. */
	private pick(payload: Buffer, step: number): Buffer {
		const width = this.source.encoding === "L24" ? 3 : 2;
		const samples = payload.length / step;
		const out = Buffer.allocUnsafe(samples * 4);
		const left = (this.source.left - 1) * width;
		const right = (this.source.right - 1) * width;
		for (let i = 0; i < samples; i += 1) {
			// Both encodings are big endian: the first two bytes are the upper 16 bit.
			out.writeInt16LE(payload.readInt16BE(i * step + left), i * 4);
			out.writeInt16LE(payload.readInt16BE(i * step + right), i * 4 + 2);
		}
		return out;
	}

	private drain(): void {
		while (this.waiting.size > 0) {
			const here = this.waiting.get(this.next!);
			if (here) {
				this.waiting.delete(this.next!);
				this.append(here);
				continue;
			}
			const distances = [...this.waiting.keys()].map((timestamp) => this.ahead(timestamp));
			if (Math.max(...distances) < REORDER_SAMPLES) return;
			// Partly behind us: packets of uneven length. Forget those.
			for (const timestamp of [...this.waiting.keys()]) if (this.ahead(timestamp) < 0) this.waiting.delete(timestamp);
			const gap = Math.min(...distances.filter((distance) => distance > 0));
			if (!Number.isFinite(gap)) return;
			this.lost += gap;
			this.append(Buffer.alloc(gap * 4));
		}
	}

	private append(pcm: Buffer): void {
		for (let offset = 0; offset < pcm.length; ) {
			const taken = pcm.copy(this.frame, this.filled, offset);
			offset += taken;
			this.filled += taken;
			this.next = (this.next! + taken / 4) >>> 0;
			if (this.filled < this.frame.length) return;
			this.onFrame(this.frame, (this.next - FRAME) >>> 0, this.jumped);
			this.jumped = false;
			this.filled = 0;
		}
	}
}

export interface ReceiverOptions {
	source: Aes67Source;
	/** Local addresses to receive on. */
	interfaces(): string[];
	/** The feed's way into the media router; null while the core has no audio. */
	openVoice(): Promise<VoiceInput | null>;
	log(text: string): void;
}

export class Aes67Receiver {
	readonly source: Aes67Source;
	private readonly socket: Socket;
	private readonly encoder = new OpusProgrammeEncoder();
	private readonly assembler: PcmAssembler;
	private readonly joined = new Set<string>();
	private readonly timer: ReturnType<typeof setInterval>;
	private voice: VoiceInput | null = null;
	private opening = false;
	private closed = false;
	private sequence = 0;
	private lastPacket = -Infinity;
	private ssrc?: number;
	private sent?: { from: number; to: number; at: number };
	private live = false;
	private bound = false;

	constructor(private readonly opts: ReceiverOptions) {
		this.source = opts.source;
		this.assembler = new PcmAssembler(opts.source, (frame, timestamp, jumped) => this.send(frame, timestamp, jumped));
		this.socket = createSocket({ type: "udp4", reuseAddr: true });
		this.socket.on("error", (error) => {
			this.opts.log(`cannot receive on UDP ${this.source.port} (${error.message})`);
			this.close();
		});
		this.socket.on("message", (packet, from) => this.receive(packet, from.address));
		// Dante sends every stream to the same port, and Linux and macOS hand a
		// socket all groups that anyone on this machine has joined. Bound to its
		// group it gets only that one. Windows cannot bind to a group and does not
		// need to: there a socket gets the groups it has joined itself.
		const group = isMulticast(this.source.address) && process.platform !== "win32" ? this.source.address : undefined;
		this.socket.bind(this.source.port, group, () => {
			this.bound = true;
			try {
				// A thousand packets a second; the core must not lose any while it is busy elsewhere.
				this.socket.setRecvBufferSize(1 << 20);
			} catch {
				// The system allows less: then its own size it is.
			}
			this.join();
			void this.open();
		});
		this.timer = setInterval(() => {
			this.join();
			this.watch();
			if (!this.voice || this.voice.closed) void this.open();
		}, 500);
		this.timer.unref();
	}

	get status(): { receiving: boolean; lostMs: number } {
		return { receiving: performance.now() - this.lastPacket < LIVE_MS, lostMs: Math.round(this.assembler.lost / 48) };
	}

	private join(): void {
		if (!this.bound || !isMulticast(this.source.address)) return;
		const interfaces = this.opts.interfaces();
		for (const address of this.joined) if (!interfaces.includes(address)) this.joined.delete(address);
		for (const address of interfaces) {
			if (this.joined.has(address)) continue;
			try {
				if (this.source.source) this.socket.addSourceSpecificMembership(this.source.source, this.source.address, address);
				else this.socket.addMembership(this.source.address, address);
				this.joined.add(address);
			} catch {
				// This interface has no multicast.
			}
		}
	}

	private watch(): void {
		const live = this.status.receiving;
		if (live === this.live) return;
		this.live = live;
		this.opts.log(live ? `receiving ${this.source.name}` : `nothing arrives from ${this.source.name} any more`);
	}

	/** Opens the router side, again after the media engine was restarted. */
	private async open(): Promise<void> {
		if (this.opening || this.closed) return;
		this.opening = true;
		try {
			const voice = await this.opts.openVoice();
			if (!this.closed) this.voice = voice;
		} catch (error) {
			this.opts.log(`no way into the router (${error instanceof Error ? error.message : String(error)})`);
		} finally {
			this.opening = false;
		}
	}

	private receive(packet: Buffer, from: string): void {
		if (this.closed || (this.source.source && from !== this.source.source)) return;
		if (packet.length < 12) return;
		// Another sender on the same address: not while the first one is there.
		const ssrc = packet.readUInt32BE(8);
		if (ssrc !== this.ssrc && this.status.receiving) return;
		if (!this.assembler.push(packet)) return;
		this.ssrc = ssrc;
		this.lastPacket = performance.now();
	}

	/**
	 * The sender's timestamp, moved to where the listeners are: a device that
	 * was restarted counts from somewhere else, and a jump back would make every
	 * later packet look late to them.
	 */
	private clock(timestamp: number, jumped: boolean): number {
		const now = performance.now();
		if (this.sent) {
			let step = (timestamp - this.sent.from) | 0;
			// A pause in the stream moves its timestamps as far as the clock on the wall.
			const passed = (now - this.sent.at) * 48;
			if (jumped && Math.abs(step - passed) > RATE / 2) step = Math.max(FRAME, Math.round(passed));
			this.sent = { from: timestamp, to: (this.sent.to + step) >>> 0, at: now };
		} else {
			this.sent = { from: timestamp, to: timestamp, at: now };
		}
		return this.sent.to;
	}

	private send(frame: Buffer, timestamp: number, jumped: boolean): void {
		// Encoded in any case: the encoder's state has to follow the sound.
		const payload = this.encoder.encode(frame);
		const voice = this.voice;
		if (!voice || voice.closed) return;
		const header = Buffer.alloc(12);
		header[0] = 0x80;
		header[1] = voice.payloadType;
		header.writeUInt16BE(this.sequence, 2);
		header.writeUInt32BE(this.clock(timestamp, jumped), 4);
		header.writeUInt32BE(voice.ssrc, 8);
		this.sequence = (this.sequence + 1) & 0xffff;
		voice.send(Buffer.concat([header, payload]));
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		clearInterval(this.timer);
		try {
			this.socket.close();
		} catch {
			// Already closed by an error.
		}
		this.encoder.close();
	}
}
