// Updates of the desktop app: check, download and install are three separate
// steps, and the operator starts the last two (#74). Nothing is downloaded
// silently, nothing is installed when the app quits: this machine is the
// intercom, and a restart cuts off everyone who is on it.
//
// No Electron in this file — `updatesElectron.ts` connects it — so that the
// whole sequence runs in `npm test`.
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { rename, rm, stat } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { DesktopUpdateState, UpdateProblem, UpdateWay } from "@broadcast/shared";

export const RELEASES_URL = "https://github.com/larszu/lz-Broadcast-intercom/releases";
/** The prefix of every installer (`artifactName` in electron-builder.js). */
export const FILE_PREFIX = "LZ-Broadcast-Intercom";

export interface ManifestFile {
	url: string;
	sha512: string;
	size?: number;
}

/** What `latest.yml` / `latest-mac.yml` says. */
export interface Manifest {
	version: string;
	releaseDate?: string;
	releaseNotes?: string | Array<{ version: string; note: string | null }> | null;
	files: ManifestFile[];
}

export interface Offer {
	version: string;
	releaseDate?: string;
	notes?: string;
	file: ManifestFile;
}

export class UpdateError extends Error {
	constructor(readonly problem: UpdateProblem, message: string) {
		super(message);
	}
}

// ── Which way ───────────────────────────────────────────────

/**
 * macOS replaces a running app only with one that meets the code requirement
 * of the old one. For an ad-hoc signature that is the hash of this very build,
 * so no new build ever qualifies; a Developer ID (TeamIdentifier) does.
 * Measured at run time, so a real signature works without a change here.
 */
export function macCanReplaceItself(codesign: string | null): boolean {
	if (!codesign || /^Signature=adhoc\s*$/m.test(codesign)) return false;
	const team = /^TeamIdentifier=(.+)$/m.exec(codesign)?.[1]?.trim();
	return Boolean(team) && team !== "not set";
}

export function updateWay(env: { platform: string; portable: boolean; codesign: string | null }): UpdateWay {
	if (env.platform === "darwin") return macCanReplaceItself(env.codesign) ? "restart" : "installer";
	return env.platform === "win32" && !env.portable ? "restart" : "page";
}

export function releasePage(version?: string): string {
	return version ? `${RELEASES_URL}/tag/v${version}` : `${RELEASES_URL}/latest`;
}

// ── What the manifest offers ────────────────────────────────

/** The one file this copy may take: product, version, architecture and format in one name. */
export function expectedFile(platform: string, way: UpdateWay, version: string): string {
	if (platform === "darwin") return `${FILE_PREFIX}-${version}-universal.${way === "restart" ? "zip" : "dmg"}`;
	return `${FILE_PREFIX}-${version}-x64.exe`;
}

export function offerFrom(manifest: Manifest, platform: string, way: UpdateWay): Offer {
	const { version } = manifest;
	if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) throw new UpdateError("package", `not a version: ${version}`);
	const wanted = expectedFile(platform, way, version);
	const file = manifest.files.find((item) => item.url === wanted);
	if (!file) throw new UpdateError("package", `the manifest of ${version} has no ${wanted}`);
	if (Buffer.from(file.sha512 ?? "", "base64").length !== 64) throw new UpdateError("package", `${wanted} has no SHA-512`);
	return { version, releaseDate: manifest.releaseDate, notes: notesText(manifest.releaseNotes), file };
}

/** GitHub hands the release notes over as HTML; the window shows text only. */
export function notesText(notes: Manifest["releaseNotes"], max = 1200): string {
	const raw = Array.isArray(notes) ? notes.map((item) => item.note ?? "").join("\n") : notes ?? "";
	const text = raw
		.replace(/<li[^>]*>/gi, "\n• ")
		.replace(/<br\s*\/?>|<\/(p|h\d|ul|ol|div)>/gi, "\n")
		.replace(/<[^>]*>/g, "")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, "\"")
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, "&")
		.replace(/[ \t]+\n/g, "\n")
		.replace(/\n{2,}/g, "\n")
		.trim();
	return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}

// ── Download with check (the way "installer") ───────────────

export async function sha512Of(file: string): Promise<string> {
	const hash = createHash("sha512");
	for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
	return hash.digest("base64");
}

/** Refuses a file that is not the one the manifest describes. */
export async function verifyFile(file: string, expected: ManifestFile): Promise<void> {
	if ((await sha512Of(file)) !== expected.sha512) throw new UpdateError("integrity", `${expected.url}: SHA-512 does not match`);
}

/**
 * Downloads to `<target>.part` and gives the file its name only after the
 * SHA-512 is right. Whatever goes wrong, no half or foreign installer stays
 * behind. A file that is already there and right is taken as it is.
 */
