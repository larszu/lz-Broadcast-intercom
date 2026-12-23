// Announcements: another program (the auto director of a camera control, a show
// control) speaks short sentences into a channel or to one person.
//
// The voice is a station like any other — a device in the state with its own
// talk rights, seen by monitor and beltpacks, routed by `talkRecipients` and
// the matrix. Only its sound comes from a WAV file instead of a microphone; it
// goes out as Opus through the media engine (`openVoice`).
//
// One voice says one thing at a time; the rest waits. People come first: while
// someone talks on the channel a `normal` announcement waits briefly and is
// then dropped, and one that is already running stops. `high` is heard along.
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { randomInt, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
	ANNOUNCER_DEVICE_ID,
	DIRECT_TALK_PREFIX,
	SYSTEM_CHANNEL_EMERGENCY,
	defaultAnnouncer,
	directTalkUserId,
	talkTargetName,
	type AnnouncerSettings,
	type BeltpackDevice,
	type CoreState,
} from "@broadcast/shared";
import type { MediaEngine, VoiceInput } from "./media/engine.js";
import { OPUS_FRAME_MS, OpusSpeechEncoder, opusAvailable } from "./media/opusTap.js";
import { ALL_CALL } from "./media/routing.js";

export const ANNOUNCE_MAX_BYTES = 2 * 1024 * 1024;
export const ANNOUNCE_MAX_MS = 15_000;
export const ANNOUNCE_MAX_TEXT = 500;
/** How long a `normal` announcement waits for a person to finish. */
export const ANNOUNCE_HOLD_MS = 2000;
/** What may wait behind the running announcement: a late cue is a wrong cue. */
export const ANNOUNCE_MAX_WAITING = 5;
export const ANNOUNCE_MAX_WAITING_MS = 15_000;
/** Longest wait for listeners to open their side before the first word. */
export const LISTENERS_WAIT_MS = 250;
const NAME_MAX = 40;

export class AnnounceError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

// ── The WAV file ────────────────────────────────────────────────────────────

export interface Speech {
	sampleRate: number;
	/** Mono, 16 bit, little endian. */
	pcm: Buffer;
	durationMs: number;
}

const RATES = [16000, 24000, 48000];
const MAX_CHUNKS = 64;

/** Reads a WAV file and refuses everything but PCM s16le mono at 16, 24 or 48 kHz. */
export function parseWav(file: Buffer): Speech {
	const bad = (reason: string) => new AnnounceError(400, `Not a usable WAV file: ${reason}`);
	if (file.length < 44) throw bad("too short");
	if (file.toString("latin1", 0, 4) !== "RIFF" || file.toString("latin1", 8, 12) !== "WAVE") throw bad("no RIFF/WAVE header");
	if (file.readUInt32LE(4) + 8 !== file.length) throw bad("the RIFF size does not match the file");
	let sampleRate = 0;
	let pcm: Buffer | undefined;
	let offset = 12;
	for (let chunks = 0; offset < file.length; chunks += 1) {
		if (chunks >= MAX_CHUNKS) throw bad("too many chunks");
		if (offset + 8 > file.length) throw bad("a chunk header is cut off");
		const id = file.toString("latin1", offset, offset + 4);
		const size = file.readUInt32LE(offset + 4);
		const start = offset + 8;
		if (size > file.length - start) throw bad("a chunk is longer than the file");
		if (id === "fmt ") {
			if (sampleRate) throw bad("two format chunks");
			if (size < 16) throw bad("the format chunk is too short");
			const [format, channels] = [file.readUInt16LE(start), file.readUInt16LE(start + 2)];
			const bits = file.readUInt16LE(start + 14);
			if (format !== 1 || bits !== 16) throw bad("16-bit PCM is needed");
			if (channels !== 1) throw bad("one channel (mono) is needed");
			sampleRate = file.readUInt32LE(start + 4);
			if (!RATES.includes(sampleRate)) throw bad("the sample rate must be 16000, 24000 or 48000");
			if (file.readUInt16LE(start + 12) !== 2 || file.readUInt32LE(start + 8) !== sampleRate * 2) throw bad("the format chunk contradicts itself");
		} else if (id === "data") {
			if (!sampleRate) throw bad("the sound comes before its format");
			if (pcm) throw bad("two data chunks");
			if (size === 0) throw bad("no sound in it");
			if (size % 2 !== 0) throw bad("half a sample at the end");
			pcm = file.subarray(start, start + size);
		}
		// Chunks start on even offsets; the pad byte after the last one may be missing.
		offset = start + size + (size % 2);
	}
	if (!pcm) throw bad("no data chunk");
	const durationMs = Math.round((pcm.length / 2 / sampleRate) * 1000);
	if (durationMs > ANNOUNCE_MAX_MS) throw new AnnounceError(413, `An announcement may last ${ANNOUNCE_MAX_MS / 1000} s at most`);
	return { sampleRate, pcm, durationMs };
}

