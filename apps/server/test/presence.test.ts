// Who is there: a connection counts without heartbeats, heartbeats count
// without a connection, and a closed connection ends it at once.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BeltpackDevice } from "@broadcast/shared";
import { HEARTBEAT_MS, Presence } from "../src/presence.ts";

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
