// The programme feeds that play an AES67 stream: which ones there are, and that
// they follow when a device announces its stream at another address.
import { isIPv4 } from "node:net";
import type { Aes67Source, Aes67Stream, ProgramFeed } from "@broadcast/shared";
import type { VoiceInput } from "../media/engine.js";
import { Aes67Receiver } from "./receiver.js";
import { SapListener } from "./sap.js";

const isChannel = (value: unknown, channels: number) => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= channels;

/** The stream with the two channels to play; unset, the first two of it (a mono stream on both sides). */
export function chooseChannels(stream: Aes67Stream, left: unknown = 1, right: unknown = Math.min(2, stream.channels)): Aes67Source | string {
	if (!isChannel(left, stream.channels) || !isChannel(right, stream.channels)) return `left and right must be channels of the stream (1 to ${stream.channels})`;
	return { ...stream, left: left as number, right: right as number };
}

/** A show file may come from anywhere; the receiver relies on these. */
export function isAes67Source(value: unknown): value is Aes67Source {
	const source = value as Aes67Source | null;
	return (
		typeof source === "object" &&
		source !== null &&
		typeof source.id === "string" &&
		typeof source.name === "string" &&
		isIPv4(source.address) &&
		(source.source === undefined || isIPv4(source.source)) &&
		Number.isInteger(source.port) && source.port >= 1 && source.port <= 65535 &&
		Number.isInteger(source.payloadType) && source.payloadType >= 0 && source.payloadType <= 127 &&
		(source.encoding === "L16" || source.encoding === "L24") &&
		isChannel(source.channels, 64) &&
		isChannel(source.left, source.channels) &&
		isChannel(source.right, source.channels)
	);
}

export interface Aes67Options {
	feeds(): Record<string, ProgramFeed>;
	/** Local addresses to receive on. */
	interfaces(): string[];
	openVoice(feedId: string): Promise<VoiceInput | null>;
	/** The feed's place in the media router is no longer needed. */
	closeVoice(feedId: string): void;
	/** A stream was moved by its device, and the feed with it. */
	moved(feed: ProgramFeed): void;
	log(text: string): void;
	sapPort?: number;
}

export class Aes67Feeds {
	private readonly receivers = new Map<string, Aes67Receiver>();
	/** Sources that cannot be received, so that it is said once and not with every state change. */
	private readonly refused = new Map<string, string>();
	private readonly sap: SapListener;

	constructor(private readonly opts: Aes67Options) {
		this.sap = new SapListener({
			interfaces: opts.interfaces,
			port: opts.sapPort,
			log: opts.log,
			announced: (stream) => this.follow(stream),
		});
		this.sap.start();
		this.sync();
	}

	streams(): Aes67Stream[] {
		return this.sap.list();
	}

	status(feedId: string): { receiving: boolean; lostMs: number } {
		return this.receivers.get(feedId)?.status ?? { receiving: false, lostMs: 0 };
	}

	/** Brings the receivers in line with the feeds. Cheap: it runs with every state change. */
	sync(): void {
		const feeds = this.opts.feeds();
		for (const [feedId, receiver] of this.receivers) {
			if (feeds[feedId]?.aes67 === receiver.source) continue;
			receiver.close();
			this.receivers.delete(feedId);
			this.opts.closeVoice(feedId);
		}
		for (const feedId of this.refused.keys()) if (!feeds[feedId]?.aes67) this.refused.delete(feedId);
		for (const feed of Object.values(feeds)) {
			if (!feed.aes67 || this.receivers.has(feed.id)) continue;
			const wanted = JSON.stringify(feed.aes67);
			if (this.refused.get(feed.id) === wanted) continue;
			try {
				if (!isAes67Source(feed.aes67)) throw new Error("the stored stream is not usable, choose it again");
				this.refused.delete(feed.id);
				this.receivers.set(
					feed.id,
					new Aes67Receiver({
						source: feed.aes67,
						interfaces: this.opts.interfaces,
						openVoice: () => this.opts.openVoice(feed.id),
						log: (text) => this.opts.log(`Feed ${feed.name}: ${text}`),
					}),
				);
			} catch (error) {
				this.refused.set(feed.id, wanted);
				this.opts.log(`Feed ${feed.name}: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
	}

	private follow(stream: Aes67Stream): void {
		for (const feed of Object.values(this.opts.feeds())) {
			const { aes67 } = feed;
			if (!aes67 || aes67.id !== stream.id) continue;
			// Fewer channels than before: the nearest there is.
			const next: Aes67Source = { ...stream, left: Math.min(aes67.left, stream.channels), right: Math.min(aes67.right, stream.channels) };
			const same = (Object.keys({ ...aes67, ...next }) as Array<keyof Aes67Source>).every((key) => aes67[key] === next[key]);
			if (same) continue;
			feed.aes67 = next;
			this.sync();
			this.opts.moved(feed);
		}
	}

	close(): void {
		this.sap.stop();
		for (const receiver of this.receivers.values()) receiver.close();
		this.receivers.clear();
	}
}