// ── Settings and the station behind them ────────────────────────────────────

/** Channels the admin can pick: people talk on them. Emergency has its own switch. */
const pickable = (state: CoreState, id: string) => {
	const channel = Object.hasOwn(state.channels, id) ? state.channels[id] : undefined;
	// Channels from older configs have no type: they are partylines.
	return channel !== undefined && channel.type !== "emergency" && channel.type !== "program";
};

export function announcerFromBody(body: any, state: CoreState): AnnouncerSettings {
	const current = state.announcer ?? defaultAnnouncer();
	const next = { ...current };
	if (body?.name !== undefined) {
		const name = typeof body.name === "string" ? plainText(body.name) : "";
		if (!name || name.length > NAME_MAX) throw new AnnounceError(400, `The name needs 1 to ${NAME_MAX} characters`);
		next.name = name;
	}
	if (body?.channelIds !== undefined) {
		if (!Array.isArray(body.channelIds)) throw new AnnounceError(400, "channelIds must be a list");
		const ids = [...new Set(body.channelIds.map(String))] as string[];
		const unknown = ids.find((id) => !pickable(state, id));
		if (unknown !== undefined) throw new AnnounceError(400, `Announcements cannot be allowed on ${unknown.slice(0, 60)}`);
		next.channelIds = ids;
	}
	for (const key of ["allowPeople", "allowEmergency"] as const) {
		if (body?.[key] === undefined) continue;
		if (typeof body[key] !== "boolean") throw new AnnounceError(400, `${key} must be true or false`);
		next[key] = body[key];
	}
	return next;
}

/** The channels the voice may talk on right now. */
function allowedChannels(state: CoreState): string[] {
	const settings = state.announcer ?? defaultAnnouncer();
	const ids = settings.channelIds.filter((id) => pickable(state, id));
	if (settings.allowEmergency && state.channels[SYSTEM_CHANNEL_EMERGENCY]) ids.push(SYSTEM_CHANNEL_EMERGENCY);
	return ids;
}

/**
 * The station follows the settings: it exists while it may talk to anyone.
 * Call after the settings, the channels or the whole state changed.
 */
export function syncAnnouncerDevice(state: CoreState): void {
	const settings = state.announcer ?? defaultAnnouncer();
	const channelIds = allowedChannels(state);
	if (channelIds.length === 0 && !settings.allowPeople) {
		delete state.devices[ANNOUNCER_DEVICE_ID];
		return;
	}
	const existing = state.devices[ANNOUNCER_DEVICE_ID];
	state.devices[ANNOUNCER_DEVICE_ID] = {
		id: ANNOUNCER_DEVICE_ID,
		label: settings.name,
		role: "deskstation",
		transport: "ethernet",
		virtual: true,
		channelIds,
		talkChannelId: existing?.talkChannelId,
		listenChannelIds: [],
		transcriptionChannelIds: [],
		battery: { percent: 100, charging: false, source: "poe" },
		network: { online: true },
		audio: { inputGainDb: 0, outputGainDb: 0, sidetonePercent: 0, noiseGateDb: -60, limiterEnabled: false },
		lastSeenAt: existing?.lastSeenAt ?? Date.now(),
	} satisfies BeltpackDevice;
}

