// Which AES67 streams there are: devices announce them over SAP (RFC 2974),
// Dante devices in AES67 mode too. This only listens.
import { createSocket, type Socket } from "node:dgram";
import { inflateSync } from "node:zlib";
import type { Aes67Stream } from "@broadcast/shared";
import { SDP_MAX_BYTES, parseSdp } from "./sdp.js";

export const SAP_PORT = 9875;
/** The administrative scope AES67 devices use, and the global one. */
export const SAP_GROUPS = ["239.255.255.255", "224.2.127.254"];
/** RFC 2974, section 4: a session is gone after an hour without a word. */
const SAP_TIMEOUT_MS = 60 * 60 * 1000;
const MAX_SESSIONS = 500;

export interface SapMessage {
	deleted: boolean;
	/** Sender and hash: the pair that names an announcement. */
	key: string;
	payload: string;
}

export function parseSap(packet: Buffer): SapMessage | null {
	if (packet.length < 8) return null;
	const flags = packet[0];
	// Version 1; an encrypted announcement is of no use.
	if (flags >> 5 !== 1 || flags & 0x02) return null;
	const origin = flags & 0x10 ? 16 : 4;
	let offset = 4 + origin + packet[1] * 4;
	if (offset > packet.length) return null;
	const key = packet.subarray(2, 4 + origin).toString("hex");
	let body = packet.subarray(offset);
	if (flags & 0x01) {
		try {
			body = inflateSync(body, { maxOutputLength: SDP_MAX_BYTES });
		} catch {
			return null;
		}
	}
	// The payload type is optional; SDP itself starts with "v=0".
	if (body.subarray(0, 3).toString("latin1") !== "v=0") {
		const end = body.indexOf(0);
		if (end >= 0) {
			if (body.subarray(0, end).toString("latin1").toLowerCase() !== "application/sdp") return null;
			offset = end + 1;
			body = body.subarray(offset);
		}
	}
	return { deleted: Boolean(flags & 0x04), key, payload: body.toString("utf8") };
}

interface Session {
	stream: Aes67Stream;
	lastSeen: number;
}

export interface SapOptions {
	/** Local addresses to listen on. */
	interfaces(): string[];
	/** A stream is there, has changed, or is announced again. */
	announced?(stream: Aes67Stream): void;
	log?(text: string): void;
	port?: number;
}

export class SapListener {
	private readonly sessions = new Map<string, Session>();
	private readonly joined = new Set<string>();
	private socket?: Socket;
	private timer?: ReturnType<typeof setInterval>;

	constructor(private readonly opts: SapOptions) {}

	start(): void {
		const socket = createSocket({ type: "udp4", reuseAddr: true });
		this.socket = socket;
		socket.on("error", (error) => {
			this.opts.log?.(`AES67: cannot listen for streams (${error.message})`);
			this.stop();
		});
		socket.on("message", (packet) => this.handle(packet));
		socket.bind(this.opts.port ?? SAP_PORT, () => {
			this.join();
			// A network cable plugged in later brings a new address.
			this.timer = setInterval(() => this.join(), 30_000);
			this.timer.unref();
		});
	}

	private join(): void {
		const interfaces = this.opts.interfaces();
		for (const key of this.joined) if (!interfaces.includes(key.split(" ")[1])) this.joined.delete(key);
		for (const address of interfaces) {
			for (const group of SAP_GROUPS) {
				const key = `${group} ${address}`;
				if (this.joined.has(key)) continue;
				try {
					this.socket?.addMembership(group, address);
					this.joined.add(key);
				} catch {
					// This interface has no multicast (a VPN, a cable just pulled).
				}
			}
		}
	}

	handle(packet: Buffer, now = Date.now()): void {
		const message = parseSap(packet);
		if (!message) return;
		if (message.deleted) {
			this.sessions.delete(message.key);
			return;
		}
		const stream = parseSdp(message.payload);
		// Video, ancillary data, 96 kHz: nothing this core could play.
		if (typeof stream === "string") return;
		this.prune(now);
		if (!this.sessions.has(message.key) && this.sessions.size >= MAX_SESSIONS) return;
		// A changed description comes with a new hash: the old one is history.
		for (const [key, session] of this.sessions) if (session.stream.id === stream.id && key !== message.key) this.sessions.delete(key);
		this.sessions.set(message.key, { stream, lastSeen: now });
		this.opts.announced?.(stream);
	}

	private prune(now: number): void {
		for (const [key, session] of this.sessions) if (now - session.lastSeen > SAP_TIMEOUT_MS) this.sessions.delete(key);
	}

	list(now = Date.now()): Aes67Stream[] {
		this.prune(now);
		return [...this.sessions.values()].map((session) => session.stream).sort((a, b) => a.name.localeCompare(b.name));
	}

	stop(): void {
		clearInterval(this.timer);
		this.joined.clear();
		try {
			this.socket?.close();
		} catch {
			// Never bound.
		}
		this.socket = undefined;
	}
}
