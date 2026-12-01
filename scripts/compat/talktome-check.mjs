/**
 * A client that speaks the talktome protocol against a running core.
 *
 * Plays the part of the headless panel as its specification describes it
 * (talktome v1.6.9, headless-client/specification.md §4–§6, §8): log in with an
 * access key, register over Socket.IO, set up media, talk, be talked to.
 * It is NOT the real client — that one needs Linux and ALSA.
 *
 * Usage (core running, as for the smoke test):
 *   npm run test:compat             (BASE=http://host:port)
 */
import "../lib/admin-session.mjs";
import { io } from "socket.io-client";
import WebSocket from "ws";

const BASE = process.env.BASE || "http://localhost:4001";
let pass = 0;
let fail = 0;
function check(name, cond, detail = "") {
	if (cond) pass += 1;
	else fail += 1;
	console.log(`  ${cond ? "✓" : "✗"}  ${name}${!cond && detail ? ` — ${detail}` : ""}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, fn, timeoutMs = 8000) {
	const end = Date.now() + timeoutMs;
	while (Date.now() < end) {
		const value = await fn();
		if (value) return value;
		await sleep(100);
	}
	throw new Error(`timed out waiting for ${what}`);
}
async function api(method, url, body, token) {
	const res = await fetch(BASE + url, {
		method,
		headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
		body: body ? JSON.stringify(body) : undefined,
	});
	return { status: res.status, json: await res.json().catch(() => null) };
}
const emit = (socket, event, ...args) =>
	new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(`no ack for ${event}`)), 5000);
		socket.emit(event, ...args, (result) => {
			clearTimeout(timer);
			resolve(result);
		});
	});
const once = (socket, event, timeoutMs = 5000) =>
	new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(`no ${event} event`)), timeoutMs);
		socket.once(event, (payload) => {
			clearTimeout(timer);
			resolve(payload ?? {});
		});
	});
const connect = (token) =>
	new Promise((resolve, reject) => {
		const socket = io(BASE, { auth: { token }, transports: ["websocket"], reconnection: false });
		socket.once("connect", () => resolve(socket));
		socket.once("connect_error", reject);
	});
const OPUS = {
	mid: "0",
	codecs: [{ mimeType: "audio/opus", payloadType: 111, clockRate: 48000, channels: 2, parameters: { useinbandfec: 1 } }],
	encodings: [{ ssrc: 2222 }],
	rtcp: { cname: "compat-check" },
};
const USER = "user-ttcheck";
const DEVICE = `tt-${USER}`;
const sockets = [];

try {
	const media = (await api("GET", "/api/media/status")).json;
	check("core runs the media engine", media?.engine === "mediasoup", JSON.stringify(media));
	if (media?.engine !== "mediasoup") throw new Error("nothing to test without the media engine");

	// ── Login: no default account, a key the admin generated ──
	const options = (await api("GET", "/login/options")).json;
	check("GET /login/options names the protocol version", options?.appVersion === "1.6.9" && options?.guestLogin === false);
	check("the default account of talktome does not exist here", (await api("POST", "/api/v1/companion/auth/login", { name: "admin", password: "talktom3" })).status === 401);
	await api("DELETE", `/api/users/${USER}`);
	await api("POST", "/api/users", { id: USER, name: "Compat Panel", role: "director" });
	check("a user without a key cannot log in", (await api("POST", "/api/v1/companion/auth/login", { name: "Compat Panel", password: "" })).status === 401);
	const issued = await api("POST", `/api/users/${USER}/access-key`);
	const key = issued.json?.key;
	check("POST access-key → 201 with a typeable key", issued.status === 201 && /^([a-z2-9]{5}-){4}[a-z2-9]{5}$/.test(key || ""), JSON.stringify(issued.json));
	const holders = await api("GET", "/api/access-keys");
	check("the key list names the user and no secret", holders.json?.keys?.some((k) => k.userId === USER) && !JSON.stringify(holders.json).includes(key));
	check("the key is not in the broadcast state", !JSON.stringify((await api("GET", "/api/state")).json).includes(key));
	check("a wrong key → 401", (await api("POST", "/api/v1/companion/auth/login", { name: "Compat Panel", password: `${key}x` })).status === 401);
	const login = await api("POST", "/api/v1/companion/auth/login", { name: "compat panel", password: key.toUpperCase() });
	const { token, user } = login.json ?? {};
	check("login by name (any case) → token and a numeric user id", login.status === 200 && typeof token === "string" && Number.isInteger(user?.id), JSON.stringify(login.json));
	check("the token lasts 12 hours", login.json?.expiresInMs === 12 * 60 * 60 * 1000);

	// ── Targets: the user's channels in order ──
	check("targets without a token → 401", (await api("GET", `/users/${user.id}/targets`)).status === 401);
	check("targets of another user → 401", (await api("GET", `/users/${user.id + 999}/targets`, null, token)).status === 401);
	const targets = (await api("GET", `/users/${user.id}/targets?includeMemberships=1`, null, token)).json;
	const state0 = (await api("GET", "/api/state")).json;
	const firstGroup = Object.values(state0.channels).find((c) => !c.id.startsWith("__sys_"));
	const conference = targets.find((t) => t.name === firstGroup.name && t.targetType === "conference");
	const programme = targets.find((t) => t.targetType === "feed");
	check("a partyline is a conference the user may talk on", conference?.canTalk === true && Number.isInteger(conference?.targetId), JSON.stringify(targets));
	check("the Program channel is a listen-only feed", programme?.canTalk === false && programme?.name === state0.channels.__sys_program__.name);
	check("productions: exactly one", (await api("GET", `/users/${user.id}/productions`, null, token)).json?.length === 1);

	// ── Registration over Socket.IO ──
	const stranger = await connect("not-a-token");
	sockets.push(stranger);
	const refused = await emit(stranger, "register-user", { id: user.id, name: "x", kind: "user" });
	check("register-user without a valid token is refused", /does not match/.test(refused?.error || ""), JSON.stringify(refused));
	check("an unregistered socket gets no media", /not registered/i.test((await emit(stranger, "get-router-rtp-capabilities"))?.error || ""));

	const first = await connect(token);
	sockets.push(first);
	check("register-user for another id is refused", Boolean((await emit(first, "register-user", { id: user.id + 1, name: "x", kind: "user" }))?.error));
	const registered = await emit(first, "register-user", { id: user.id, name: "Compat Panel", kind: "user", force: false, productionId: null, clientType: "headless" });
	check("register-user → ok with the one production", registered?.ok === true && registered?.productionId === 1 && Array.isArray(registered?.targetAudioStates), JSON.stringify(registered));
	const panel = (await api("GET", "/api/state")).json.devices[DEVICE];
	check("the panel is a station of that user", panel?.userId === USER && panel?.role === "deskstation", JSON.stringify(panel));
	check("it listens to everything the user may hear", panel.listenChannelIds.includes(firstGroup.id) && panel.listenChannelIds.includes("__sys_program__"));
	check("connection-health is answered", (await emit(first, "connection-health")) === true);

	// A second login of the same account: conflict, then takeover.
	const second = await connect(token);
	sockets.push(second);
	const conflict = await emit(second, "register-user", { id: user.id, name: "Compat Panel", kind: "user", force: false });
	check("a second session gets a conflict", conflict?.conflict === true && conflict?.existing?.socketId === first.id, JSON.stringify(conflict));
	const kicked = once(first, "session-kicked");
	const takeover = await emit(second, "register-user", { id: user.id, name: "Compat Panel", kind: "user", force: true });
	check("force takes over and the old session is kicked", takeover?.ok === true && (await kicked).reason === "duplicate-login");
	const client = second;

	// ── Media ──
	const caps = await emit(client, "get-router-rtp-capabilities");
	check("router capabilities offer Opus", caps?.codecs?.some((c) => c.mimeType === "audio/opus"));
	const send = await emit(client, "create-send-transport", null);
	check("send transport with ICE and DTLS parameters", Boolean(send?.id && send?.iceParameters && send?.dtlsParameters && Array.isArray(send?.iceServers)), JSON.stringify(send).slice(0, 200));
	const recv = await emit(client, "create-recv-transport", null);
	check("receive transport", Boolean(recv?.id) && recv.id !== send.id);
	const produced = await emit(client, "produce", { kind: "audio", rtpParameters: OPUS, appData: { type: "talk" } });
	check("produce → producer id", typeof produced?.id === "string", JSON.stringify(produced));
	const station = async (id) => ((await api("GET", "/api/media/status")).json?.stations ?? []).find((s) => s.deviceId === id);
	check("the warm producer forwards nothing", (await station(DEVICE))?.paused === true);

	// A native station on the same partyline.
	const ws = new WebSocket(BASE.replace(/^http/, "ws") + "/ws");
	await new Promise((resolve) => ws.on("open", resolve));
	const heard = [];
	const replies = new Map();
	ws.on("message", (raw) => {
		const message = JSON.parse(raw.toString());
		if (message.type === "media_producer") heard.push(message.payload);
		if (message.type === "media_response") replies.get(message.payload.requestId)?.(message.payload);
	});
	const ask = (requestId, method, data) =>
		new Promise((resolve) => {
			replies.set(requestId, resolve);
			ws.send(JSON.stringify({ type: "media_request", payload: { requestId, method, data } }));
		});
	ws.send(JSON.stringify({ type: "register_device", payload: { id: "web-ttcheck", label: "Native", transport: "wifi", channelIds: [firstGroup.id] } }));
	ws.send(JSON.stringify({ type: "set_listen", payload: { id: "web-ttcheck", channelIds: [firstGroup.id] } }));
	await ask("n1", "create_transport", { direction: "recv" });
	await ask("n2", "create_transport", { direction: "send" });
	check("the core's own WebSocket still works next to Socket.IO", (await ask("n3", "produce", { kind: "audio", rtpParameters: { ...OPUS, encodings: [{ ssrc: 3333 }] } })).ok === true);

	// ── Talk: hold a key ──
	client.emit("talk-targets-updated", { reason: "check", targets: [{ type: "conference", id: conference.targetId }] });
	await emit(client, "resume-producer", { producerId: produced.id });
	const talking = (await api("GET", "/api/state")).json.devices[DEVICE];
	check("holding a conference key talks on that partyline", talking.talkChannelId === firstGroup.id, String(talking.talkChannelId));
	await until("the native station to be told", () => heard.find((h) => h.fromDeviceId === DEVICE));
	check("the native station is told about the panel's talk", heard.find((h) => h.fromDeviceId === DEVICE).channelId === firstGroup.id);
	check("the producer forwards while talking", (await station(DEVICE))?.paused === false);
	await emit(client, "pause-producer", { producerId: produced.id });
	client.emit("talk-targets-updated", { reason: "check", targets: [] });
	await until("the talk to end", async () => !(await api("GET", "/api/state")).json.devices[DEVICE].talkChannelId);
	check("releasing the key ends the talk", (await station(DEVICE))?.paused === true);

	// A feed is not a talk target, whatever the client sends.
	client.emit("talk-targets-updated", { reason: "check", targets: [{ type: "feed", id: programme.targetId }] });
	await emit(client, "resume-producer", { producerId: produced.id });
	check("a feed cannot be talked on", !(await api("GET", "/api/state")).json.devices[DEVICE].talkChannelId);
	await emit(client, "pause-producer", { producerId: produced.id });
	client.emit("talk-targets-updated", { reason: "check", targets: [] });

	// ── Being talked to ──
	const announced = once(client, "new-producer");
	await api("POST", "/api/control/action", { action: "ptt_start", deviceId: "web-ttcheck", slotIndex: 0 });
	const incoming = await announced;
	check(
		"new-producer names the conference the talk is on",
		incoming.appData?.type === "conference" && incoming.appData?.id === conference.targetId && incoming.peerId === "web-ttcheck",
		JSON.stringify(incoming),
	);
	const active = await emit(client, "request-active-producers");
	check("request-active-producers lists it", Array.isArray(active) && active.length === 1 && active[0].producerId === incoming.producerId, JSON.stringify(active));
	const consumer = await emit(client, "consume", { producerId: incoming.producerId, rtpCapabilities: caps });
	check("consume → consumer with RTP parameters", consumer?.kind === "audio" && Boolean(consumer?.rtpParameters), JSON.stringify(consumer).slice(0, 200));
	check("resume-consumer", !(await emit(client, "resume-consumer", { consumerId: consumer.id }))?.error);
	check("a producer the panel was not told about cannot be consumed", Boolean((await emit(client, "consume", { producerId: produced.id, rtpCapabilities: caps }))?.error));

	const closed = once(client, "producer-closed");
	const consumerClosed = once(client, "consumer-closed");
	await api("DELETE", "/api/devices/web-ttcheck");
	check("producer-closed and consumer-closed when the talker is gone", (await closed).producerId === incoming.producerId && (await consumerClosed).consumerId === consumer.id);
	ws.close();

	// ── Targets change, key revoked ──
	const reload = once(client, "user-targets-updated");
	const made = await api("POST", "/api/channels", { id: "chTtCheck", name: "TT CHECK", color: "#123456" });
	await api("PATCH", `/api/users/${USER}`, { permissions: { ...made.json.state.users[USER].permissions, talkChannelIds: [...made.json.state.users[USER].permissions.talkChannelIds, "chTtCheck"], listenChannelIds: [...made.json.state.users[USER].permissions.listenChannelIds, "chTtCheck"] } });
	await reload;
	check("user-targets-updated when the user's channels change", (await api("GET", `/users/${user.id}/targets`, null, token)).json.some((t) => t.name === "TT CHECK"));

	const out = once(client, "session-kicked");
	check("DELETE access-key → 200", (await api("DELETE", `/api/users/${USER}/access-key`)).status === 200);
	check("revoking the key ends the session", (await out).reason === "access-revoked");
	check("and the token", (await api("GET", `/users/${user.id}/targets`, null, token)).status === 401);
	check("and the login", (await api("POST", "/api/v1/companion/auth/login", { name: "Compat Panel", password: key })).status === 401);
	await until("the panel's media to end", async () => !(await station(DEVICE)));
	check("the panel's media is gone", true);
} catch (error) {
	check("compat check ran through", false, error instanceof Error ? error.message : String(error));
} finally {
	sockets.forEach((socket) => socket.close());
	await api("DELETE", `/api/devices/${DEVICE}`);
	await api("DELETE", "/api/devices/web-ttcheck");
	await api("DELETE", "/api/channels/chTtCheck");
	await api("DELETE", `/api/users/${USER}`);
}

console.log(`\n──────────────────\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