/** Why the voice may not talk there, or null. Rights can change while something waits. */
function refusal(state: CoreState, talkChannelId: string): AnnounceError | null {
	const userId = directTalkUserId(talkChannelId);
	if (userId !== null) {
		if (!state.users[userId]) return new AnnounceError(404, "Unknown person");
		return state.announcer?.allowPeople ? null : new AnnounceError(403, "Announcements to people are not allowed (Setup → Automation)");
	}
	if (!state.channels[talkChannelId]) return new AnnounceError(404, "Unknown channel");
	if (allowedChannels(state).includes(talkChannelId)) return null;
	return talkChannelId === SYSTEM_CHANNEL_EMERGENCY
		? new AnnounceError(409, "The Emergency channel needs its own permission (Setup → Automation)")
		: new AnnounceError(403, "Announcements on this channel are not allowed (Setup → Automation)");
}

export function announceTargets(state: CoreState): Array<{ id: string; name: string; kind: "channel" | "user" }> {
	const channels = allowedChannels(state).map((id) => ({ id, name: state.channels[id].name, kind: "channel" as const }));
	const users = state.announcer?.allowPeople
		? Object.values(state.users).map((user) => ({ id: user.id, name: user.name, kind: "user" as const }))
		: [];
	return [...channels, ...users];
}

const fold = (text: string) => text.normalize("NFC").trim().toLowerCase();

/** One line without control characters: it goes into the transcript and into names. */
const plainText = (text: string) => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").replace(/\s+/g, " ").trim();

/** `channel` or `user` by id, else by name (any case), as a talk target. */
export function resolveTarget(state: CoreState, query: Record<string, unknown>): string {
	const { channel, user } = query;
	if ((channel === undefined) === (user === undefined)) throw new AnnounceError(400, "Give either channel or user");
	const wanted = channel ?? user;
	if (typeof wanted !== "string" || !wanted.trim()) throw new AnnounceError(400, "The target must be an id or a name");
	const list: Record<string, { id: string; name: string }> = channel !== undefined ? state.channels : state.users;
	const prefix = channel !== undefined ? "" : DIRECT_TALK_PREFIX;
	if (Object.hasOwn(list, wanted)) return prefix + wanted;
	const named = Object.values(list).filter((item) => fold(item.name) === fold(wanted));
	if (named.length === 0) throw new AnnounceError(404, channel !== undefined ? "Unknown channel" : "Unknown person");
	if (named.length > 1) throw new AnnounceError(400, "More than one target has this name; use the id");
	return prefix + named[0].id;
}

// ── The voice ───────────────────────────────────────────────────────────────

export type AnnouncePriority = "normal" | "high";

export interface AnnounceHost {
	state(): CoreState;
	engine(): MediaEngine | null;
	/** Whether this station is there to be heard: a lost one must not block the channel. */
	present(deviceId: string): boolean;
	/** Opens or closes the voice's talk and tells everyone. */
	talk(talkChannelId: string | undefined): void;
	/** The announced sentence, for the transcript. */
	line(talkChannelId: string, text: string): void;
	event(text: string): void;
}

interface Announcement {
	id: string;
	talkChannelId: string;
	priority: AnnouncePriority;
	speech: Speech;
	text: string;
	/** Since when a person keeps it waiting. */
	heldSince?: number;
	/** After this moment its first word would come too late. */
	latestStart: number;
	stopped: boolean;
}

/** What became of an announcement. `202` only says that it was taken. */
export interface AnnounceStatus {
	state: "waiting" | "running" | "done" | "dropped" | "stopped";
	/** Why it was dropped or stopped. */
	reason?: string;
}
/** Announcements whose end can still be asked for. */
const REMEMBERED = 100;

export class Announcer {
	private readonly waiting: Announcement[] = [];
	private readonly ended = new Map<string, AnnounceStatus>();
	private current: Announcement | null = null;
	private choosing = false;
	private timer?: ReturnType<typeof setTimeout>;
	private voice: Promise<VoiceInput | null> | null = null;
	private readonly rtp = { sequence: randomInt(0x10000), timestamp: randomInt(0x7fffffff), next: performance.now() };

