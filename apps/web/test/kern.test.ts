import assert from "node:assert/strict";
import test from "node:test";
import { einladung, kernKandidaten, normalisiereKern } from "../src/lib/kern";

test("address: bare, with port, with scheme, invite link", () => {
	assert.equal(normalisiereKern("192.168.0.10"), "http://192.168.0.10:4001");
	assert.equal(normalisiereKern(" 192.168.0.10:5000 "), "http://192.168.0.10:5000");
	assert.equal(normalisiereKern("https://10.0.0.5:4443/?mode=client"), "https://10.0.0.5:4443");
	assert.equal(normalisiereKern("ftp://10.0.0.5"), null);
	assert.equal(normalisiereKern("   "), null);
});

test("https invite link on the LAN also tries the core's http port", () => {
	assert.deepEqual(kernKandidaten("https://192.168.0.10:4443"), ["https://192.168.0.10:4443", "http://192.168.0.10:4001"]);
	assert.deepEqual(kernKandidaten("https://intercom.local:5442"), ["https://intercom.local:5442", "http://intercom.local:5000"]);
	assert.deepEqual(kernKandidaten("https://100.64.0.1"), ["https://100.64.0.1", "http://100.64.0.1:4001"]);
});

test("no silent downgrade outside the LAN, http stays as entered", () => {
	for (const fremd of ["https://intercom.example.com", "https://8.8.8.8:4443", "https://172.32.0.1:4443"]) {
		assert.deepEqual(kernKandidaten(fremd), [fremd]);
	}
	assert.deepEqual(kernKandidaten("http://192.168.0.10:4001"), ["http://192.168.0.10:4001"]);
});

test("identity comes only from a link that carries one", () => {
	assert.deepEqual(einladung("https://10.0.0.5:4443/?mode=client"), {});
	assert.deepEqual(einladung("http://10.0.0.5:4001/?deviceId=cam-1&label=Kamera%201"), { deviceId: "cam-1", label: "Kamera 1" });
	assert.deepEqual(einladung("10.0.0.5"), {});
});
