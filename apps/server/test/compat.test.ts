// Access keys, numeric ids and target mapping of the talktome compatibility layer.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { CoreState } from "@broadcast/shared";
import { CompatStore, TokenStore, createFailureLimiter, generateAccessKey } from "../src/compat/accessKeys.ts";
import { userTargets } from "../src/compat/talktome.ts";

const dir = () => mkdtempSync(path.join(tmpdir(), "intercom-compat-"));

test("access keys: typeable, hashed on disk, checked without regard to case", async () => {
	const keys = new Set(Array.from({ length: 200 }, generateAccessKey));
	assert.equal(keys.size, 200);
	for (const key of keys) assert.match(key, /^([a-hjkmnp-z2-9]{5}-){4}[a-hjkmnp-z2-9]{5}$/, "no 0/o/1/i/l");

	const data = dir();
	const store = new CompatStore(data);
	assert.equal(store.verifyKey("u1", "anything"), false, "no key, no login");
	assert.equal(store.verifyKey("u1", ""), false);
	const key = await store.issueKey("u1");
	assert.equal(store.verifyKey("u1", key), true);
	assert.equal(store.verifyKey("u1", ` ${key.toUpperCase()} `), true);
	assert.equal(store.verifyKey("u1", `${key}x`), false);
	assert.equal(store.verifyKey("u2", key), false, "a key belongs to one user");
	assert.equal(store.verifyKey("u1", undefined), false);
	assert.equal(store.verifyKey("u1", "x".repeat(5000)), false);

	const onDisk = readFileSync(path.join(data, "compat.json"), "utf8");
	assert.ok(!onDisk.includes(key), "the key itself is never written");

	const again = new CompatStore(data);
	assert.equal(again.verifyKey("u1", key), true, "survives a restart");
	const replaced = await again.issueKey("u1");
	assert.equal(again.verifyKey("u1", key), false, "a new key replaces the old one");
	assert.equal(again.verifyKey("u1", replaced), true);
	assert.deepEqual(again.keyHolders().map((item) => item.userId), ["u1"]);
	assert.equal(await again.revokeKey("u1"), true);
	assert.equal(await again.revokeKey("u1"), false);
	assert.equal(again.verifyKey("u1", replaced), false);
});

test("numeric ids are stable across restarts and never reused", async () => {
	const data = dir();
	const store = new CompatStore(data);
	const a = store.idOf("users", "user-a");
	const ch = store.idOf("channels", "ch1");
	assert.equal(store.idOf("users", "user-a"), a);
	assert.notEqual(a, ch, "one number space: a user is never mistaken for a channel");
	assert.equal(store.textIdOf("channels", String(ch)), "ch1", "clients send ids as numbers or strings");
	assert.equal(store.textIdOf("channels", a), undefined);
	await store.flushed();
	const again = new CompatStore(data);
	assert.equal(again.idOf("users", "user-a"), a);
	assert.ok(again.idOf("users", "user-b") > Math.max(a, ch));
});

test("tokens expire and die with the key; failed logins are limited", () => {
	const tokens = new TokenStore();
	const token = tokens.issue("u1", 1000);
	assert.equal(tokens.userOf(token, 2000), "u1");
	assert.equal(tokens.userOf(token, 1000 + TokenStore.LIFETIME_MS), undefined);
	assert.equal(tokens.userOf("nope"), undefined);
	assert.equal(tokens.userOf({ token }), undefined);
	const other = tokens.issue("u1");
	tokens.revokeUser("u1");
	assert.equal(tokens.userOf(other), undefined);

	const limiter = createFailureLimiter(3, 1000);
	for (let i = 0; i < 3; i += 1) {
		assert.equal(limiter.blocked("a", 0), false);
		limiter.failed("a", 0);
	}
	assert.equal(limiter.blocked("a", 500), true);
	assert.equal(limiter.blocked("b", 500), false, "per address");
	assert.equal(limiter.blocked("a", 1001), false, "the window passes");
});

test("targets: the user's channels in config order, Program as a listen-only feed", () => {
	const store = new CompatStore(dir());
	const state = {
		channels: {
			ch1: { id: "ch1", name: "DIR", color: "", type: "group" },
			ch2: { id: "ch2", name: "CAM", color: "", type: "group" },
			ch3: { id: "ch3", name: "AUDIO", color: "", type: "group" },
			__sys_program__: { id: "__sys_program__", name: "Program", color: "", type: "program" },
		},
	} as unknown as CoreState;
	const user = { permissions: { talkChannelIds: ["ch2", "__sys_program__"], listenChannelIds: ["ch1", "ch2", "__sys_program__"] } } as any;
	const targets = userTargets(state, store, user);
	assert.deepEqual(
		targets.map((t) => [t.name, t.targetType, t.canTalk]),
		[
			["DIR", "conference", false],
			["CAM", "conference", true],
			["Program", "feed", false],
		],
		"listen-only stays listen-only, and nobody talks on a feed even with the right",
	);
	assert.deepEqual(targets.map((t) => t.position), [0, 1, 2]);
});