	constructor(private readonly host: AnnounceHost) {}

	/** Throws when nobody could hear it, or nothing more may wait. */
	checkRoom(durationMs = 0): void {
		if (!this.host.engine() || !opusAvailable()) throw new AnnounceError(503, "The core has no audio right now");
		const queued = this.waiting.reduce((sum, item) => sum + item.speech.durationMs, 0);
		if (this.waiting.length >= ANNOUNCE_MAX_WAITING || (queued > 0 && queued + durationMs > ANNOUNCE_MAX_WAITING_MS)) {
			throw new AnnounceError(429, "Too many announcements are waiting");
		}
	}

	/** `maxWaitMs`: said within this time or not at all. */
	add(talkChannelId: string, priority: AnnouncePriority, speech: Speech, text = "", maxWaitMs = Infinity): string {
		const refused = refusal(this.host.state(), talkChannelId);
		if (refused) throw refused;
		this.checkRoom(speech.durationMs);
		const item: Announcement = { id: randomUUID(), talkChannelId, priority, speech, text, latestStart: Date.now() + maxWaitMs, stopped: false };
		this.waiting.push(item);
		this.next();
		return item.id;
	}

	status(id: string): AnnounceStatus | null {
		if (this.current?.id === id) return { state: "running" };
		if (this.waiting.some((item) => item.id === id)) return { state: "waiting" };
		return this.ended.get(id) ?? null;
	}

	private remember(id: string, status: AnnounceStatus): void {
		this.ended.set(id, status);
		for (const old of this.ended.keys()) {
			if (this.ended.size <= REMEMBERED) break;
			this.ended.delete(old);
		}
	}

	cancel(id: string): boolean {
		if (this.current?.id === id) {
			this.finish(this.current, "cancelled");
			return true;
		}
		const index = this.waiting.findIndex((item) => item.id === id);
		if (index < 0) return false;
		this.drop(this.waiting[index], "cancelled");
		return true;
	}

	/** Someone started or stopped talking, rights changed, a config was loaded. */
	stateChanged(): void {
		const item = this.current;
		if (item) {
			const state = this.host.state();
			if (refusal(state, item.talkChannelId)) this.finish(item, "no longer allowed");
			else if (state.devices[ANNOUNCER_DEVICE_ID]?.talkChannelId !== item.talkChannelId) this.finish(item, "talk closed");
			else if (item.priority === "normal" && this.personTalks(item.talkChannelId)) this.finish(item, "someone is talking");
		}
		this.next();
	}

	/** Opens the media side ahead of the first word. */
	prepare(): void {
		if (this.host.state().devices[ANNOUNCER_DEVICE_ID]) void this.openVoice();
	}

	private openVoice(): Promise<VoiceInput | null> {
		const engine = this.host.engine();
		if (!engine || !opusAvailable()) return Promise.resolve(null);
		const open = () =>
			engine.openVoice(ANNOUNCER_DEVICE_ID).catch((error) => {
				this.host.event(`Announcements: no Opus path (${error instanceof Error ? error.message : String(error)})`);
				this.voice = null;
				return null;
			});
		this.voice = (this.voice ?? open()).then((voice) => (voice?.closed ? open() : voice));
		return this.voice;
	}

	/** A person who is on this channel, calls everyone, or — for a direct word — is speaking himself. */
	private personTalks(talkChannelId: string): boolean {
		const userId = directTalkUserId(talkChannelId);
		return Object.values(this.host.state().devices).some(
			(device) =>
				!device.virtual &&
				device.talkChannelId !== undefined &&
				(device.talkChannelId === talkChannelId || device.talkChannelId === ALL_CALL || (userId !== null && device.userId === userId)) &&
				this.host.present(device.id),
		);
	}

