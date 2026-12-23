import assert from "node:assert/strict";
import { test } from "node:test";
import { TRANSCRIPT_LOG_MAX, applyTranscriptUpdate, defaultTranscription, isTranscribed, type TranscriptEntry } from "@broadcast/shared";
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

test("a follower gets everything once, then each change, and ends up with the same list", () => {
	const log = new TranscriptLog();
	log.add({ id: "a", ts: 1000, kind: "line", text: "before" });
	const types: string[] = [];
	let seen: TranscriptEntry[] = [];
	const stop = log.follow((update) => {
		types.push(update.type);
		seen = applyTranscriptUpdate(seen, update);
	});
	assert.deepEqual(seen, log.list());
	log.add({ id: "b", ts: 2000, kind: "bookmark", text: "mark" });
	assert.deepEqual(seen, log.list());
	log.prune(500);
	assert.deepEqual(types, ["all", "add"], "nothing deleted, nothing sent");
	log.prune(1500);
	assert.deepEqual(seen.map((e) => e.id), ["b"]);
	log.clear();
	assert.deepEqual(seen, []);
	stop();
	log.add({ id: "c", ts: 3000, kind: "line", text: "after" });
	assert.deepEqual(seen, []);
});

test("a view drops the oldest lines where the core does", () => {
	let seen: TranscriptEntry[] = [];
	const log = new TranscriptLog();
	log.follow((update) => (seen = applyTranscriptUpdate(seen, update)));
	for (let ts = 0; ts <= TRANSCRIPT_LOG_MAX; ts += 1) log.add({ id: String(ts), ts, kind: "line", text: "x" });
	assert.equal(seen.length, TRANSCRIPT_LOG_MAX);
	assert.deepEqual(seen, log.list());
});

test("transcript lines in old show files are recognised, and nothing else counts as one", () => {
	const event = (type: any) => ({ id: "x", ts: 1, type, message: "" });
	assert.deepEqual(["transcript", "bookmark", "system", "talk"].map((type) => isTranscriptEvent(event(type))), [true, true, false, false]);
});

test("settings: partial changes keep the rest, nonsense is refused", () => {
	assert.deepEqual(transcriptionFromBody({ retentionHours: 8 }, on), { enabled: true, retentionHours: 8 });
	for (const body of [{ enabled: "yes" }, { retentionHours: 0 }, { retentionHours: 1.5 }, { retentionHours: 169 }, { retentionHours: "24" }]) {
		assert.equal(typeof transcriptionFromBody(body, on), "string", JSON.stringify(body));
	}
});
