// Compatibility layer: clients that speak the talktome protocol against this core.
//
// ORIGIN. The protocol is talktome's (github.com/thepoison606/talktome,
// Apache-2.0, Daniel Jocher): event names, payload shapes and the order of the
// handshake follow `headless-client/specification.md` §4–§6 and §8 of v1.6.9.
// This file is written from scratch; no talktome source is copied. See
// vendor/talktome/NOTICE.
//
// WHAT IT MAPS.
//   talktome user        -> IntercomUser, logged in with an access key
//   a registered client  -> a BeltpackDevice `tt-<userId>` of that user
//   conference           -> channel (partyline)
//   feed (listen only)   -> the Program channel
//   talk targets + resume-producer -> `set_talk` on one channel
//
// Every talk and every consume goes through the same rules as a native
// station: `handleMessage` checks the rights, the media engine checks who may
// hear whom. This layer only translates.
//
// NOT MAPPED: direct talk to a user, guest login, productions (there is one),
// camera tally, the remote panel, and the bridge's REST sessions.
import type { Express, Request } from "express";
import type { Server as HttpServer } from "node:http";
import { Server as IoServer, type Socket } from "socket.io";
import type { Channel, ClientMessage, CoreState, IntercomUser, ServerMessage } from "@broadcast/shared";
import { FEED_PEER_PREFIX, directTalkUserId } from "@broadcast/shared";
import type { MediaEngine } from "../media/engine.js";
import { ALL_CALL } from "../media/routing.js";
import { CompatStore, TokenStore, createFailureLimiter } from "./accessKeys.js";

/** The talktome release whose client protocol this layer follows. */
export const TALKTOME_PROTOCOL_VERSION = "1.6.9";
const PRODUCTION = { id: 1, name: "Default" };

export interface CompatHost {
	state(): CoreState;
	/** Runs a client message through the core's own handling, rights included. */
	dispatch(message: ClientMessage): void;
	engine(): MediaEngine | null;
	/** Media notifications for this device go to `fn` instead of a WebSocket. */
	setNotifier(deviceId: string, fn: ((message: ServerMessage) => void) | null): void;
	event(text: string): void;
}

type Ack = (result?: unknown) => void;
type Announcement = { producerId: string; fromDeviceId: string; channelId: string; kind: "audio" | "video" };

interface Panel {
	socket: Socket;
	userId: string;
	deviceId: string;
	transports: { send?: string; recv?: string };
	/** What the client holds or has locked, in its own order. */
	targets: Array<{ type: string; id: unknown }>;
	producing: boolean;
	/** consumerId -> producerId */
	consumers: Map<string, string>;
	/** producerId -> what the client was told */
	told: Map<string, Announcement>;
	targetsKey: string;
}

const deviceIdFor = (userId: string) => `tt-${userId}`;

/** Programme sound is a feed in talktome's terms: something to listen to, never to talk on. */
const isFeedChannel = (channel: Channel | undefined) => channel?.type === "program";

export function userTargets(state: CoreState, store: CompatStore, user: IntercomUser) {
	const talk = new Set(user.permissions.talkChannelIds);
	const listen = new Set(user.permissions.listenChannelIds);
	return Object.values(state.channels)
		.filter((channel) => talk.has(channel.id) || listen.has(channel.id))
		.map((channel, position) => ({
			targetType: isFeedChannel(channel) ? "feed" : "conference",
			targetId: store.idOf("channels", channel.id),
			name: channel.name,
			canTalk: !isFeedChannel(channel) && talk.has(channel.id),
			members: [],
			position,
		}));
}

function bearer(req: Request): string | undefined {
	const header = req.headers.authorization;
	if (typeof header === "string" && header.toLowerCase().startsWith("bearer ")) return header.slice(7).trim();
	const key = req.headers["x-api-key"];
	return typeof key === "string" ? key : undefined;
}

