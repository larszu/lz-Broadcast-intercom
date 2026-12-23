// Admin sign-in for the core.
//
// Until now everyone who could reach the port could change everything. From
// here on, changing the system needs the admin: the password is set at first
// start (there is no default), a session lives in an HttpOnly cookie for
// twelve hours, and a separate CONTROL KEY lets Companion press its keys
// without being an admin.
//
// What stays open, on purpose: reading the state, the WebSocket of the
// beltpacks (they come in by invite link) and the talktome login (it has its
// own access keys).
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Express, NextFunction, Request, Response } from "express";
import { atomicWrite } from "./configStore.js";
import { createFailureLimiter, generateAccessKey } from "./compat/accessKeys.js";

export const ADMIN_COOKIE = "lzi_admin";
export const ADMIN_SESSION_MS = 12 * 60 * 60 * 1000;
export const ADMIN_PASSWORD_MIN = 10;

interface Secret {
	salt: string;
	hash: string;
}

interface AdminFile {
	password?: Secret;
	controlKey?: Secret;
}

function seal(value: string): Secret {
	const salt = randomBytes(16);
	return { salt: salt.toString("hex"), hash: scryptSync(value, salt, 32).toString("hex") };
}

function matches(secret: Secret | undefined, candidate: unknown): boolean {
	if (!secret || typeof candidate !== "string" || candidate.length === 0 || candidate.length > 500) return false;
	return timingSafeEqual(scryptSync(candidate, Buffer.from(secret.salt, "hex"), 32), Buffer.from(secret.hash, "hex"));
}

export function passwordProblem(password: unknown): string | null {
	if (typeof password !== "string" || password.length < ADMIN_PASSWORD_MIN) {
		return `The admin password needs at least ${ADMIN_PASSWORD_MIN} characters`;
	}
	return password.length > 200 ? "The admin password is too long" : null;
}

export class AdminStore {
	private data: AdminFile = {};
	private readonly file: string;
	private readonly sessions = new Map<string, number>();
	/**
	 * Digest of the control key once it was accepted, in memory only. The slow
	 * hash blocks the process for tens of milliseconds — too long to run it
	 * for every key press and every announcement while audio passes through.
	 */
	private acceptedKey?: Buffer;
	/** Set when the password comes from the environment: it cannot be changed in the UI. */
	readonly fromEnvironment: boolean;

	constructor(dataDir: string, presetPassword?: string) {
		this.file = path.join(dataDir, "admin.json");
		try {
			this.data = JSON.parse(readFileSync(this.file, "utf8")) as AdminFile;
		} catch {
			// First start.
		}
		this.fromEnvironment = Boolean(presetPassword);
		if (presetPassword) {
			const problem = passwordProblem(presetPassword);
			if (problem) throw new Error(`INTERCOM_ADMIN_PASSWORD: ${problem}`);
			// Only in memory: the environment stays the one place it is written down.
			this.data = { ...this.data, password: seal(presetPassword) };
		}
	}

	private save(): Promise<void> {
		const onDisk: AdminFile = this.fromEnvironment ? { controlKey: this.data.controlKey } : this.data;
		return atomicWrite(this.file, JSON.stringify(onDisk, null, 2));
	}

	get configured(): boolean {
		return Boolean(this.data.password);
	}

	async setPassword(password: string): Promise<void> {
		this.data.password = seal(password);
		this.sessions.clear();
		await this.save();
	}

	checkPassword(candidate: unknown): boolean {
		return matches(this.data.password, candidate);
	}

	openSession(now = Date.now()): string {
		const token = randomBytes(32).toString("base64url");
		this.sessions.set(token, now + ADMIN_SESSION_MS);
		return token;
	}

	sessionValid(token: unknown, now = Date.now()): boolean {
		if (typeof token !== "string") return false;
		const expires = this.sessions.get(token);
		if (!expires) return false;
		if (expires <= now) {
			this.sessions.delete(token);
			return false;
		}
		return true;
	}

	closeSession(token: unknown): void {
		if (typeof token === "string") this.sessions.delete(token);
	}

	/** A new control key; the old one stops working. Returned once in clear. */
	async issueControlKey(): Promise<string> {
		const key = generateAccessKey();
		this.data.controlKey = seal(key);
		this.acceptedKey = undefined;
		await this.save();
		return key;
	}

	async revokeControlKey(): Promise<void> {
		delete this.data.controlKey;
		this.acceptedKey = undefined;
		await this.save();
	}

	get hasControlKey(): boolean {
		return Boolean(this.data.controlKey);
	}

	checkControlKey(candidate: unknown): boolean {
		if (typeof candidate !== "string" || !this.data.controlKey) return false;
		const key = candidate.trim().toLowerCase();
		const digest = createHash("sha256").update(key).digest();
		if (this.acceptedKey && timingSafeEqual(this.acceptedKey, digest)) return true;
		if (!matches(this.data.controlKey, key)) return false;
		this.acceptedKey = digest;
		return true;
	}
}

export function cookieValue(req: Request, name: string): string | undefined {
	for (const part of (req.headers.cookie ?? "").split(";")) {
		const [key, ...rest] = part.trim().split("=");
		if (key === name) return decodeURIComponent(rest.join("="));
	}
	return undefined;
}

