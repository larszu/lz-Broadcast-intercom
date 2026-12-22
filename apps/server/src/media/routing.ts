// Who hears a talker — the one place that decides it.
//
// The rule stood twice in index.ts (talk event text and PCM relay) and would
// have stood a third time in the media engine. All three now call this.
import { directTalkUserId, type CoreState } from "@broadcast/shared";

export const ALL_CALL = "all";

type RoutingState = Pick<CoreState, "devices" | "matrixRoutes">;

/** A matrix entry can only switch a path off; no entry means open. */
export function matrixAllows(state: RoutingState, fromDeviceId: string, toDeviceId: string, channelId: string): boolean {
	const route = state.matrixRoutes.find(
		(item) => item.fromDeviceId === fromDeviceId && item.toDeviceId === toDeviceId && item.channelId === channelId,
	);
	return route ? route.enabled : true;
}

/** Device ids that hear `senderDeviceId` talking on `channelId`. Never the sender. */
export function talkRecipients(state: RoutingState, senderDeviceId: string, channelId: string): string[] {
	const isAllCall = channelId === ALL_CALL;
	const toUserId = directTalkUserId(channelId);
	return Object.values(state.devices)
		.filter(
			(device) =>
				device.id !== senderDeviceId &&
				!device.virtual &&
				(isAllCall ||
					((toUserId !== null ? device.userId === toUserId : device.listenChannelIds.includes(channelId)) &&
						matrixAllows(state, senderDeviceId, device.id, channelId))),
		)
		.map((device) => device.id);
}

export interface ActiveTalk {
	channelId: string;
	recipients: string[];
}

/** What the device is sending right now, or null while it is silent. */
export function activeTalk(state: RoutingState, senderDeviceId: string): ActiveTalk | null {
	const channelId = state.devices[senderDeviceId]?.talkChannelId;
	if (!channelId) return null;
	return { channelId, recipients: talkRecipients(state, senderDeviceId, channelId) };
}
