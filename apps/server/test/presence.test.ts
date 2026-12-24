// Who is there: a connection counts without heartbeats, heartbeats count
// without a connection, and a closed connection ends it at once.
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { BeltpackDevice } from "@broadcast/shared";
import WebSocket, { WebSocketServer } from "ws";
import { dropDeadConnections, HEARTBEAT_MS, Presence } from "../src/presence.ts";

const device = (id: string, more: Partial<BeltpackDevice> = {}) => ({ id, lastSeenAt: 0, ...more }) as BeltpackDevice;

test("a browser beltpack sends no heartbeat and is online as long as it is connected", () => {
	const sockets = new Set(["web-1"]);
	const presence = new Presence((id) => sockets.has(id));
	assert.equal(presence.online("web-1", HEARTBEAT_MS * 100), true);
	sockets.delete("web-1");
	presence.left("web-1");
	assert.equal(presence.online("web-1", HEARTBEAT_MS * 100), false);
});

test("closing the connection counts more than a heartbeat a moment ago", () => {
	const presence = new Presence(() => false);
	presence.beat("bp", 1000);
	assert.equal(presence.online("bp", 1500), true);
	presence.left("bp");
	assert.equal(presence.online("bp", 1500), false);
});

test("a station that only sends heartbeats goes offline when they stop, and that is noticed", () => {
	const presence = new Presence(() => false);
	const devices = { bp: device("bp"), created: device("created", { lastSeenAt: 1000 }), voice: device("voice", { virtual: true }) };
	presence.beat("bp", 1000);
	const shown = presence.of(devices, 1000);
	assert.deepEqual(Object.values(shown).map((item) => item.online), [true, false, true], "a device typed in by hand has not been seen; the core's own voice is always there");
	assert.equal(presence.stale(shown, devices, 1000 + HEARTBEAT_MS - 1), false);
	assert.equal(presence.stale(shown, devices, 1000 + HEARTBEAT_MS), true);
	assert.equal(presence.stale(presence.of(devices, 1000 + HEARTBEAT_MS), devices, 1000 + HEARTBEAT_MS), false);
	assert.equal(presence.stale(undefined, devices, 0), true);
});

test("a station that is gone without closing loses its connection, one that answers pings keeps it", async () => {
	const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
	const stop = dropDeadConnections(wss, 100);
	await once(wss, "listening");
	const url = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`;
	const answering = new WebSocket(url);
	await once(answering, "open");
	const [liveness] = await once(answering, "message", { signal: AbortSignal.timeout(3000) });
	assert.deepEqual(JSON.parse(liveness.toString()), { type: "liveness", payload: null });
	// Like a beltpack without Wi-Fi: the socket stays open, nothing comes back.
	const connected = once(wss, "connection");
	const silent = new WebSocket(url, { autoPong: false });
	const [station] = await connected;
	try {
		await once(station, "close", { signal: AbortSignal.timeout(20_000) });
		assert.equal(answering.readyState, WebSocket.OPEN);
		assert.equal(wss.clients.size, 1);
	} finally {
		stop();
		answering.terminate();
		silent.terminate();
		wss.close();
	}
});