export function attachTalktomeCompat(app: Express, host: CompatHost, dataDir: string) {
	const store = new CompatStore(dataDir);
	const tokens = new TokenStore();
	const limiter = createFailureLimiter();
	/** socket.id -> panel */
	const panels = new Map<string, Panel>();

	const findUserByName = (name: unknown) => {
		const wanted = String(name ?? "").normalize("NFC").trim().toLowerCase();
		const matches = Object.values(host.state().users).filter((user) => user.name.normalize("NFC").trim().toLowerCase() === wanted);
		// Two users with the same name: neither can log in by name.
		return matches.length === 1 ? matches[0] : undefined;
	};

	// ── Access keys (the core's own API) ─────────────────────────────────────
	app.get("/api/access-keys", (_req, res) => {
		res.json({ ok: true, keys: store.keyHolders() });
	});
	app.post("/api/users/:id/access-key", async (req, res) => {
		if (!host.state().users[req.params.id]) {
			res.status(404).json({ ok: false, error: "User not found" });
			return;
		}
		tokens.revokeUser(req.params.id);
		const key = await store.issueKey(req.params.id);
		host.event(`Access key issued for ${host.state().users[req.params.id].name}`);
		res.status(201).json({ ok: true, key, note: "Shown once. The core keeps only a hash." });
	});
	app.delete("/api/users/:id/access-key", async (req, res) => {
		tokens.revokeUser(req.params.id);
		const removed = await store.revokeKey(req.params.id);
		for (const panel of [...panels.values()].filter((item) => item.userId === req.params.id)) {
			panel.socket.emit("session-kicked", { reason: "access-revoked", bySocketId: null });
			panel.socket.disconnect(true);
		}
		res.status(removed ? 200 : 404).json({ ok: removed });
	});

	// ── talktome REST ────────────────────────────────────────────────────────
	app.get("/login/options", (_req, res) => {
		res.json({ appVersion: TALKTOME_PROTOCOL_VERSION, server: "lz-broadcast-intercom", guestLogin: false, sso: false });
	});

	app.post("/api/v1/companion/auth/login", (req, res) => {
		const address = req.ip || req.socket.remoteAddress || "?";
		if (limiter.blocked(address)) {
			res.status(429).json({ error: "Too many failed logins. Try again in a minute." });
			return;
		}
		const user = findUserByName(req.body?.name);
		// Same answer for an unknown name, a user without a key and a wrong key.
		if (!user || !store.verifyKey(user.id, req.body?.password)) {
			limiter.failed(address);
			res.status(401).json({ error: "Invalid login" });
			return;
		}
		res.json({
			token: tokens.issue(user.id),
			expiresInMs: TokenStore.LIFETIME_MS,
			user: { id: store.idOf("users", user.id), name: user.name },
			productions: [PRODUCTION],
		});
	});

	/** The user behind the bearer token, if it is the one the path names. */
	const authorized = (req: Request): IntercomUser | undefined => {
		const userId = tokens.userOf(bearer(req));
		const user = userId ? host.state().users[userId] : undefined;
		return user && store.idOf("users", user.id) === Number(req.params.id) ? user : undefined;
	};

	app.get("/users/:id/targets", (req, res) => {
		const user = authorized(req);
		if (!user) {
			res.status(401).json({ error: "Not authorized" });
			return;
		}
		res.json(userTargets(host.state(), store, user));
	});

	app.get("/users/:id/productions", (req, res) => {
		if (!authorized(req)) {
			res.status(401).json({ error: "Not authorized" });
			return;
		}
		res.json([PRODUCTION]);
	});

	// ── Socket.IO ────────────────────────────────────────────────────────────
	// `destroyUpgrade: false`: the core's own `/ws` shares the HTTP server.
	const io = new IoServer({ serveClient: false, cors: { origin: true }, destroyUpgrade: false });

	const userList = () => {
		const state = host.state();
		const native = Object.values(state.devices)
			.filter((device) => device.userId && state.users[device.userId] && !device.id.startsWith("tt-"))
			.map((device) => ({
				socketId: device.id,
				userId: store.idOf("users", device.userId!),
				feedId: null,
				guestId: null,
				kind: "user",
				name: state.users[device.userId!].name,
			}));
		const own = [...panels.values()].map((panel) => ({
			socketId: panel.socket.id,
			userId: store.idOf("users", panel.userId),
			feedId: null,
			guestId: null,
			kind: "user",
			name: state.users[panel.userId]?.name ?? panel.userId,
		}));
		return [...own, ...native];
	};

	/** What a listener is told about a talker, in talktome's terms. */
	const describe = (a: Announcement) => {
		const state = host.state();
		const speaker = state.devices[a.fromDeviceId];
		const speakerUserId = speaker?.userId ? store.idOf("users", speaker.userId) : null;
		const channel = state.channels[a.channelId];
		let appData: Record<string, unknown>;
		if (a.fromDeviceId.startsWith(FEED_PEER_PREFIX) || isFeedChannel(channel)) {
			appData = { type: "feed", id: store.idOf("channels", a.channelId) };
		} else if (a.channelId === ALL_CALL || directTalkUserId(a.channelId) !== null) {
			// An all-call or a word to one person is no conference: direct talk.
			appData = { type: "user", id: speakerUserId };
		} else {
			appData = { type: "conference", id: store.idOf("channels", a.channelId) };
		}
		if (a.kind === "video") appData.mediaKind = "video";
		return { peerId: a.fromDeviceId, speakerUserId, producerId: a.producerId, kind: a.kind, appData };
	};

	const media = async (panel: Panel, method: string, data?: unknown) => {
		const engine = host.engine();
		if (!engine) throw new Error("Media engine is not running");
		return engine.request(panel.deviceId, method, data);
	};

	const answer = (ack: Ack | undefined, work: () => Promise<unknown> | unknown) => {
		Promise.resolve()
			.then(work)
			.then(
				(result) => ack?.(result ?? {}),
				(error) => ack?.({ error: error instanceof Error ? error.message : String(error) }),
			);
	};

	/** Which single channel the client's targets mean here. */
	const talkChannel = (panel: Panel): string | undefined => {
		const user = host.state().users[panel.userId];
		const channels = panel.targets
			.filter((target) => target.type === "conference")
			.map((target) => store.textIdOf("channels", target.id))
			.filter((id): id is string => Boolean(id && host.state().channels[id]));
		if (channels.length === 0) return undefined;
		const talkable = (user?.permissions.talkChannelIds ?? []).filter((id) => !isFeedChannel(host.state().channels[id]));
		// Every conference the user may talk on at once is what an all-call is.
		if (channels.length > 1 && user?.permissions.canAllCall && talkable.every((id) => channels.includes(id))) return ALL_CALL;
		// Otherwise the key pressed last wins: a station talks on one channel.
		return channels[channels.length - 1];
	};

	const applyTalk = (panel: Panel) => {
		const device = host.state().devices[panel.deviceId];
		const wanted = panel.producing ? talkChannel(panel) : undefined;
		const current = device?.talkChannelId;
		if (current && current !== wanted) {
			host.dispatch({ type: "set_talk", payload: { id: panel.deviceId, channelId: current, active: false } });
		}
		if (wanted && current !== wanted) {
			host.dispatch({ type: "set_talk", payload: { id: panel.deviceId, channelId: wanted, active: true } });
		}
	};

	const leave = (panel: Panel) => {
		if (panels.get(panel.socket.id) !== panel) return;
		panels.delete(panel.socket.id);
		panel.producing = false;
		applyTalk(panel);
		host.setNotifier(panel.deviceId, null);
		void host.engine()?.removePeer(panel.deviceId);
		io.emit("user-list", userList());
	};

	io.on("connection", (socket) => {
		const handshake = socket.handshake;
		const header = handshake.headers.authorization;
		const token =
			handshake.auth?.token ??
			handshake.auth?.apiKey ??
			(typeof header === "string" && header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : undefined) ??
			handshake.headers["x-api-key"];
		const panelOf = () => panels.get(socket.id);
		/** Runs only for a registered client; everything else gets an error ack. */
		const registered = (ack: Ack | undefined, work: (panel: Panel) => Promise<unknown> | unknown) =>
			answer(ack, () => {
				const panel = panelOf();
				if (!panel) throw new Error("Peer not registered");
				return work(panel);
			});

		socket.on("register-user", (payload: any = {}, ack?: Ack) => {
			const state = host.state();
			const userId = tokens.userOf(token);
			const user = userId ? state.users[userId] : undefined;
			if (!user || payload.kind === "feed" || payload.kind === "guest" || store.idOf("users", user.id) !== Number(payload.id)) {
				ack?.({ error: "Authenticated identity does not match registration" });
				return;
			}
			const existing = [...panels.values()].find((panel) => panel.userId === user.id && panel.socket.id !== socket.id);
			if (existing) {
				if (!payload.force) {
					ack?.({ conflict: true, existing: { socketId: existing.socket.id, name: user.name } });
					return;
				}
				existing.socket.emit("session-kicked", { reason: "duplicate-login", bySocketId: socket.id });
				leave(existing);
				existing.socket.disconnect(true);
			}
			const deviceId = deviceIdFor(user.id);
			const panel: Panel = { socket, userId: user.id, deviceId, transports: {}, targets: [], producing: false, consumers: new Map(), told: new Map(), targetsKey: "" };
			panels.set(socket.id, panel);
			host.setNotifier(deviceId, (message) => {
				if (message.type === "media_producer") {
					panel.told.set(message.payload.producerId, message.payload);
					socket.emit("new-producer", describe(message.payload));
				} else if (message.type === "media_producer_closed") {
					const known = panel.told.get(message.payload.producerId);
					panel.told.delete(message.payload.producerId);
					for (const [consumerId, producerId] of panel.consumers) {
						if (producerId !== message.payload.producerId) continue;
						panel.consumers.delete(consumerId);
						socket.emit("consumer-closed", { consumerId });
					}
					if (known) socket.emit("producer-closed", describe(known));
				}
			});
			const label = payload.clientType === "headless" ? `${user.name} (panel)` : `${user.name} (talktome)`;
			host.dispatch({
				type: "register_device",
				payload: { id: deviceId, label, transport: "ethernet", role: "deskstation", userId: user.id, channelIds: user.permissions.talkChannelIds },
			});
			// A talktome panel hears every target it is assigned; muting is local.
			host.dispatch({ type: "set_listen", payload: { id: deviceId, channelIds: user.permissions.listenChannelIds } });
			panel.targetsKey = JSON.stringify(userTargets(host.state(), store, user));
			host.event(`${label} registered over the talktome protocol`);
			ack?.({ ok: true, productionId: PRODUCTION.id, productions: [PRODUCTION], targetAudioStates: [], userAudioSettings: null });
			io.emit("user-list", userList());
		});

		socket.on("get-router-rtp-capabilities", (ack?: Ack) => registered(ack, (panel) => media(panel, "capabilities")));

		for (const direction of ["send", "recv"] as const) {
			socket.on(`create-${direction}-transport`, (_: unknown, ack?: Ack) =>
				registered(ack, async (panel) => {
					const transport = (await media(panel, "create_transport", { direction })) as { id: string };
					panel.transports[direction] = transport.id;
					if (direction === "recv") panel.consumers.clear();
					return { ...transport, iceServers: [], iceTransportPolicy: "all" };
				}),
			);
			socket.on(`connect-${direction}-transport`, (payload: any, ack?: Ack) =>
				registered(ack, (panel) => media(panel, "connect_transport", { transportId: panel.transports[direction], dtlsParameters: payload?.dtlsParameters })),
			);
		}

		socket.on("produce", (payload: any, ack?: Ack) =>
			registered(ack, (panel) => media(panel, "produce", { kind: payload?.kind, rtpParameters: payload?.rtpParameters })),
		);
		// The client's producer is "warm": resume means talk, pause means silence.
		// Whether anything is forwarded is the core's decision, from the talk state.
		socket.on("resume-producer", (_: unknown, ack?: Ack) =>
			registered(ack, (panel) => {
				panel.producing = true;
				applyTalk(panel);
			}),
		);
		socket.on("pause-producer", (_: unknown, ack?: Ack) =>
			registered(ack, (panel) => {
				panel.producing = false;
				applyTalk(panel);
			}),
		);
		socket.on("producer-close", (_: unknown, ack?: Ack) =>
			registered(ack, async (panel) => {
				panel.producing = false;
				applyTalk(panel);
				await media(panel, "close_producer");
			}),
		);
		socket.on("talk-targets-updated", (payload: any) => {
			const panel = panelOf();
			if (!panel) return;
			panel.targets = Array.isArray(payload?.targets) ? payload.targets.filter((item: any) => item && typeof item.type === "string") : [];
			applyTalk(panel);
		});

		socket.on("consume", (payload: any, ack?: Ack) =>
			registered(ack, async (panel) => {
				const consumer = (await media(panel, "consume", { producerId: payload?.producerId, rtpCapabilities: payload?.rtpCapabilities })) as {
					id: string;
					producerId: string;
				};
				panel.consumers.set(consumer.id, consumer.producerId);
				return consumer;
			}),
		);
		socket.on("resume-consumer", (payload: any, ack?: Ack) => registered(ack, (panel) => media(panel, "resume_consumer", { consumerId: payload?.consumerId })));
		socket.on("close-consumer", (payload: any, ack?: Ack) =>
			registered(ack, async (panel) => {
				const producerId = panel.consumers.get(payload?.consumerId);
				panel.consumers.delete(payload?.consumerId);
				if (producerId) await media(panel, "close_consumer", { producerId });
			}),
		);
		socket.on("request-active-producers", (ack?: Ack) =>
			registered(ack, (panel) => (host.engine()?.announcedTo(panel.deviceId) ?? []).map(describe)),
		);

		socket.on("connection-health", (ack?: Ack) => ack?.(true));
		socket.on("set-active-production", (_: unknown, ack?: Ack) => ack?.({}));
		socket.on("user-audio-settings-update", (payload: any, ack?: Ack) => ack?.({ ok: true, settings: payload?.settings ?? null }));
		socket.on("user-logout", () => {
			const panel = panelOf();
			if (panel) leave(panel);
		});
		socket.on("disconnect", () => {
			const panel = panelOf();
			if (panel) leave(panel);
		});
	});

	return {
		/** Socket.IO answers on `/socket.io` of this server; the core's own `/ws` stays untouched. */
		attach(server: HttpServer): void {
			io.attach(server);
		},
		/**
		 * The media engine is a new one, the clients' transports went with the old. They
		 * know no message for that, but they set everything up anew after a
		 * lost connection — so theirs is cut, not ended (a client that is
		 * disconnected by the server does not come back by itself).
		 */
		reconnectPanels(): void {
			for (const panel of panels.values()) panel.socket.conn.close();
		},
		/** Call after every state change: clients reload their keys when their targets changed. */
		stateChanged(): void {
			const state = host.state();
			for (const panel of panels.values()) {
				const user = state.users[panel.userId];
				if (!user) {
					panel.socket.emit("session-kicked", { reason: "user-removed", bySocketId: null });
					panel.socket.disconnect(true);
					continue;
				}
				const key = JSON.stringify(userTargets(state, store, user));
				if (key === panel.targetsKey) continue;
				panel.targetsKey = key;
				host.dispatch({ type: "set_listen", payload: { id: panel.deviceId, channelIds: user.permissions.listenChannelIds } });
				panel.socket.emit("user-targets-updated");
			}
		},
		close(): void {
			io.close();
		},
		store,
	};
}