/** Requests that change nothing or carry their own credentials. */
const OPEN_WRITES: Array<[string, RegExp]> = [
	["POST", /^\/api\/admin\/(setup|login|logout)$/],
	["POST", /^\/api\/v1\/companion\/auth\/login$/],
];
/** What the control key may do: press keys, load a show, announce. */
const CONTROL_ACCESS: Array<[string, RegExp]> = [
	["POST", /^\/api\/control\/action$/],
	["PATCH", /^\/api\/devices\/[^/]+\/audio$/],
	["POST", /^\/api\/configs\/load$/],
	["POST", /^\/api\/announce$/],
	["DELETE", /^\/api\/announce\/[^/]+$/],
	["GET", /^\/api\/announce\/[^/]+$/],
];
/** Reads that show more than the running state. */
const ADMIN_READS = [/^\/api\/fs\//, /^\/api\/access-keys$/, /^\/api\/transcript(\/|$)/, /^\/api\/announce\//];

/** The control key comes as `x-api-key` or as a bearer token. */
function controlKeyOf(req: Request): string | undefined {
	const header = req.headers.authorization;
	if (header && /^bearer /i.test(header)) return header.slice(7);
	const key = req.headers["x-api-key"];
	return typeof key === "string" ? key : undefined;
}

/**
 * The path as the routes understand it: Express finds `/API/users` and
 * `/api/users/` just as well. A guard that compares letter by letter lets
 * exactly those spellings through.
 */
const routePath = (req: Request) => req.path.toLowerCase().replace(/\/+$/, "");

const listed = (list: Array<[string, RegExp]>, req: Request) => list.some(([method, pattern]) => method === req.method && pattern.test(routePath(req)));

export function attachAdmin(app: Express, store: AdminStore, event: (text: string) => void) {
	const limiter = createFailureLimiter();
	const isAdmin = (req: Request) => store.sessionValid(cookieValue(req, ADMIN_COOKIE));

	const setCookie = (req: Request, res: Response, token: string, maxAgeMs: number) => {
		const secure = req.secure ? "; Secure" : "";
		res.setHeader("Set-Cookie", `${ADMIN_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure}`);
	};

	// The guard. Registered before every route.
	app.use((req: Request, res: Response, next: NextFunction) => {
		if (!routePath(req).startsWith("/api/")) return next();
		const write = req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS";
		const needsAdmin = write ? !listed(OPEN_WRITES, req) : ADMIN_READS.some((pattern) => pattern.test(routePath(req)));
		if (!needsAdmin || isAdmin(req)) return next();
		if (listed(CONTROL_ACCESS, req) && store.checkControlKey(controlKeyOf(req))) return next();
		res.status(401).json({
			ok: false,
			error: store.configured ? "Admin sign-in required" : "Set the admin password first",
			adminConfigured: store.configured,
		});
	});

	app.get("/api/admin/status", (req, res) => {
		res.json({
			configured: store.configured,
			loggedIn: isAdmin(req),
			passwordFromEnvironment: store.fromEnvironment,
			controlKey: store.hasControlKey,
			passwordMinLength: ADMIN_PASSWORD_MIN,
		});
	});

	app.post("/api/admin/setup", async (req, res) => {
		if (store.configured) {
			res.status(409).json({ ok: false, error: "The admin password is already set" });
			return;
		}
		const problem = passwordProblem(req.body?.password);
		if (problem) {
			res.status(400).json({ ok: false, error: problem });
			return;
		}
		await store.setPassword(req.body.password);
		setCookie(req, res, store.openSession(), ADMIN_SESSION_MS);
		event("Admin password set");
		res.status(201).json({ ok: true });
	});

	app.post("/api/admin/login", (req, res) => {
		const address = req.ip || req.socket.remoteAddress || "?";
		if (limiter.blocked(address)) {
			res.status(429).json({ ok: false, error: "Too many failed sign-ins. Try again in a minute." });
			return;
		}
		if (!store.checkPassword(req.body?.password)) {
			limiter.failed(address);
			res.status(401).json({ ok: false, error: "Wrong password" });
			return;
		}
		setCookie(req, res, store.openSession(), ADMIN_SESSION_MS);
		res.json({ ok: true });
	});

	app.post("/api/admin/logout", (req, res) => {
		store.closeSession(cookieValue(req, ADMIN_COOKIE));
		setCookie(req, res, "", 0);
		res.json({ ok: true });
	});

	app.put("/api/admin/password", async (req, res) => {
		if (store.fromEnvironment) {
			res.status(409).json({ ok: false, error: "The password comes from INTERCOM_ADMIN_PASSWORD; change it there" });
			return;
		}
		if (!store.checkPassword(req.body?.current)) {
			res.status(401).json({ ok: false, error: "Wrong password" });
			return;
		}
		const problem = passwordProblem(req.body?.next);
		if (problem) {
			res.status(400).json({ ok: false, error: problem });
			return;
		}
		// Every session ends, this one included: sign in again with the new one.
		await store.setPassword(req.body.next);
		setCookie(req, res, store.openSession(), ADMIN_SESSION_MS);
		event("Admin password changed");
		res.json({ ok: true });
	});

	app.post("/api/admin/control-key", async (_req, res) => {
		const key = await store.issueControlKey();
		event("Control key for Companion issued");
		res.status(201).json({ ok: true, key, note: "Shown once. The core keeps only a hash." });
	});

	app.delete("/api/admin/control-key", async (_req, res) => {
		await store.revokeControlKey();
		res.json({ ok: true });
	});
}
