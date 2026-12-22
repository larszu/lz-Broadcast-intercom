// The transcript of a show, kept apart from the event list.
//
// WHY A SECOND LIST. `state.events` goes to every connected station; what was
// said on a partyline is only for the admin. It also holds just the last 300
// events of every kind, so the lines scrolled out of it within minutes. This
// log keeps only transcript lines and operator bookmarks, and far more of them.
// The admin's view follows it through `GET /api/transcript/live`.
//
// A bookmark is an operator's marker ("cue 34 late", "RF drop on Stage 2")
// placed in the same timeline as the speech, so the post-show report can put
// the two side by side.

// Nothing stays for good: lines are deleted after the hours the admin chose
// (`prune`), and they are never written into a show file (`isTranscriptEvent`).

import {
	TRANSCRIPT_LOG_MAX,
	TRANSCRIPT_RETENTION_MAX_HOURS,
	type EventItem,
	type TranscriptEntry,
	type TranscriptionSettings,
	type TranscriptUpdate,
} from "@broadcast/shared";

export type { TranscriptEntry };

/** Up to v0.3.0 the event list repeated the transcript; show files may still hold such lines. */
export const isTranscriptEvent = (event: EventItem): boolean => event.type === "transcript" || event.type === "bookmark";

/** The new settings, or what is wrong with them. */
export function transcriptionFromBody(body: any, current: TranscriptionSettings): TranscriptionSettings | string {
	const enabled = body?.enabled ?? current.enabled;
	const retentionHours = body?.retentionHours ?? current.retentionHours;
	if (typeof enabled !== "boolean") return "enabled must be true or false";
	if (!Number.isInteger(retentionHours) || retentionHours < 1 || retentionHours > TRANSCRIPT_RETENTION_MAX_HOURS) {
		return `retentionHours must be a whole number from 1 to ${TRANSCRIPT_RETENTION_MAX_HOURS}`;
	}
	return { enabled, retentionHours };
}

export class TranscriptLog {
	private entries: TranscriptEntry[] = [];
	private readonly followers = new Set<(update: TranscriptUpdate) => void>();

	constructor(private readonly max = TRANSCRIPT_LOG_MAX) {}

	add(entry: TranscriptEntry): TranscriptEntry {
		this.entries.push(entry);
		if (this.entries.length > this.max) this.entries.splice(0, this.entries.length - this.max);
		this.tell({ type: "add", entry });
		return entry;
	}

	/** Everything so far, then every change, until the returned function is called. */
	follow(fn: (update: TranscriptUpdate) => void): () => void {
		this.followers.add(fn);
		fn({ type: "all", entries: this.list() });
		return () => void this.followers.delete(fn);
	}

	private tell(update: TranscriptUpdate): void {
		for (const fn of [...this.followers]) fn(update);
	}

	/** Oldest first. A channel filter keeps bookmarks: they belong to the whole show. */
	list(channelId?: string): TranscriptEntry[] {
		const all = [...this.entries].sort((a, b) => a.ts - b.ts);
		return channelId ? all.filter((e) => e.kind === "bookmark" || e.channelId === channelId) : all;
	}

	/** Deletes everything older than `before`. */
	prune(before: number): void {
		const kept = this.entries.filter((e) => e.ts >= before);
		if (kept.length === this.entries.length) return;
		this.entries = kept;
		this.tell({ type: "prune", before });
	}

	clear(): void {
		this.entries = [];
		this.tell({ type: "all", entries: [] });
	}
}

function lineText(e: TranscriptEntry): string {
	if (e.kind === "bookmark") return `BOOKMARK: ${e.text}`;
	return `[${e.channelName ?? e.channelId ?? "?"}] ${e.sender ?? "?"}: ${e.text}`;
}

export function toTxt(entries: TranscriptEntry[]): string {
	return entries.map((e) => `${new Date(e.ts).toISOString()} ${lineText(e)}`).join("\n") + (entries.length ? "\n" : "");
}

function srtTime(ms: number): string {
	const h = Math.floor(ms / 3_600_000);
	const m = Math.floor((ms % 3_600_000) / 60_000);
	const s = Math.floor((ms % 60_000) / 1000);
	const r = ms % 1000;
	const p = (n: number, w = 2) => String(n).padStart(w, "0");
	return `${p(h)}:${p(m)}:${p(s)},${p(r, 3)}`;
}

/** Longest a cue stays on screen when the next one is far away. */
const SRT_MAX_MS = 4000;

/**
 * SubRip, timed from the first entry. Speech has no end time here — Vosk
 * reports a finished phrase, not its length — so a cue runs until the next
 * one starts, at most four seconds, and never less than one.
 */
export function toSrt(entries: TranscriptEntry[]): string {
	if (entries.length === 0) return "";
	const t0 = entries[0].ts;
	return entries
		.map((e, i) => {
			const start = e.ts - t0;
			const next = entries[i + 1]?.ts;
			const end = next !== undefined && next > e.ts ? Math.min(next - t0, start + SRT_MAX_MS) : start + SRT_MAX_MS;
			return `${i + 1}\n${srtTime(start)} --> ${srtTime(Math.max(end, start + 1000))}\n${lineText(e)}\n`;
		})
		.join("\n");
}

export function toJson(entries: TranscriptEntry[]): string {
	return JSON.stringify({ format: "broadcast-intercom-transcript", version: 1, entries }, null, 2);
}

export type TranscriptFormat = "json" | "txt" | "srt";

export const TRANSCRIPT_FORMATS: Record<TranscriptFormat, { type: string; render: (e: TranscriptEntry[]) => string }> = {
	json: { type: "application/json", render: toJson },
	txt: { type: "text/plain; charset=utf-8", render: toTxt },
	srt: { type: "application/x-subrip; charset=utf-8", render: toSrt },
};
