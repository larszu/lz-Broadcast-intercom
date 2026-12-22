import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultTranscription, isTranscribed } from "@broadcast/shared";
import { TranscriptLog, isTranscriptEvent, transcriptionFromBody } from "../src/transcriptLog.js";

const user = (channels: string[]) => ({ u1: { permissions: { transcriptionChannelIds: channels } } }) as any;
const device = { userId: "u1", transcriptionChannelIds: ["ch1"] };
const on = { enabled: true, retentionHours: 24 };

test("nobody is transcribed until the admin allows it", () => {
	assert.equal(defaultTranscription().enabled, false);
	assert.equal(isTranscribed({ users: user(["ch1"]) }, device, "ch1"), false);
	assert.equal(isTranscribed({ users: user(["ch1"]), transcription: defaultTranscription() }, device, "ch1"), false);
	assert.equal(isTranscribed({ users: user(["ch1"]), transcription: on }, device, "ch1"), true);
});

test("then per channel, and never against the user's permissions", () => {
	assert.equal(isTranscribed({ users: user(["ch1", "ch2"]), transcription: on }, device, "ch2"), false);
	assert.equal(isTranscribed({ users: user(["ch2"]), transcription: on }, device, "ch1"), false);
	assert.equal(isTranscribed({ users: {}, transcription: on }, { transcriptionChannelIds: ["ch1"] }, "all"), true);
	assert.equal(isTranscribed({ users: {}, transcription: on }, { transcriptionChannelIds: [] }, "all"), false);
});

test("lines and bookmarks older than the retention period are deleted", () => {
	const log = new TranscriptLog();
	log.add({ id: "a", ts: 1000, kind: "line", text: "old" });
	log.add({ id: "b", ts: 1500, kind: "bookmark", text: "old mark" });
	log.add({ id: "c", ts: 2000, kind: "line", text: "new" });
	log.prune(2000);
	assert.deepEqual(log.list().map((e) => e.id), ["c"]);
	log.prune(Infinity);
	assert.deepEqual(log.list(), []);
});

test("the event list repeats lines and bookmarks, and nothing else counts as transcript", () => {
	const event = (type: any) => ({ id: "x", ts: 1, type, message: "" });
	assert.deepEqual(["transcript", "bookmark", "system", "talk"].map((type) => isTranscriptEvent(event(type))), [true, true, false, false]);
});

test("settings: partial changes keep the rest, nonsense is refused", () => {
	assert.deepEqual(transcriptionFromBody({ retentionHours: 8 }, on), { enabled: true, retentionHours: 8 });
	for (const body of [{ enabled: "yes" }, { retentionHours: 0 }, { retentionHours: 1.5 }, { retentionHours: 169 }, { retentionHours: "24" }]) {
		assert.equal(typeof transcriptionFromBody(body, on), "string", JSON.stringify(body));
	}
});
