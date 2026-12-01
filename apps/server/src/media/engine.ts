// Media engine: Opus over WebRTC through a mediasoup router.
//
// ORIGIN. The media pattern follows talktome (github.com/thepoison606/talktome,
// Apache-2.0, Daniel Jocher): one router, one "warm" audio producer per station
// that is created paused and resumed while the station talks, and a server that
// tells the listeners which producer to consume. This file is written from
// scratch in TypeScript; no talktome source is copied. See vendor/talktome/NOTICE.
//
// WHAT IS DIFFERENT HERE.
//   * The engine knows nothing about channels, roles or the matrix. It asks
//     `talkOf(deviceId)` and gets the recipients from `routing.ts`.
//   * `consume` is refused unless the asking station is a recipient right now.
//     Knowing a producer id is not enough to listen in.
//   * A consumer that is no longer entitled is closed BEFORE the producer is
//     resumed, so leaving a channel cuts the audio on the server side.
//
// mediasoup is an optional dependency, like Vosk. Without it the core keeps
// its PCM-over-WebSocket path; `startMediaEngine` then reports why.
import type { types as ms } from "mediasoup";
import type { MediaStatus, ServerMessage } from "@broadcast/shared";
import type { ActiveTalk } from "./routing.js";

export type { MediaStatus };

export type MediaNotification = Extract<ServerMessage, { type: "media_producer" | "media_producer_closed" }>;

export interface MediaEngineOptions {
	/** Local addresses the single WebRTC port is bound to (UDP and TCP). */
	listenIps: string[];
	/** Only for NAT: bind 0.0.0.0 and announce this address instead. */
	announcedAddress?: string;
	port: number;
	/** What the device is sending right now and who may hear it. */
	talkOf(deviceId: string): ActiveTalk | null;
	notify(deviceId: string, message: MediaNotification): void;
	/** The core listens in on a talking station (transcription, PCM fallback). */
	tap?: {
		wanted(deviceId: string): boolean;
		onRtp(deviceId: string, packet: Buffer): void;
		onEnd(deviceId: string): void;
	};
	log?(text: string): void;
}

interface Peer {
	send?: ms.WebRtcTransport;
	recv?: ms.WebRtcTransport;
	producer?: ms.Producer;
	/** producerId -> consumer */
	consumers: Map<string, ms.Consumer>;
}

const AUDIO_CODEC = {
	kind: "audio",
	mimeType: "audio/opus",
	clockRate: 48000,
	channels: 2,
	parameters: { useinbandfec: 1 },
} as const;

export class MediaError extends Error {}

export class MediaEngine {
	private readonly peers = new Map<string, Peer>();
	/** producerId -> recipient deviceId -> channelId it was announced with */
	private readonly announced = new Map<string, Map<string, string>>();
	/** producerId -> the core's own consumer */
	private readonly taps = new Map<string, ms.Consumer>();
	private direct?: ms.DirectTransport;
	private queue: Promise<unknown> = Promise.resolve();
	private closed = false;

	constructor(
		private readonly worker: ms.Worker,
		private readonly router: ms.Router,
		private readonly webRtcServer: ms.WebRtcServer,
		private readonly opts: MediaEngineOptions,
	) {}

	/** One operation at a time: requests and sync share the producer and consumer maps. */
	private run<T>(fn: () => Promise<T>): Promise<T> {
		const next = this.queue.then(fn, fn);
		this.queue = next.catch(() => undefined);
		return next;
	}

	private peer(deviceId: string): Peer {
		let peer = this.peers.get(deviceId);
		if (!peer) {
			peer = { consumers: new Map() };
			this.peers.set(deviceId, peer);
		}
		return peer;
	}

	private ownerOf(producerId: string): string | undefined {
		for (const [deviceId, peer] of this.peers) {
			if (peer.producer?.id === producerId) return deviceId;
		}
		return undefined;
	}

	request(deviceId: string, method: string, data: any): Promise<unknown> {
		return this.run(async () => {
			if (this.closed) throw new MediaError("Media engine is closed");
			switch (method) {
				case "capabilities":
					return this.router.rtpCapabilities;
				case "create_transport":
					return this.createTransport(deviceId, data?.direction);
				case "connect_transport":
					return this.connectTransport(deviceId, data);
				case "produce":
					return this.produce(deviceId, data);
				case "consume":
					return this.consume(deviceId, data);
				case "resume_consumer":
					return this.resumeConsumer(deviceId, data);
				default:
					throw new MediaError(`Unknown media method: ${String(method)}`);
			}
		});
	}

