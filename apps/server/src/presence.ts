// Which stations are there right now — one answer for the monitor, the device
// list, Companion and the announcements.
//
// Before, four places had their own idea: the monitor went by the last
// heartbeat, which a browser beltpack never sends, and called it offline eight
// seconds after it had registered; the device list read `state.presence`,
// which nobody filled; Companion read `network.online`, which never became
// false.
import { CORE_LIVENESS_MS, type BeltpackDevice, type CoreState, type ServerMessage } from "@broadcast/shared";
import type { WebSocket, WebSocketServer } from "ws";

/** A station without a connection of its own counts as there this long after a heartbeat. */
export const HEARTBEAT_MS = 10_000;

/** So often each connection is asked whether the other end is still there. */
export const PING_MS = CORE_LIVENESS_MS;
export const LIVENESS_MESSAGE = JSON.stringify({ type: "liveness", payload: null } satisfies ServerMessage);
/** That many questions in a row without any sign of life: the connection is dead. */
const MISSED_PINGS = 3;

/**
 * A station whose Wi-Fi or battery died never closes its socket, and TCP takes
 * minutes to notice: it stayed online and kept its channel. Every WebSocket
 * client answers a ping by itself, browsers too. Counted in pings, not in
 * milliseconds, so a core that was busy for a while does not drop everybody.
 */
export function dropDeadConnections(wss: WebSocketServer, everyMs = PING_MS): () => void {
	const missed = new WeakMap<WebSocket, number>();
	wss.on("connection", (ws) => {
		missed.set(ws, 0);
		const alive = () => missed.set(ws, 0);
		ws.on("pong", alive);
		ws.on("message", alive);
	});
	const timer = setInterval(() => {
		for (const ws of wss.clients) {
			const count = missed.get(ws) ?? 0;
			if (count >= MISSED_PINGS) {
				ws.terminate();
				continue;
			}
			missed.set(ws, count + 1);
			if (ws.readyState === ws.OPEN) {
				ws.ping();
				// Browser JS cannot observe protocol ping/pong. A separate tiny message
				// lets even a silent receiver detect that the core has stopped answering.
				if (ws.bufferedAmount < 64 * 1024) ws.send(LIVENESS_MESSAGE);
			}
		}
	}, everyMs);
	timer.unref();
	return () => clearInterval(timer);
}

export class Presence {
	private readonly beats = new Map<string, number>();

	/** `connected`: does this station hold a connection to the core? */
	constructor(private readonly connected: (deviceId: string) => boolean) {}

	beat(deviceId: string, now: number): void {
		this.beats.set(deviceId, now);
	}

	/** Its last connection closed: it is gone, whatever it sent a moment ago. */
	left(deviceId: string): void {
		this.beats.delete(deviceId);
	}

	online(deviceId: string, now: number): boolean {
		return this.connected(deviceId) || now - (this.beats.get(deviceId) ?? -Infinity) < HEARTBEAT_MS;
	}

	of(devices: Record<string, BeltpackDevice>, now: number): NonNullable<CoreState["presence"]> {
		return Object.fromEntries(Object.values(devices).map((device) => [
			device.id,
			{ online: Boolean(device.virtual) || this.online(device.id, now), lastSeenAt: device.lastSeenAt },
		]));
	}

	/** Heartbeats stop silently: true if `shown` no longer holds. */
	stale(shown: CoreState["presence"], devices: Record<string, BeltpackDevice>, now: number): boolean {
		return Object.entries(this.of(devices, now)).some(([id, { online }]) => shown?.[id]?.online !== online);
	}
}