export async function downloadVerified(
	url: string,
	expected: ManifestFile,
	target: string,
	onPercent: (percent: number) => void,
	signal: AbortSignal,
	get: (url: string, init: { signal: AbortSignal }) => Promise<Response> = fetch,
): Promise<void> {
	if (await stat(target).then(() => true, () => false)) {
		if ((await sha512Of(target)) === expected.sha512) return;
	}
	const part = `${target}.part`;
	try {
		const response = await get(url, { signal });
		if (!response.ok || !response.body) throw new UpdateError("download", `${url}: HTTP ${response.status}`);
		const total = expected.size ?? Number(response.headers.get("content-length") ?? 0);
		const hash = createHash("sha512");
		let bytes = 0;
		const measure = new Transform({
			transform(chunk: Buffer, _encoding, done) {
				bytes += chunk.length;
				if (expected.size && bytes > expected.size) return done(new UpdateError("integrity", `${expected.url}: longer than announced`));
				hash.update(chunk);
				if (total) onPercent(Math.floor((bytes / total) * 100));
				done(null, chunk);
			},
		});
		await pipeline(Readable.fromWeb(response.body as never), measure, createWriteStream(part), { signal });
		if (hash.digest("base64") !== expected.sha512) throw new UpdateError("integrity", `${expected.url}: SHA-512 does not match`);
		await rename(part, target);
	} catch (error) {
		await rm(part, { force: true });
		throw error;
	}
}

// ── The sequence ────────────────────────────────────────────

const OFFLINE = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_NETWORK_|ERR_CONNECTION_|ERR_ADDRESS_UNREACHABLE|UND_ERR_(CONNECT_TIMEOUT|SOCKET)/;

/** Offline and a wrong checksum have their own message, wherever they come up. */
export function problemOf(error: unknown, otherwise: UpdateProblem): UpdateProblem {
	if (error instanceof UpdateError) return error.problem;
	const { message, code, cause } = (error ?? {}) as { message?: string; code?: string; cause?: { code?: string } };
	const text = `${code ?? ""} ${cause?.code ?? ""} ${message ?? ""}`;
	if (/CHECKSUM_MISMATCH|checksum mismatch/i.test(text)) return "integrity";
	return OFFLINE.test(text) ? "offline" : otherwise;
}

export interface UpdatePort {
	current: string;
	way: UpdateWay;
	/** The newer version, or null if this is the newest. */
	check(): Promise<Offer | null>;
	download(offer: Offer, onPercent: (percent: number) => void, signal: AbortSignal): Promise<void>;
	/** Ends the app if it works. */
	install(offer: Offer): Promise<void>;
	changed(state: DesktopUpdateState): void;
	log?(message: string): void;
}

export class Updates {
	private offer: Offer | null = null;
	private abort: AbortController | null = null;
	private now: DesktopUpdateState;
	private quiet = false;

	constructor(private readonly port: UpdatePort) {
		this.now = { phase: "idle", way: port.way, current: port.current };
	}

	get state(): DesktopUpdateState {
		return this.now;
	}

	private set(phase: DesktopUpdateState["phase"], more: Partial<DesktopUpdateState> = {}): void {
		const about = this.offer ? { version: this.offer.version, releaseDate: this.offer.releaseDate, notes: this.offer.notes } : {};
		this.now = { phase, way: this.port.way, current: this.port.current, ...about, ...more };
		this.port.changed(this.now);
	}

	private fail(error: unknown, otherwise: UpdateProblem): void {
		this.port.log?.(`update: ${error instanceof Error ? error.message : String(error)}`);
		this.set("problem", { problem: problemOf(error, otherwise) });
	}

	/** Only looks. `quiet` (at start): a failure is no news — the app needs no server. */
	async check(quiet = false): Promise<void> {
		if (this.now.phase === "checking") {
			// Asked while the look at start is still under way: now the answer is wanted.
			if (!quiet) this.quiet = false;
			return;
		}
		if (["downloading", "ready"].includes(this.now.phase)) return;
		this.quiet = quiet;
		this.offer = null;
		this.set("checking");
		try {
			this.offer = await this.port.check();
			this.set(this.offer ? "available" : "current");
		} catch (error) {
			if (this.quiet) {
				this.port.log?.(`update: ${error instanceof Error ? error.message : String(error)}`);
				this.set("idle");
			} else this.fail(error, "check");
		}
	}

	/** Second step, asked for by the operator. Also the retry after a failed download. */
	async download(): Promise<void> {
		const { offer } = this;
		if (!offer || this.port.way === "page" || !["available", "problem"].includes(this.now.phase)) return;
		const abort = new AbortController();
		this.abort = abort;
		this.set("downloading", { percent: 0 });
		try {
			await this.port.download(offer, (percent) => {
				const whole = Math.min(100, Math.max(0, Math.floor(percent)));
				if (this.now.phase === "downloading" && whole !== this.now.percent) this.set("downloading", { percent: whole });
			}, abort.signal);
			this.set("ready");
		} catch (error) {
			if (abort.signal.aborted) this.set("available");
			else this.fail(error, "download");
		} finally {
			this.abort = null;
		}
	}

	cancel(): void {
		this.abort?.abort();
	}

	/** Third step, asked for by the operator: ends the app, and with it the intercom. */
	async install(): Promise<void> {
		if (!this.offer || this.now.phase !== "ready") return;
		try {
			await this.port.install(this.offer);
		} catch (error) {
			this.fail(error, "install");
		}
	}

	/** The installer gave up after the app was told to end. */
	installFailed(error: unknown): void {
		if (this.now.phase === "ready") this.fail(error, "install");
	}
}