	private async createTransport(deviceId: string, direction: unknown) {
		if (direction !== "send" && direction !== "recv") throw new MediaError("direction must be send or recv");
		const peer = this.peer(deviceId);
		const transport = await this.router.createWebRtcTransport({
			webRtcServer: this.webRtcServer,
			enableUdp: true,
			enableTcp: true,
			preferUdp: true,
		});
		peer[direction]?.close();
		peer[direction] = transport;
		if (direction === "recv") {
			// A new receive transport has no consumers: announce again what it may hear.
			peer.consumers.clear();
			for (const recipients of this.announced.values()) recipients.delete(deviceId);
			await this.syncNow();
		}
		return {
			id: transport.id,
			iceParameters: transport.iceParameters,
			iceCandidates: transport.iceCandidates,
			dtlsParameters: transport.dtlsParameters,
		};
	}

	private transportById(deviceId: string, transportId: unknown): ms.WebRtcTransport {
		const peer = this.peers.get(deviceId);
		const transport = [peer?.send, peer?.recv].find((item) => item && item.id === transportId);
		if (!transport) throw new MediaError("Transport not found");
		return transport;
	}

	private async connectTransport(deviceId: string, data: any) {
		await this.transportById(deviceId, data?.transportId).connect({ dtlsParameters: data?.dtlsParameters });
		return {};
	}

	private async produce(deviceId: string, data: any) {
		const peer = this.peers.get(deviceId);
		if (!peer?.send) throw new MediaError("Send transport not ready");
		if (data?.kind !== "audio") throw new MediaError("Only audio can be produced here");
		this.dropProducer(deviceId);
		// Created paused: nothing is forwarded until the station talks.
		const producer = await peer.send.produce({ kind: "audio", rtpParameters: data.rtpParameters, paused: true });
		peer.producer = producer;
		this.announced.set(producer.id, new Map());
		producer.on("transportclose", () => this.forgetProducer(deviceId, producer));
		await this.syncNow();
		return { id: producer.id };
	}

	private async consume(deviceId: string, data: any) {
		const producerId = String(data?.producerId ?? "");
		const owner = this.ownerOf(producerId);
		if (!owner) throw new MediaError("Producer not found");
		if (!this.opts.talkOf(owner)?.recipients.includes(deviceId)) {
			throw new MediaError("Not allowed to hear this station");
		}
		const peer = this.peers.get(deviceId);
		if (!peer?.recv) throw new MediaError("Receive transport not ready");
		if (!this.router.canConsume({ producerId, rtpCapabilities: data?.rtpCapabilities })) {
			throw new MediaError("Cannot consume with these capabilities");
		}
		peer.consumers.get(producerId)?.close();
		const consumer = await peer.recv.consume({ producerId, rtpCapabilities: data.rtpCapabilities, paused: true });
		peer.consumers.set(producerId, consumer);
		const forget = () => {
			if (peer.consumers.get(producerId) === consumer) peer.consumers.delete(producerId);
		};
		consumer.on("transportclose", forget);
		consumer.on("producerclose", forget);
		return { id: consumer.id, producerId, kind: consumer.kind, rtpParameters: consumer.rtpParameters };
	}

	private async resumeConsumer(deviceId: string, data: any) {
		const peer = this.peers.get(deviceId);
		const consumer = [...(peer?.consumers.values() ?? [])].find((item) => item.id === data?.consumerId);
		if (!consumer) throw new MediaError("Consumer not found");
		await consumer.resume();
		return {};
	}

	private forgetProducer(deviceId: string, producer: ms.Producer): void {
		const peer = this.peers.get(deviceId);
		if (peer?.producer === producer) peer.producer = undefined;
		const recipients = this.announced.get(producer.id);
		this.announced.delete(producer.id);
		this.untap(deviceId, producer.id);
		for (const recipientId of recipients?.keys() ?? []) {
			this.peers.get(recipientId)?.consumers.delete(producer.id);
			this.opts.notify(recipientId, { type: "media_producer_closed", payload: { producerId: producer.id } });
		}
	}

	private dropProducer(deviceId: string): void {
		const producer = this.peers.get(deviceId)?.producer;
		if (!producer) return;
		producer.close();
		this.forgetProducer(deviceId, producer);
	}

	/** Bring producers and consumers in line with who talks to whom. Call after every state change. */
	sync(): Promise<void> {
		if (this.closed) return Promise.resolve();
		return this.run(() => this.syncNow()).catch((error) => {
			this.opts.log?.(`Media sync failed: ${error instanceof Error ? error.message : String(error)}`);
		});
	}