	private drop(item: Announcement, reason: string): void {
		const index = this.waiting.indexOf(item);
		if (index < 0) return;
		this.waiting.splice(index, 1);
		this.remember(item.id, { state: "dropped", reason });
		this.host.event(`Announcement to ${this.nameOf(item)} dropped: ${reason}`);
	}

	private nameOf(item: Announcement): string {
		return talkTargetName(this.host.state(), item.talkChannelId);
	}

	/** Starts what may be said now. `high` goes before `normal`, else first come, first served. */
	private next(): void {
		// Every event raised in here comes back through `stateChanged`.
		if (this.current || this.choosing) return;
		this.choosing = true;
		let chosen: Announcement | undefined;
		let recheckMs = Infinity;
		try {
			const now = Date.now();
			for (const item of [...this.waiting]) {
				const refused = refusal(this.host.state(), item.talkChannelId);
				if (refused) {
					this.drop(item, "no longer allowed");
				} else if (now > item.latestStart) {
					this.drop(item, "too late");
				} else if (item.priority === "normal" && this.personTalks(item.talkChannelId)) {
					item.heldSince ??= now;
					const left = item.heldSince + ANNOUNCE_HOLD_MS - now;
					if (left <= 0) this.drop(item, "someone is talking");
					else recheckMs = Math.min(recheckMs, left, item.latestStart - now + 1);
				} else if (!chosen || (item.priority === "high" && chosen.priority === "normal")) {
					chosen = item;
				}
			}
			clearTimeout(this.timer);
			if (chosen) {
				this.waiting.splice(this.waiting.indexOf(chosen), 1);
				this.current = chosen;
			} else if (recheckMs < Infinity) {
				this.timer = setTimeout(() => this.next(), recheckMs);
			}
		} finally {
			this.choosing = false;
		}
		if (chosen) {
			void this.say(chosen).catch((error) => {
				this.finish(chosen, error instanceof Error ? error.message : String(error));
			});
		}
	}

	private finish(item: Announcement, reason?: string): void {
		if (this.current !== item) return;
		item.stopped = true;
		this.current = null;
		this.remember(item.id, reason ? { state: "stopped", reason } : { state: "done" });
		this.host.talk(undefined);
		if (reason) this.host.event(`Announcement to ${this.nameOf(item)} stopped: ${reason}`);
		this.next();
	}

	private async say(item: Announcement): Promise<void> {
		const { sampleRate, pcm } = item.speech;
		this.host.talk(item.talkChannelId);
		if (item.stopped) return;
		if (item.text) this.host.line(item.talkChannelId, item.text);

		const voice = await this.openVoice();
		const engine = this.host.engine();
		if (!voice || !engine) return this.finish(item, "the core has no audio");
		const encoder = new OpusSpeechEncoder(sampleRate);
		try {
			await engine.sync();
			const until = performance.now() + LISTENERS_WAIT_MS;
			while (!item.stopped && !engine.allListening(ANNOUNCER_DEVICE_ID) && performance.now() < until) await sleep(5);

			const frameBytes = ((sampleRate * OPUS_FRAME_MS) / 1000) * 2;
			const frames = Math.ceil(pcm.length / frameBytes);
			const start = performance.now();
			this.resumeRtpClock(start);
			let sent = 0;
			while (!item.stopped && sent < frames) {
				const due = Math.floor((performance.now() - start) / OPUS_FRAME_MS) + 1;
				for (; sent < frames && sent < due; sent += 1) {
					let frame = pcm.subarray(sent * frameBytes, (sent + 1) * frameBytes);
					if (frame.length < frameBytes) frame = Buffer.concat([frame, Buffer.alloc(frameBytes - frame.length)]);
					voice.send(this.packet(voice, encoder.encode(frame), sent === 0));
				}
				await sleep(Math.max(1, start + sent * OPUS_FRAME_MS - performance.now()));
			}
		} finally {
			encoder.close();
		}
		this.finish(item);
	}

