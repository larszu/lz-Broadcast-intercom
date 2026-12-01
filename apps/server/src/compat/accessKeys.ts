// Access keys and numeric ids for clients that speak the talktome protocol.
//
// talktome clients log in with a user name and a password and address users
// and conferences by number. This core has neither: users have text ids and
// nobody signs in. So:
//
//   * A user gets an ACCESS KEY that the admin generates. It is shown once and
//     kept only as a scrypt hash. There is no default account and no default
//     password — a core nobody generated a key on accepts no talktome client.
//   * Users and channels get stable numbers, handed out on first use.
//
// Both live in `compat.json` in the data directory, NOT in the show config:
// the config is broadcast to every connected client, hashes included.
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { atomicWrite } from "../configStore.js";

interface StoredKey {
	salt: string;
	hash: string;
	createdAt: number;
}

interface CompatFile {
	next: number;
	ids: { users: Record<string, number>; channels: Record<string, number> };
	keys: Record<string, StoredKey>;
}

const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // no 0/o, 1/i/l: typed by hand on a Pi

/** 25 characters in five groups, about 124 bits. */
export function generateAccessKey(): string {
	const bytes = randomBytes(25);
	const chars = [...bytes].map((byte) => ALPHABET[byte % ALPHABET.length]);
	return [0, 5, 10, 15, 20].map((start) => chars.slice(start, start + 5).join("")).join("-");
}

function hashKey(key: string, salt: Buffer): Buffer {
	return scryptSync(key.trim().toLowerCase(), salt, 32);
}

export class CompatStore {
	private data: CompatFile = { next: 1, ids: { users: {}, channels: {} }, keys: {} };
	private readonly file: string;
	private writing: Promise<void> = Promise.resolve();

	constructor(dataDir: string) {
		this.file = path.join(dataDir, "compat.json");
		try {
			const raw = JSON.parse(readFileSync(this.file, "utf8")) as Partial<CompatFile>;
			this.data = {
				next: Number(raw.next) || 1,
				ids: { users: raw.ids?.users ?? {}, channels: raw.ids?.channels ?? {} },
				keys: raw.keys ?? {},
			};
		} catch {
			// First start: nothing stored yet.
		}
	}

	private save(): Promise<void> {
		this.writing = this.writing.catch(() => undefined).then(() => atomicWrite(this.file, JSON.stringify(this.data, null, 2)));
		return this.writing;
	}

	/** The stable number of a user or channel; handed out on first use. */
	idOf(kind: "users" | "channels", textId: string): number {
		const known = this.data.ids[kind][textId];
		if (known) return known;
		const id = this.data.next;
		this.data.next += 1;
		this.data.ids[kind][textId] = id;
		void this.save();
		return id;
	}

	textIdOf(kind: "users" | "channels", id: unknown): string | undefined {
		const wanted = Number(id);
		return Object.entries(this.data.ids[kind]).find(([, value]) => value === wanted)?.[0];
	}

	/** Creates or replaces the user's key. The return value is the only time it exists in clear. */
	async issueKey(userId: string): Promise<string> {
		const key = generateAccessKey();
		const salt = randomBytes(16);
		this.data.keys[userId] = { salt: salt.toString("hex"), hash: hashKey(key, salt).toString("hex"), createdAt: Date.now() };
		await this.save();
		return key;
	}

	async revokeKey(userId: string): Promise<boolean> {
		if (!this.data.keys[userId]) return false;
		delete this.data.keys[userId];
		await this.save();
		return true;
	}

	hasKey(userId: string): boolean {
		return Boolean(this.data.keys[userId]);
	}

	keyHolders(): Array<{ userId: string; createdAt: number }> {
		return Object.entries(this.data.keys).map(([userId, key]) => ({ userId, createdAt: key.createdAt }));
	}

	verifyKey(userId: string, candidate: unknown): boolean {
		const stored = this.data.keys[userId];
		if (!stored || typeof candidate !== "string" || candidate.length > 200) return false;
		const expected = Buffer.from(stored.hash, "hex");
		return timingSafeEqual(hashKey(candidate, Buffer.from(stored.salt, "hex")), expected);
	}

	/** For tests: wait until everything is on disk. */
	flushed(): Promise<void> {
		return this.writing;
	}
}

/** Session tokens of logged-in clients. In memory only: a restart logs everyone out. */
export class TokenStore {
	private readonly tokens = new Map<string, { userId: string; expiresAt: number }>();
	static readonly LIFETIME_MS = 12 * 60 * 60 * 1000;

	issue(userId: string, now = Date.now()): string {
		const token = randomBytes(32).toString("base64url");
		this.tokens.set(token, { userId, expiresAt: now + TokenStore.LIFETIME_MS });
		return token;
	}

	userOf(token: unknown, now = Date.now()): string | undefined {
		if (typeof token !== "string") return undefined;
		const entry = this.tokens.get(token);
		if (!entry) return undefined;
		if (entry.expiresAt <= now) {
			this.tokens.delete(token);
			return undefined;
		}
		return entry.userId;
	}

	revokeUser(userId: string): void {
		for (const [token, entry] of this.tokens) {
			if (entry.userId === userId) this.tokens.delete(token);
		}
	}
}

/** At most `limit` failures per address and minute. */
export function createFailureLimiter(limit = 10, windowMs = 60_000) {
	const failures = new Map<string, { count: number; resetAt: number }>();
	return {
		blocked(address: string, now = Date.now()): boolean {
			const entry = failures.get(address);
			return Boolean(entry && entry.resetAt > now && entry.count >= limit);
		},
		failed(address: string, now = Date.now()): void {
			const entry = failures.get(address);
			if (!entry || entry.resetAt <= now) failures.set(address, { count: 1, resetAt: now + windowMs });
			else entry.count += 1;
		},
	};
}