	private async syncNow(): Promise<void> {
		for (const [deviceId, peer] of this.peers) {
			const producer = peer.producer;
			if (!producer || producer.closed) continue;
			const talk = this.opts.talkOf(deviceId);
			if (!talk) {
				// Silent. Consumers stay: nothing flows while the producer is paused,
				// and the next talk to the same listeners starts without a round trip.
				if (!producer.paused) await producer.pause();
				this.untap(deviceId, producer.id);
				continue;
			}
			if (this.opts.tap?.wanted(deviceId)) await this.tap(deviceId, producer);
			else this.untap(deviceId, producer.id);
			const recipients = this.announced.get(producer.id) ?? new Map<string, string>();
			this.announced.set(producer.id, recipients);
			const wanted = new Set(talk.recipients);
			for (const recipientId of [...recipients.keys()]) {
				if (wanted.has(recipientId)) continue;
				recipients.delete(recipientId);
				const other = this.peers.get(recipientId);
				other?.consumers.get(producer.id)?.close();
				other?.consumers.delete(producer.id);
				this.opts.notify(recipientId, { type: "media_producer_closed", payload: { producerId: producer.id } });
			}
			for (const recipientId of wanted) {
				if (recipients.get(recipientId) === talk.channelId) continue;
				// Only stations that can receive are told; the others get it when
				// their receive transport appears.
				if (!this.peers.get(recipientId)?.recv) continue;
				recipients.set(recipientId, talk.channelId);
				this.opts.notify(recipientId, {
					type: "media_producer",
					payload: { producerId: producer.id, fromDeviceId: deviceId, channelId: talk.channelId, kind: "audio" },
				});
			}
			if (producer.paused) await producer.resume();
		}
	}

	private async tap(deviceId: string, producer: ms.Producer): Promise<void> {
		if (this.taps.has(producer.id)) return;
		this.direct ??= await this.router.createDirectTransport();
		const consumer = await this.direct.consume({ producerId: producer.id, rtpCapabilities: this.router.rtpCapabilities });
		this.taps.set(producer.id, consumer);
		consumer.on("rtp", (packet) => this.opts.tap?.onRtp(deviceId, packet));
	}

	private untap(deviceId: string, producerId: string): void {
		const consumer = this.taps.get(producerId);
		if (!consumer) return;
		this.taps.delete(producerId);
		consumer.close();
		this.opts.tap?.onEnd(deviceId);
	}

	removePeer(deviceId: string): Promise<void> {
		return this.run(async () => {
			const peer = this.peers.get(deviceId);
			if (!peer) return;
			this.dropProducer(deviceId);
			peer.send?.close();
			peer.recv?.close();
			this.peers.delete(deviceId);
			for (const recipients of this.announced.values()) recipients.delete(deviceId);
		});
	}

	/** For status and tests. */
	snapshot(): Array<{ deviceId: string; producing: boolean; paused: boolean; tapped: boolean; receiving: boolean; consuming: string[] }> {
		return [...this.peers].map(([deviceId, peer]) => ({
			deviceId,
			producing: Boolean(peer.producer),
			paused: peer.producer?.paused ?? true,
			tapped: Boolean(peer.producer && this.taps.has(peer.producer.id)),
			receiving: Boolean(peer.recv),
			consuming: [...peer.consumers.keys()],
		}));
	}

	/** Whether the station can receive over WebRTC. The others need the PCM fallback. */
	canReceive(deviceId: string): boolean {
		return Boolean(this.peers.get(deviceId)?.recv);
	}

	producerIdOf(deviceId: string): string | undefined {
		return this.peers.get(deviceId)?.producer?.id;
	}

	close(): void {
		this.closed = true;
		this.worker.close();
	}
}

function describe(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Starts mediasoup, or says why the core stays on PCM over WebSocket. Never throws. */
export async function startMediaEngine(
	opts: MediaEngineOptions,
): Promise<{ engine: MediaEngine | null; status: MediaStatus }> {
	let mediasoup: typeof import("mediasoup");
	try {
		mediasoup = await import("mediasoup");
	} catch (error) {
		return { engine: null, status: { engine: "ws-pcm", reason: `mediasoup is not installed (${describe(error)})` } };
	}
	let worker: ms.Worker | undefined;
	try {
		worker = await mediasoup.createWorker({ logLevel: "warn" });
		const addresses = opts.announcedAddress ? [opts.announcedAddress] : opts.listenIps;
		const listenInfos = (opts.announcedAddress ? ["0.0.0.0"] : opts.listenIps).flatMap((ip) =>
			(["udp", "tcp"] as const).map((protocol) => ({
				protocol,
				ip,
				port: opts.port,
				...(opts.announcedAddress ? { announcedAddress: opts.announcedAddress } : {}),
			})),
		);
		if (listenInfos.length === 0) throw new Error("no address to listen on");
		const webRtcServer = await worker.createWebRtcServer({ listenInfos });
		const router = await worker.createRouter({ mediaCodecs: [AUDIO_CODEC] });
		const engine = new MediaEngine(worker, router, webRtcServer, opts);
		worker.on("died", () => opts.log?.("mediasoup worker died — audio falls back to PCM over WebSocket after a restart"));
		return { engine, status: { engine: "mediasoup", port: opts.port, addresses } };
	} catch (error) {
		worker?.close();
		return { engine: null, status: { engine: "ws-pcm", reason: `mediasoup did not start (${describe(error)})` } };
	}
}
