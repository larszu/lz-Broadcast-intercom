// The admin's door: password, sessions, control key, and the mDNS record.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ADMIN_SESSION_MS, AdminStore, passwordProblem } from "../src/auth.ts";
import { announcementTxt } from "../src/discovery.ts";

const dir = () => mkdtempSync(path.join(tmpdir(), "intercom-admin-"));

test("no password until one is set; hashed on disk; sessions end with a new password", async () => {
	const data = dir();
	const store = new AdminStore(data);
	assert.equal(store.configured, false);
	assert.equal(store.checkPassword(""), false);
	assert.equal(store.checkPassword("admin"), false, "there is no default");
	assert.match(passwordProblem("short")!, /at least 10/);
	assert.equal(passwordProblem("long-enough-pw"), null);

	await store.setPassword("long-enough-pw");
	assert.equal(store.checkPassword("long-enough-pw"), true);
	assert.equal(store.checkPassword("long-enough-pW"), false);
	assert.ok(!readFileSync(path.join(data, "admin.json"), "utf8").includes("long-enough-pw"));
	assert.equal(new AdminStore(data).checkPassword("long-enough-pw"), true, "survives a restart");

	const session = store.openSession(1000);
	assert.equal(store.sessionValid(session, 2000), true);
	assert.equal(store.sessionValid(session, 1000 + ADMIN_SESSION_MS), false, "twelve hours");
	assert.equal(store.sessionValid("made-up"), false);
	const other = store.openSession();
	await store.setPassword("another-long-pw");
	assert.equal(store.sessionValid(other), false);
	store.closeSession(undefined);
});

test("a password from the environment is used and never written", async () => {
	const data = dir();
	const store = new AdminStore(data, "from-the-environment");
	assert.equal(store.configured, true);
	assert.equal(store.fromEnvironment, true);
	assert.equal(store.checkPassword("from-the-environment"), true);
	await store.issueControlKey();
	const onDisk = JSON.parse(readFileSync(path.join(data, "admin.json"), "utf8"));
	assert.equal(onDisk.password, undefined);
	assert.throws(() => new AdminStore(dir(), "short"), /at least 10/);
});

test("control key: one at a time, any case, revocable", async () => {
	const store = new AdminStore(dir());
	assert.equal(store.checkControlKey("anything"), false);
	const first = await store.issueControlKey();
	assert.equal(store.checkControlKey(` ${first.toUpperCase()} `), true);
	const second = await store.issueControlKey();
	assert.equal(store.checkControlKey(first), false);
	assert.equal(store.checkControlKey(second), true);
	await store.revokeControlKey();
	assert.equal(store.checkControlKey(second), false);
	assert.equal(store.checkControlKey(["x"]), false);
});

test("mDNS record: ports and fingerprint, each TXT entry within 255 bytes", () => {
	const fingerprint = Array.from({ length: 32 }, () => "AB").join(":");
	const txt = announcementTxt({ port: 4001, tlsPort: 4443, mediaPort: 4002, fingerprint });
	assert.deepEqual(txt, { v: "1", proto: "talktome-1.6.9", tls: "4443", media: "4002", fp: "AB".repeat(32) });
	for (const [key, value] of Object.entries(txt)) assert.ok(`${key}=${value}`.length <= 255);
	assert.deepEqual(announcementTxt({ port: 4001, tlsPort: null, mediaPort: null, fingerprint: null }), { v: "1", proto: "talktome-1.6.9" });
});
