// Which stations are there right now — one answer for the monitor, the device
// list, Companion and the announcements.
//
// Before, four places had their own idea: the monitor went by the last
// heartbeat, which a browser beltpack never sends, and called it offline eight
// seconds after it had registered; the device list read `state.presence`,
// which nobody filled; Companion read `network.online`, which never became
// false.
import type { BeltpackDevice, CoreState } from "@broadcast/shared";

/** A station without a connection of its own counts as there this long after a heartbeat. */
export const HEARTBEAT_MS = 10_000;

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