	/**
	 * Between two announcements the RTP clock runs on, exactly as long as the
	 * silence lasted: a listener's jitter buffer takes any difference for delay
	 * and keeps it.
	 */
	private resumeRtpClock(now: number): void {
		const silence = Math.max(0, now - this.rtp.next);
		this.rtp.timestamp = (this.rtp.timestamp + Math.round(silence * 48)) >>> 0;
		this.rtp.next = now;
	}

	private packet(voice: VoiceInput, payload: Buffer, first: boolean): Buffer {
		const header = Buffer.alloc(12);
		header[0] = 0x80;
		header[1] = voice.payloadType | (first ? 0x80 : 0);
		header.writeUInt16BE(this.rtp.sequence, 2);
		header.writeUInt32BE(this.rtp.timestamp, 4);
		header.writeUInt32BE(voice.ssrc, 8);
		this.rtp.sequence = (this.rtp.sequence + 1) & 0xffff;
		this.rtp.timestamp = (this.rtp.timestamp + 48 * OPUS_FRAME_MS) >>> 0;
		this.rtp.next += OPUS_FRAME_MS;
		return Buffer.concat([header, payload]);
	}
}

// ── REST ────────────────────────────────────────────────────────────────────

/** Rights are checked before (auth.ts): the control key or the admin. */
export function attachAnnounce(app: Express, announcer: Announcer, state: () => CoreState): void {
	const readWav = express.raw({ type: "audio/wav", limit: ANNOUNCE_MAX_BYTES });
	const answer = (res: Response, work: () => void) => {
		try {
			work();
		} catch (error) {
			if (!(error instanceof AnnounceError)) throw error;
			res.status(error.status).json({ ok: false, error: error.message });
		}
	};

	app.get("/api/announce/targets", (_req, res) => {
		res.json(announceTargets(state()));
	});

	app.post(
		"/api/announce",
		// Target and rights first: a file nobody may play is not even read.
		(req: Request, res: Response, next: NextFunction) =>
			answer(res, () => {
				const { priority = "normal", text = "", maxWaitMs } = req.query;
				if (priority !== "normal" && priority !== "high") throw new AnnounceError(400, "priority must be normal or high");
				if (typeof text !== "string" || text.length > ANNOUNCE_MAX_TEXT) {
					throw new AnnounceError(400, `text may have ${ANNOUNCE_MAX_TEXT} characters at most`);
				}
				if (maxWaitMs !== undefined && (typeof maxWaitMs !== "string" || !/^\d{1,6}$/.test(maxWaitMs))) {
					throw new AnnounceError(400, "maxWaitMs must be a whole number of milliseconds");
				}
				const target = resolveTarget(state(), req.query);
				const refused = refusal(state(), target);
				if (refused) throw refused;
				announcer.checkRoom();
				res.locals.announce = { target, priority, text: plainText(text), maxWaitMs: maxWaitMs === undefined ? undefined : Number(maxWaitMs) };
				next();
			}),
		(req: Request, res: Response, next: NextFunction) => {
			readWav(req, res, (error?: any) => {
				if (!error) return next();
				req.resume();
				const status = error.status === 413 ? 413 : 400;
				res.status(status).json({ ok: false, error: status === 413 ? "The file may have 2 MB at most" : "The body could not be read" });
			});
		},
		(req: Request, res: Response) =>
			answer(res, () => {
				if (!Buffer.isBuffer(req.body)) throw new AnnounceError(400, "Send the sound as the body, Content-Type: audio/wav");
				const { target, priority, text, maxWaitMs } = res.locals.announce;
				const speech = parseWav(req.body);
				const id = announcer.add(target, priority, speech, text, maxWaitMs);
				res.status(202).json({ id, durationMs: speech.durationMs, state: announcer.status(id)?.state });
			}),
	);

	app.get("/api/announce/:id", (req, res) => {
		const status = announcer.status(req.params.id);
		res.status(status ? 200 : 404).json(status ?? { ok: false, error: "No such announcement" });
	});

	app.delete("/api/announce/:id", (req, res) => {
		const found = announcer.cancel(req.params.id);
		res.status(found ? 200 : 404).json(found ? { ok: true } : { ok: false, error: "Not waiting and not running" });
	});
}
