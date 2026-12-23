/**
 * Headless smoke test for the LZ Broadcast Intercom core.
 *
 * Exercises the REST API, the Companion control endpoint and the WebSocket
 * protocol against a running core — no browser required.
 *
 * Usage:
 *   npm run dev:server          # in one terminal
 *   npm run test:smoke          # in another  (BASE=http://host:port to override)
 */
import { ADMIN_PASSWORD, plainFetch } from "./lib/admin-session.mjs";
import { toneWav } from "./lib/tone-wav.mjs";
import WebSocket from "ws";
import dgram from "node:dgram";
import http from "node:http";

const BASE = process.env.BASE || "http://localhost:4001";
let pass = 0,
	fail = 0;
const results = [];

function check(name, cond, detail = "") {
	if (cond) {
		pass++;
		results.push(`  ✓  ${name}`);
	} else {
		fail++;
		results.push(`  ✗  ${name}${detail ? ` — ${detail}` : ""}`);
	}
}

async function api(method, path, body) {
	const res = await fetch(BASE + path, {
		method,
		headers: { "Content-Type": "application/json" },
		body: body ? JSON.stringify(body) : undefined,
	});
	let json = null;
	try {
		json = await res.json();
	} catch {}
	return { status: res.status, json };
}

async function wsOpen() {
	const ws = new WebSocket(BASE.replace(/^http/, "ws") + "/ws");
	// On a busy machine the first message comes in one packet with the
	// handshake, and then before the caller can listen: `nextMsg` gets it here.
	ws.early = [];
	const keep = (raw) => ws.early.push(raw);
	ws.on("message", keep);
	await new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("ws open timeout")), 4000);
		ws.on("open", () => {
			clearTimeout(timer);
			resolve();
		});
		ws.on("error", reject);
	});
	ws.off("message", keep);
	return ws;
}

function nextMsg(ws, predicate, timeoutMs = 3000) {
	for (const raw of ws.early.splice(0)) {
		const msg = JSON.parse(raw.toString());
		if (!predicate || predicate(msg)) return Promise.resolve(msg);
	}
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("ws message timeout")), timeoutMs);
		function handler(raw) {
			const msg = JSON.parse(raw.toString());
			if (!predicate || predicate(msg)) {
				clearTimeout(timer);
				ws.off("message", handler);
				resolve(msg);
			}
		}
		ws.on("message", handler);
	});
}

/** Collects a response that stays open. */
function readAll(res) {
	const got = { text: "", ended: false };
	void (async () => {
		const decoder = new TextDecoder();
		for await (const chunk of res.body) got.text += decoder.decode(chunk, { stream: true });
	})().catch(() => {}).finally(() => (got.ended = true));
	return got;
}

async function waitFor(fn, timeoutMs = 5000) {
	for (const until = Date.now() + timeoutMs; Date.now() < until; await new Promise((r) => setTimeout(r, 20))) if (fn()) return true;
	return false;
}

async function run() {
	// ── State + defaults ──
	const state = await api("GET", "/api/state");
	check("GET /api/state → 200", state.status === 200, `status ${state.status}`);
	check(
		"state has 3 system channels",
		state.json?.channels?.__sys_announcement__ &&
			state.json?.channels?.__sys_emergency__ &&
			state.json?.channels?.__sys_program__,
	);
	check(
		"state has a default admin user",
		Object.values(state.json?.users || {}).some((u) => u.role === "admin"),
	);

	// ── Users ──
	const created = await api("POST", "/api/users", { id: "user-smoke", name: "Smoke Op", role: "operator" });
	check("POST /api/users → 200", created.status === 200 && created.json?.ok);
	check("duplicate user rejected", (await api("POST", "/api/users", { id: "user-smoke" })).status === 400);
	const patched = await api("PATCH", "/api/users/user-smoke", { name: "Renamed" });
	check("PATCH user name", patched.json?.user?.name === "Renamed");

	// ── Advanced Call Behavior ──
	check("new user has default callBehavior", created.json?.user?.callBehavior?.replyMode === "ptt");
	const cbPatch = await api("PATCH", "/api/users/user-smoke", {
		callBehavior: { replyMode: "latch", activeTimeSec: 1, priorityDimDb: -999, isolate: true },
	});
	check("PATCH callBehavior replyMode", cbPatch.json?.user?.callBehavior?.replyMode === "latch");
	check("PATCH callBehavior clamps priorityDimDb to -60", cbPatch.json?.user?.callBehavior?.priorityDimDb === -60);
	check("PATCH callBehavior isolate flag", cbPatch.json?.user?.callBehavior?.isolate === true);
	check("PATCH callBehavior activeTimeSec", cbPatch.json?.user?.callBehavior?.activeTimeSec === 1);

	// ── Channels / Groups / Profiles ──
	const chan = await api("POST", "/api/channels", { id: "chSmoke", name: "SMOKE", color: "#123456" });
	check("POST /api/channels → 200", chan.status === 200 && chan.json?.state?.channels?.chSmoke);
	const grp = await api("POST", "/api/groups", { name: "Smoke Team" });
	check("POST /api/groups → 201", grp.status === 201 && grp.json?.group?.id);
	const prof = await api("POST", "/api/profiles", { userId: "user-smoke", name: "Preset" });
	check("POST /api/profiles → 201", prof.status === 201 && prof.json?.profile?.id);

	// ── Devices ──
	const dev = await api("POST", "/api/devices", {
		id: "bp-smoke-1",
		label: "Smoke BP",
		transport: "ethernet",
		channelIds: ["ch1", "chSmoke"],
	});
	check("POST /api/devices → 200", dev.status === 200 && dev.json?.state?.devices?.["bp-smoke-1"]);

	// ── Companion control endpoint ──
	check("control ptt_start → 200", (await api("POST", "/api/control/action", { action: "ptt_start", deviceId: "bp-smoke-1", slotIndex: 0 })).status === 200);
	check("ptt_start set talkChannelId", Boolean((await api("GET", "/api/state")).json?.devices?.["bp-smoke-1"]?.talkChannelId));
	check("control ptt_stop → 200", (await api("POST", "/api/control/action", { action: "ptt_stop", deviceId: "bp-smoke-1", slotIndex: 0 })).status === 200);
	check("ptt_stop cleared talkChannelId", !(await api("GET", "/api/state")).json?.devices?.["bp-smoke-1"]?.talkChannelId);
	check("control volume_up → 200", (await api("POST", "/api/control/action", { action: "volume_up", deviceId: "bp-smoke-1" })).status === 200);
	check("control mute_input → 200", (await api("POST", "/api/control/action", { action: "mute_input", deviceId: "bp-smoke-1" })).status === 200);
	check("control emergency_start → 200", (await api("POST", "/api/control/action", { action: "emergency_start" })).status === 200);
	check("control missing action → 400", (await api("POST", "/api/control/action", {})).status === 400);
	check("control unknown device → 404", (await api("POST", "/api/control/action", { action: "ptt_start", deviceId: "nope" })).status === 404);

	// ── A show saved while somebody talks ──
	const ptt = (action) => api("POST", "/api/control/action", { action, deviceId: "bp-smoke-1", slotIndex: 0 });
	const talking = async () => (await api("GET", "/api/state")).json?.devices?.["bp-smoke-1"]?.talkChannelId;
	const before = (await api("GET", "/api/state")).json?.activeConfig?.name;
	await ptt("ptt_start");
	const talkedOn = await talking();
	await api("POST", "/api/configs/save", { name: "smoke-talk" });
	await api("POST", "/api/configs/load", { name: "smoke-talk" });
	check("loading a show does not cut off who is talking", Boolean(talkedOn) && (await talking()) === talkedOn);
	await ptt("ptt_stop");
	await api("POST", "/api/configs/load", { name: "smoke-talk" });
	check("loading a show opens no talk that was open when it was saved", !(await talking()));
	await api("POST", "/api/configs/save", { name: before });
	check("the show for this check is gone again", (await api("DELETE", "/api/configs/smoke-talk")).status === 200);

	// ── Misc endpoints ──
	check("GET /api/network/hosts → 200", (await api("GET", "/api/network/hosts")).status === 200);
	check("GET /api/transcription/status → 200", (await api("GET", "/api/transcription/status")).status === 200);
	const pbPatch = await api("PATCH", "/api/audio/plugin-bridge", { enabled: true });
	check("PATCH plugin-bridge", pbPatch.json?.pluginBridge?.enabled === true);

	// ── WebSocket lifecycle ──
	const ws = await wsOpen();
	check("WS initial state message", (await nextMsg(ws, (m) => m.type === "state"))?.type === "state");
	ws.send(JSON.stringify({ type: "register_device", payload: { id: "ws-smoke-1", label: "WS BP", transport: "wifi", channelIds: ["ch1"] } }));
	check("WS register_device reflected in state", Boolean((await nextMsg(ws, (m) => m.type === "state" && m.payload?.devices?.["ws-smoke-1"]))?.payload?.devices?.["ws-smoke-1"]));
	ws.send(JSON.stringify({ type: "set_talk", payload: { id: "ws-smoke-1", channelId: "ch1", active: true } }));
	check("WS set_talk produces talk event", /TALK/.test((await nextMsg(ws, (m) => m.type === "event" && /TALK/.test(m.payload?.message || "")))?.payload?.message || ""));

	// ── ActiveTime auto-release (user-smoke has activeTimeSec=1 from PATCH above) ──
	await api("PATCH", "/api/devices/ws-smoke-1/user", { userId: "user-smoke" });
	ws.send(JSON.stringify({ type: "set_talk", payload: { id: "ws-smoke-1", channelId: "ch1", active: true } }));
	await new Promise((r) => setTimeout(r, 300));
	check("talk active before auto-release", Boolean((await api("GET", "/api/state")).json?.devices?.["ws-smoke-1"]?.talkChannelId));
	await new Promise((r) => setTimeout(r, 1200));
	check("talk auto-released after ActiveTime", !(await api("GET", "/api/state")).json?.devices?.["ws-smoke-1"]?.talkChannelId);

	ws.send(JSON.stringify({ type: "direct_call", payload: { fromDeviceId: "ws-smoke-1", toUserId: "user-smoke" } }));
	check("WS direct_call opens temp channel", Boolean(await nextMsg(ws, (m) => m.type === "temp_channel_opened" || (m.type === "state" && m.payload?.temporaryChannels?.length > 0), 4000).catch(() => null)));

	// ── Consent to transcription belongs to the person, not to the beltpack ──
	await api("POST", "/api/users", { id: "user-smoke-b", name: "Next Op", role: "operator" });
	const everything = { talkChannelIds: ["ch1"], listenChannelIds: ["ch1"], transcriptionChannelIds: ["ch1"] };
	for (const id of ["user-smoke", "user-smoke-b"]) await api("PATCH", `/api/users/${id}`, { permissions: everything });
	const consent = async () => JSON.stringify((await api("GET", "/api/state")).json?.devices?.["ws-smoke-1"]?.transcriptionChannelIds);
	const viaWs = async (type, payload) => {
		ws.send(JSON.stringify({ type, payload: { id: "ws-smoke-1", ...payload } }));
		await new Promise((r) => setTimeout(r, 300));
	};
	const agree = () => viaWs("set_transcription_channels", { channelIds: ["ch1"] });
	await agree();
	await api("PATCH", "/api/devices/ws-smoke-1/user", { userId: "user-smoke" });
	await viaWs("register_device", { label: "WS BP", transport: "wifi", userId: "user-smoke" });
	check("the same person keeps the consent, also after a reconnect", (await consent()) === '["ch1"]', await consent());
	const handOver = {
		"PATCH …/user": () => api("PATCH", "/api/devices/ws-smoke-1/user", { userId: "user-smoke-b" }),
		"PATCH device": () => api("PATCH", "/api/devices/ws-smoke-1", { userId: "user-smoke", transcriptionChannelIds: ["ch1"] }),
		"set_user": () => viaWs("set_user", { userId: "user-smoke-b" }),
		"register_device": () => viaWs("register_device", { label: "WS BP", transport: "wifi", userId: "user-smoke" }),
	};
	for (const [way, change] of Object.entries(handOver)) {
		await agree();
		const before = await consent();
		await change();
		check(`the next person has not agreed (${way})`, before === '["ch1"]' && (await consent()) === "[]", `${before} -> ${await consent()}`);
	}
	await api("DELETE", "/api/users/user-smoke-b");

	// ── Who is there: connected without heartbeats, gone when the socket closes ──
	const online = async (id) => (await api("GET", "/api/state")).json?.presence?.[id]?.online;
	await api("POST", "/api/devices", { id: "smoke-paper", label: "Never connected" });
	check("a connected station is online without heartbeats", (await online("ws-smoke-1")) === true);
	check("a device that was only typed in is offline", (await online("smoke-paper")) === false);
	await api("DELETE", "/api/devices/smoke-paper");
	await api("PATCH", "/api/devices/ws-smoke-1/user", { userId: "" });
	ws.send(JSON.stringify({ type: "set_talk", payload: { id: "ws-smoke-1", channelId: "ch1", active: true } }));
	await new Promise((r) => setTimeout(r, 200));
	ws.close();
	await new Promise((r) => setTimeout(r, 300));
	const lost = (await api("GET", "/api/state")).json;
	check("a closed connection is offline at once", lost?.presence?.["ws-smoke-1"]?.online === false);
	check("…and a short dropout does not end the talk", lost?.devices?.["ws-smoke-1"]?.talkChannelId === "ch1", JSON.stringify(lost?.devices?.["ws-smoke-1"]?.talkChannelId));
	await new Promise((r) => setTimeout(r, 5500));
	check("a station that stays away no longer talks", !(await api("GET", "/api/state")).json?.devices?.["ws-smoke-1"]?.talkChannelId);

	// ── Intercom-Plan aus dem AV-Planner (B-41.2) ──
	// Der Plan bringt eine Konferenz mit, die es schon gibt ("DIR", hier klein
	// und mit Leerzeichen geschrieben), eine neue, und eine Sprechstelle, die
	// auf der einen spricht und die andere nur hoert. Genau daran haengt der
	// Nutzen: zusammenfuehren statt verdoppeln, und talk/listen getrennt.
	const plan = {
		format: "avplan-intercom",
		version: 1,
		systemName: "Smoke-Anlage",
		exportedAt: "2026-09-05T12:00:00.000Z",
		channels: [
			{ id: "ch-1", name: " dir " },
			{ id: "ch-2", name: "SMOKE-PGM" },
		],
		stations: [
			{
				id: "st-1",
				name: "Smoke Regie",
				memberships: [
					{ channelId: "ch-1", talk: true, listen: true },
					{ channelId: "ch-2", talk: false, listen: true },
					// Verweis auf eine Konferenz, die die Datei nicht definiert.
					{ channelId: "ch-99", talk: true, listen: true },
				],
			},
		],
		derivedFrom: "Green-GO-Konfiguration.",
	};

	const bad = await api("POST", "/api/plan/preview", { plan: { format: "etwas-anderes" } });
	check("plan preview rejects a foreign format → 400", bad.status === 400);

	const vorher = (await api("GET", "/api/state")).json;
	const pv = await api("POST", "/api/plan/preview", { plan });
	check("plan preview → 200", pv.status === 200);
	check("preview merges the existing channel by name", pv.json?.diff?.channels?.unchanged?.some((c) => /dir/i.test(c.name)));
	check("preview lists the new channel", pv.json?.diff?.channels?.added?.some((c) => c.name === "SMOKE-PGM"));
	check("preview lists the new station", pv.json?.diff?.users?.added?.some((u) => u.name === "Smoke Regie"));
	check("preview keeps what the plan does not name", (pv.json?.diff?.channels?.keptOutsidePlan?.length ?? 0) > 0);
	check("preview reports the dangling membership", pv.json?.diff?.danglingMemberships?.length === 1);
	check("preview passes derivedFrom through", /Green-GO/.test(pv.json?.diff?.derivedFrom || ""));
	// Der Abgleich ist eine Vorschau. Aendert er etwas, ist er keine.
	const nachher = (await api("GET", "/api/state")).json;
	check("preview changes nothing", JSON.stringify(vorher?.channels) === JSON.stringify(nachher?.channels));

	const ap = await api("POST", "/api/plan/apply", { plan });
	check("plan apply → 200", ap.status === 200);
	const nachApply = (await api("GET", "/api/state")).json;
	const pgm = Object.values(nachApply?.channels ?? {}).find((c) => c.name === "SMOKE-PGM");
	const dir = Object.values(nachApply?.channels ?? {}).find((c) => /^dir$/i.test(c.name));
	const regie = Object.values(nachApply?.users ?? {}).find((u) => u.name === "Smoke Regie");
	check("apply created the new channel", Boolean(pgm));
	check("apply did not duplicate the existing channel", Object.values(nachApply?.channels ?? {}).filter((c) => /^dir$/i.test(c.name)).length === 1);
	check("apply created the station", Boolean(regie));
	check("station talks only where the plan says so", regie && dir && pgm
		&& regie.permissions.talkChannelIds.includes(dir.id)
		&& !regie.permissions.talkChannelIds.includes(pgm.id));
	check("station listens on both", regie && dir && pgm
		&& regie.permissions.listenChannelIds.includes(dir.id)
		&& regie.permissions.listenChannelIds.includes(pgm.id));
	check("apply kept the system channels", Boolean(nachApply?.channels?.__sys_emergency__));
	check("apply kept the devices it does not know about", Boolean(nachApply?.devices?.["bp-smoke-1"]));

	// Zweiter Lauf derselben Datei: nichts darf sich verdoppeln. Das ist der
	// Fall, der bei einem Zusammenfuehren ueber die Datei-Id kaputtginge.
	const zweite = await api("POST", "/api/plan/apply", { plan });
	check("second apply → 200", zweite.status === 200);
	const nachZwei = (await api("GET", "/api/state")).json;
	check("second apply adds nothing", Object.keys(nachZwei?.channels ?? {}).length === Object.keys(nachApply?.channels ?? {}).length
		&& Object.keys(nachZwei?.users ?? {}).length === Object.keys(nachApply?.users ?? {}).length);
	check("second apply keeps the same channel colour", pgm && Object.values(nachZwei?.channels ?? {}).find((c) => c.name === "SMOKE-PGM")?.color === pgm.color);

	if (pgm) await api("DELETE", `/api/channels/${pgm.id}`);
	if (regie) await api("DELETE", `/api/users/${regie.id}`);

	// ── Transcript: settings, bookmarks and export ──
	// Speech needs a Vosk model, which CI does not have; a bookmark goes into
	// the same log, so it proves the export path end to end.
	const mark = await api("POST", "/api/transcript/bookmark", { note: "SMOKE cue 34 late" });
	check("bookmark → 200", mark.status === 200 && mark.json?.entry?.kind === "bookmark");
	check("bookmark stays out of the state every station receives", !JSON.stringify((await api("GET", "/api/state")).json).includes("SMOKE cue 34 late"));
	const tj = await api("GET", "/api/transcript");
	check("transcript lists the bookmark", (tj.json?.entries ?? []).some((e) => e.text === "SMOKE cue 34 late"));
	const txt = await fetch(`${BASE}/api/transcript?format=txt`);
	check("transcript TXT is an attachment", /attachment; filename="transcript-.*\.txt"/.test(txt.headers.get("content-disposition") ?? "") && (await txt.text()).includes("BOOKMARK: SMOKE cue 34 late"));
	const srt = await (await fetch(`${BASE}/api/transcript?format=srt`)).text();
	check("transcript SRT has a cue with timing", /^1\n00:00:00,000 --> 00:00:0\d,\d{3}\nBOOKMARK: /m.test(srt));
	check("transcript rejects an unknown format", (await fetch(`${BASE}/api/transcript?format=doc`)).status === 400);
	// Off until the admin allows it, and nothing stays for good.
	const transcription = async () => (await api("GET", "/api/state")).json?.transcription;
	check("transcription is off by default", (await transcription())?.enabled === false);
	check("a retention period of 0 or 1000 hours → 400", (await api("PATCH", "/api/transcription/settings", { retentionHours: 0 })).status === 400
		&& (await api("PATCH", "/api/transcription/settings", { retentionHours: 1000 })).status === 400);
	check("transcription switches on, the retention period stays", (await api("PATCH", "/api/transcription/settings", { enabled: true })).status === 200
		&& JSON.stringify(await transcription()) === JSON.stringify({ enabled: true, retentionHours: 24 }));
	check("…and off again", (await api("PATCH", "/api/transcription/settings", { enabled: false })).json?.transcription?.enabled === false);
	check("transcript clears", (await api("DELETE", "/api/transcript")).status === 200 && ((await api("GET", "/api/transcript")).json?.entries ?? []).length === 0);

	// ── Browser beltpack as PWA ──
	// Only when the core serves a web build (CI builds before the smoke test);
	// in a dev run without apps/web/dist the files are not there to serve.
	const mf = await fetch(`${BASE}/manifest.webmanifest`);
	if (mf.ok) {
		const m = await mf.json().catch(() => null);
		check("manifest starts the beltpack", m?.start_url === "/?mode=client" && m?.display === "standalone");
		check("manifest icons are served", (await Promise.all((m?.icons ?? []).map((i) => fetch(BASE + i.src).then((r) => r.ok)))).every(Boolean) && (m?.icons ?? []).length >= 2);
		const sw = await fetch(`${BASE}/sw.js`);
		check("service worker is served as script", sw.ok && /javascript/.test(sw.headers.get("content-type") ?? ""));
	} else {
		results.push("  –  PWA checks skipped (no web build served)");
	}
	// ── Keyword rules → OSC / webhook ──
	// A spoken keyword needs Vosk; the test endpoint sends the same action
	// with a sample line, which is what an operator uses before the show.
	check("rule without keyword → 400", (await api("POST", "/api/automation/rules", { keyword: " ", action: { kind: "osc", host: "127.0.0.1", port: 9, address: "/x" } })).status === 400);
	check("rule with a file: URL → 400", (await api("POST", "/api/automation/rules", { keyword: "go", action: { kind: "webhook", url: "file:///etc/passwd" } })).status === 400);
	const udp = dgram.createSocket("udp4");
	await new Promise((r) => udp.bind(0, "127.0.0.1", r));
	const oscPacket = new Promise((resolve) => { udp.once("message", (m) => resolve(m)); setTimeout(() => resolve(null), 3000); });
	const oscRule = await api("POST", "/api/automation/rules", { keyword: "Stand by", action: { kind: "osc", host: "127.0.0.1", port: udp.address().port, address: "/smoke/cue" } });
	check("OSC rule → 200", oscRule.status === 200 && oscRule.json?.rule?.enabled === true);
	check("rule is in the state", ((await api("GET", "/api/state")).json?.keywordRules ?? []).some((r) => r.keyword === "Stand by"));
	const oscTest = await api("POST", `/api/automation/rules/${oscRule.json?.rule?.id}/test`);
	const packet = await oscPacket;
	udp.close();
	const parts = packet ? packet.toString("utf8").split("\0").filter(Boolean) : [];
	check("OSC test arrives as an OSC message", oscTest.status === 200 && parts[0] === "/smoke/cue" && parts[1] === ",ssss" && parts[2] === "Test: Stand by", parts.join("|"));
	let hookBody = null;
	const hook = http.createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { hookBody = b; res.end("ok"); }); });
	await new Promise((r) => hook.listen(0, "127.0.0.1", r));
	const hookRule = await api("POST", "/api/automation/rules", { keyword: "go", action: { kind: "webhook", url: `http://127.0.0.1:${hook.address().port}/cue` } });
	const hookTest = await api("POST", `/api/automation/rules/${hookRule.json?.rule?.id}/test`);
	hook.close();
	check("webhook test posts the line as JSON", hookTest.status === 200 && JSON.parse(hookBody ?? "{}")?.text === "Test: go");
	check("rule can be switched off", (await api("PATCH", `/api/automation/rules/${hookRule.json?.rule?.id}`, { enabled: false })).json?.rule?.enabled === false);
	check("rules delete", (await api("DELETE", `/api/automation/rules/${oscRule.json?.rule?.id}`)).status === 200 && (await api("DELETE", `/api/automation/rules/${hookRule.json?.rule?.id}`)).status === 200);
	// ── Live captions → OSC ──
	check("caption feed with a port of 0 → 400", (await api("PATCH", "/api/automation/captions", { port: 0 })).status === 400);
	check("caption feed with an unknown channel → 400", (await api("PATCH", "/api/automation/captions", { channelIds: ["nope"] })).status === 400);
	const capUdp = dgram.createSocket("udp4");
	await new Promise((r) => capUdp.bind(0, "127.0.0.1", r));
	const capPacket = new Promise((resolve) => { capUdp.once("message", (m) => resolve(m)); setTimeout(() => resolve(null), 3000); });
	const capSave = await api("PATCH", "/api/automation/captions", { enabled: true, host: "127.0.0.1", port: capUdp.address().port, includeSpeaker: true, channelIds: ["ch1"] });
	check("caption feed saves", capSave.status === 200 && (await api("GET", "/api/state")).json?.captionFeed?.address === "/lzvm/caption");
	const capTest = await api("POST", "/api/automation/captions/test");
	const cap = await capPacket;
	capUdp.close();
	const capParts = cap ? cap.toString("utf8").split("\0").filter(Boolean) : [];
	check("caption test arrives as /lzvm/caption s", capTest.status === 200 && capParts[0] === "/lzvm/caption" && capParts[1] === ",s" && capParts[2] === "Test: Live caption test", capParts.join("|"));
	check("caption feed switches off", (await api("PATCH", "/api/automation/captions", { enabled: false, channelIds: [] })).json?.feed?.enabled === false);
	// ── Revoking a browser beltpack ──
	const rws = await wsOpen();
	await nextMsg(rws, (m) => m.type === "state");
	rws.send(JSON.stringify({ type: "register_device", payload: { id: "web-smokerv", label: "Smoke Phone", transport: "wifi", channelIds: ["ch1"] } }));
	check("browser beltpack registers", Boolean((await nextMsg(rws, (m) => m.type === "state" && m.payload?.devices?.["web-smokerv"]))));
	check("hardware beltpack cannot be revoked", (await api("POST", "/api/devices/bp-smoke-1/revoke")).status === 400);
	check("revoke → 200", (await api("POST", "/api/devices/web-smokerv/revoke")).status === 200);
	let st = (await api("GET", "/api/state")).json;
	check("revoked beltpack is gone and listed", !st?.devices?.["web-smokerv"] && (st?.revokedDeviceIds ?? []).includes("web-smokerv"));
	rws.send(JSON.stringify({ type: "register_device", payload: { id: "web-smokerv", label: "Smoke Phone", transport: "wifi", channelIds: ["ch1"] } }));
	await new Promise((r) => setTimeout(r, 300));
	check("revoked beltpack is refused", !(await api("GET", "/api/state")).json?.devices?.["web-smokerv"]);
	check("restore → 200", (await api("DELETE", "/api/devices/web-smokerv/revoke")).status === 200);
	rws.send(JSON.stringify({ type: "register_device", payload: { id: "web-smokerv", label: "Smoke Phone", transport: "wifi", channelIds: ["ch1"] } }));
	check("restored beltpack registers again", Boolean((await nextMsg(rws, (m) => m.type === "state" && m.payload?.devices?.["web-smokerv"]))));
	rws.close();
	await api("DELETE", "/api/devices/web-smokerv");

	// ── Media engine (Opus over WebRTC) ──
	const media = await api("GET", "/api/media/status");
	check("the core has audio", media.json?.engine === "mediasoup", JSON.stringify(media.json));
	const mws = await wsOpen();
	const ask = (requestId, method, data) => {
		mws.send(JSON.stringify({ type: "media_request", payload: { requestId, method, data } }));
		return nextMsg(mws, (m) => m.type === "media_response" && m.payload?.requestId === requestId);
	};
	check("media request before registering is refused", (await ask("m0", "capabilities")).payload.ok === false);
	if (media.json?.engine === "mediasoup") {
		mws.send(JSON.stringify({ type: "register_device", payload: { id: "web-smokemedia", label: "Smoke Media", transport: "wifi", channelIds: ["ch1"] } }));
		await nextMsg(mws, (m) => m.type === "state" && m.payload?.devices?.["web-smokemedia"]);
		const caps = await ask("m1", "capabilities");
		check("router offers Opus", caps.payload.ok && caps.payload.data.codecs.some((c) => c.mimeType === "audio/opus"));
		const transport = await ask("m2", "create_transport", { direction: "send" });
		check(
			"send transport on the one media port",
			transport.payload.ok && transport.payload.data.iceCandidates.every((c) => c.port === media.json.port),
		);
		check("unknown media method is an error, not a crash", (await ask("m3", "nope")).payload.ok === false);
		mws.close();
		await new Promise((r) => setTimeout(r, 200));
		const stations = (await api("GET", "/api/media/status")).json?.stations ?? [];
		check("closing the socket removes the station's media", !stations.some((s) => s.deviceId === "web-smokemedia"));
		await api("DELETE", "/api/devices/web-smokemedia");
	} else {
		mws.close();
	}

	// ── Programme feeds ──
	check("feed without a name is refused", (await api("POST", "/api/feeds", {})).status === 400);
	check("feed on an unknown channel is refused", (await api("POST", "/api/feeds", { name: "X", channelId: "nope" })).status === 400);
	const feedMade = await api("POST", "/api/feeds", { name: "Smoke PGM" });
	check("POST /api/feeds → 201 on the Program channel", feedMade.status === 201 && feedMade.json?.feed?.channelId === "__sys_program__");
	const feedId = feedMade.json?.feed?.id;
	const feedRow = (await api("GET", "/api/feeds")).json?.feeds?.find((f) => f.id === feedId);
	check("new feed is listed and not live", feedRow && feedRow.live === false);
	check("ingest of an unknown feed → 404", (await api("POST", "/api/feeds/nope/ingest")).status === 404);
	check("ingest with an unknown video codec → 400 or 409", [400, 409].includes((await api("POST", `/api/feeds/${feedId}/ingest`, { video: "av1" })).status));
	if (media.json?.engine === "mediasoup") {
		const ingest = await api("POST", `/api/feeds/${feedId}/ingest`, { video: "vp8" });
		check("ingest opens RTP ports for sound and picture", ingest.json?.ok && ingest.json.audio.port > 0 && ingest.json.video.port > 0, JSON.stringify(ingest.json));
		const liveRow = (await api("GET", "/api/feeds")).json?.feeds?.find((f) => f.id === feedId);
		check("feed with an open ingest is live with picture", liveRow?.live === true && liveRow?.video === true);
		check("closing the ingest → ok", (await api("DELETE", `/api/feeds/${feedId}/ingest`)).json?.ok === true);
		check("feed is no longer live", (await api("GET", "/api/feeds")).json?.feeds?.find((f) => f.id === feedId)?.live === false);

		const aes67 = (id, body) => api("POST", `/api/feeds/${id}/aes67`, body);
		const sdp = "v=0\r\no=- 1 1 IN IP4 192.0.2.1\r\ns=Smoke stream\r\nc=IN IP4 239.69.0.1/32\r\nt=0 0\r\nm=audio 5004 RTP/AVP 98\r\na=rtpmap:98 L24/48000/8\r\n";
		check("AES67 streams are listed", (await api("GET", "/api/aes67/streams")).json?.enabled === true);
		check("AES67 on an unknown feed → 404", (await aes67("nope", { sdp })).status === 404);
		check("a stream nobody announces → 404", (await aes67(feedId, { stream: "nope" })).status === 404);
		check("an SDP for 96 kHz → 400 with the reason", /48 kHz/.test((await aes67(feedId, { sdp: sdp.replace("48000", "96000") })).json?.error ?? ""));
		check("a channel the stream does not have → 400", (await aes67(feedId, { sdp, left: 9 })).status === 400);
		const taken = await aes67(feedId, { sdp, left: 3, right: 4 });
		check("a pasted SDP becomes the feed's source", taken.json?.feed?.aes67?.name === "Smoke stream" && taken.json.feed.aes67.left === 3, JSON.stringify(taken.json));
		const waitingRow = (await api("GET", "/api/feeds")).json?.feeds?.find((f) => f.id === feedId);
		check("…and is not live while nothing arrives", waitingRow?.live === false && waitingRow?.lostMs === 0, JSON.stringify(waitingRow));
		check("opening an ingest replaces it", (await api("POST", `/api/feeds/${feedId}/ingest`)).json?.ok === true && !(await api("GET", "/api/feeds")).json?.feeds?.find((f) => f.id === feedId)?.aes67);
		await aes67(feedId, { sdp });
		await api("DELETE", `/api/feeds/${feedId}/ingest`);
		check("disconnecting forgets the stream", !(await api("GET", "/api/feeds")).json?.feeds?.find((f) => f.id === feedId)?.aes67);
	}
	check("DELETE feed → 200", (await api("DELETE", `/api/feeds/${feedId}`)).status === 200);
	check("DELETE unknown feed → 404", (await api("DELETE", `/api/feeds/${feedId}`)).status === 404);

	// ── The admin's door ──
	const anon = async (method, path, body, headers = {}) => {
		const res = await plainFetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined });
		return { status: res.status, json: await res.json().catch(() => null), cookie: res.headers.get("set-cookie") || "" };
	};
	const adminStatus = await anon("GET", "/api/admin/status");
	check("admin status without a session: configured, not signed in", adminStatus.json?.configured === true && adminStatus.json?.loggedIn === false);
	check("the state stays readable without the admin", (await anon("GET", "/api/state")).status === 200);
	check("changing something without the admin → 401", (await anon("POST", "/api/users", { id: "user-anon", name: "Anon" })).status === 401);
	check("nothing was created", !(await api("GET", "/api/state")).json?.users?.["user-anon"]);
	check("server file browser without the admin → 401", (await anon("GET", "/api/fs/list")).status === 401);
	check("another spelling of the path is no way in → 401", (await anon("GET", "/API/fs/list")).status === 401 && (await anon("GET", "/api/transcript/")).status === 401 && (await anon("POST", "/API/admin/control-key")).status === 401);
	check("transcript without the admin → 401", (await anon("GET", "/api/transcript?format=txt")).status === 401);
	check("live transcript without the admin → 401", (await anon("GET", "/api/transcript/live")).status === 401);
	check("key list without the admin → 401", (await anon("GET", "/api/access-keys")).status === 401);
	check("a second setup is refused", (await anon("POST", "/api/admin/setup", { password: "another-password-123" })).status === 409);
	check("wrong password → 401", (await anon("POST", "/api/admin/login", { password: "wrong-password-xyz" })).status === 401);
	const signedIn = await anon("POST", "/api/admin/login", { password: ADMIN_PASSWORD });
	check("sign-in sets an HttpOnly, SameSite=Strict cookie", signedIn.status === 200 && /HttpOnly/.test(signedIn.cookie) && /SameSite=Strict/.test(signedIn.cookie), signedIn.cookie.replace(/=[^;]+/, "=…"));
	const session = signedIn.cookie.split(";")[0];
	const live = await plainFetch(`${BASE}/api/transcript/live`, { headers: { Cookie: session } });
	const liveText = readAll(live);
	await api("POST", "/api/transcript/bookmark", { note: "SMOKE live mark" });
	check("the live transcript gives the admin what is there, then every line", live.headers.get("content-type") === "text/event-stream"
		&& (await waitFor(() => /"type":"all"[^]*"type":"add"[^]*SMOKE live mark/.test(liveText.text))), liveText.text);
	check("with the session the admin is signed in", (await anon("GET", "/api/admin/status", null, { Cookie: session })).json?.loggedIn === true);
	check("sign-out ends it", (await anon("POST", "/api/admin/logout", null, { Cookie: session })).status === 200 && (await anon("GET", "/api/admin/status", null, { Cookie: session })).json?.loggedIn === false);
	await api("POST", "/api/transcript/bookmark", { note: "SMOKE after sign-out" });
	check("…and the live transcript with it", (await waitFor(() => liveText.ended)) && !liveText.text.includes("SMOKE after sign-out"), liveText.text);
	check("a made-up session is none", (await anon("POST", "/api/users", { id: "user-anon" }, { Cookie: "lzi_admin=made-up" })).status === 401);

	// Companion: a control key presses keys and nothing else.
	check("Companion without a key → 401", (await anon("POST", "/api/control/action", { action: "emergency_stop" })).status === 401);
	const controlKey = (await api("POST", "/api/admin/control-key")).json?.key;
	check("control key is issued once in clear", /^([a-z2-9]{5}-){4}[a-z2-9]{5}$/.test(controlKey || ""));
	check("Companion with the key may press", (await anon("POST", "/api/control/action", { action: "emergency_stop" }, { "x-api-key": controlKey })).status === 200);
	check("a wrong key may not", (await anon("POST", "/api/control/action", { action: "emergency_stop" }, { "x-api-key": "aaaaa-aaaaa-aaaaa-aaaaa-aaaaa" })).status === 401);
	// Another program announces with the same key. That it is heard, and when,
	// is checked with real browsers (test:browser).
	const announce = async (query, body = toneWav(400)) => {
		const res = await plainFetch(`${BASE}/api/announce?${query}`, { method: "POST", headers: { Authorization: `Bearer ${controlKey}`, "Content-Type": "audio/wav" }, body });
		return { status: res.status, json: await res.json().catch(() => null) };
	};
	check("announcing without a key → 401", (await plainFetch(`${BASE}/api/announce?channel=ch3`, { method: "POST", headers: { "Content-Type": "audio/wav" }, body: toneWav(50) })).status === 401);
	check("announcing before the admin allows it → 403", (await announce("channel=ch3")).status === 403);
	check("the key cannot allow it", (await anon("PATCH", "/api/automation/announcer", { channelIds: ["ch3"] }, { "x-api-key": controlKey })).status === 401);
	check("the admin allows one channel", (await api("PATCH", "/api/automation/announcer", { channelIds: ["ch3"] })).json?.announcer?.channelIds?.[0] === "ch3");
	check("the voice is a station in the state", (await api("GET", "/api/state")).json?.devices?.["auto-director"]?.virtual === true);
	const rule = (await api("POST", "/api/automation/rules", { keyword: "standby", action: { kind: "osc", host: "127.0.0.1", port: 9, address: "/smoke" } })).json?.rule;
	const aws = await wsOpen();
	const seen = { talk: false, leaked: false };
	aws.on("message", (raw) => {
		const m = JSON.parse(raw.toString());
		if (m.type === "state" && m.payload.devices?.["auto-director"]?.talkChannelId === "ch3") seen.talk = true;
		if (raw.toString().includes("Camera 2 standby")) seen.leaked = true;
	});
	aws.send(JSON.stringify({ type: "register_device", payload: { id: "web-smokeann", label: "Smoke Listener", transport: "wifi", channelIds: ["ch3"] } }));
	aws.send(JSON.stringify({ type: "set_listen", payload: { id: "web-smokeann", channelIds: ["ch3"] } }));
	// Nobody may speak in the voice's name.
	aws.send(JSON.stringify({ type: "register_device", payload: { id: "auto-director", label: "Impostor", transport: "wifi", channelIds: ["ch1"] } }));
	aws.send(JSON.stringify({ type: "set_talk", payload: { id: "auto-director", channelId: "ch1", active: true } }));
	aws.send(JSON.stringify({ type: "set_talk", payload: { id: "web-smokeann", channelId: "user:user-admin", active: true } }));
	await new Promise((r) => setTimeout(r, 200));
	const quiet = (await api("GET", "/api/state")).json?.devices;
	check("nobody registers or talks as the voice", quiet?.["auto-director"]?.label === "Auto director" && !quiet?.["auto-director"]?.talkChannelId);
	check("no station reaches a person past the channels", !quiet?.["web-smokeann"]?.talkChannelId);
	const said = await announce(`channel=audio&text=${encodeURIComponent("Camera 2 standby")}`);
	check("announcement → 202 { id, durationMs }", said.status === 202 && said.json?.durationMs === 400 && typeof said.json?.id === "string", JSON.stringify(said.json));
	await new Promise((r) => setTimeout(r, 900));
	const lines = (await api("GET", "/api/transcript")).json?.entries ?? [];
	check("the voice is shown talking, and its sentence is in the transcript", seen.talk
		&& lines.some((e) => e.kind === "line" && e.channelName === "AUDIO" && e.sender === "Auto director" && e.text === "Camera 2 standby"), JSON.stringify(seen));
	check("no station receives the sentence as text", !seen.leaked);
	const later = (await api("GET", "/api/state")).json;
	check("the voice is silent afterwards", !later?.devices?.["auto-director"]?.talkChannelId);
	check("no keyword rule fires on an announcement", Boolean(rule) && !later?.events?.some((e) => /Rule "standby"/.test(e.message)));
	check("a file that is no WAV → 400", (await announce("channel=ch3", Buffer.from("nonsense"))).status === 400);
	check("Emergency needs its own permission → 409", (await announce("channel=Emergency")).status === 409);
	check("the voice cannot be deleted as a device", (await api("DELETE", "/api/devices/auto-director")).status === 400);
	aws.close();
	await api("DELETE", `/api/automation/rules/${rule?.id}`);
	await api("DELETE", "/api/devices/web-smokeann");
	await api("PATCH", "/api/automation/announcer", { channelIds: [] });
	check("no permission, no station", !(await api("GET", "/api/state")).json?.devices?.["auto-director"]);
	check("the key does not make an admin", (await anon("POST", "/api/users", { id: "user-anon" }, { "x-api-key": controlKey })).status === 401);
	check("revoked key → 401", (await api("DELETE", "/api/admin/control-key")).status === 200 && (await anon("POST", "/api/control/action", { action: "emergency_stop" }, { "x-api-key": controlKey })).status === 401);

	// ── Cleanup ──
	check("DELETE device → 200", (await api("DELETE", "/api/devices/bp-smoke-1")).status === 200);
	check("DELETE device ws → 200", (await api("DELETE", "/api/devices/ws-smoke-1")).status === 200);
	check("DELETE channel → 200", (await api("DELETE", "/api/channels/chSmoke")).status === 200);
	check("DELETE user → 200", (await api("DELETE", "/api/users/user-smoke")).status === 200);
	check("DELETE group → 204", (await api("DELETE", `/api/groups/${grp.json.group.id}`)).status === 204);

	console.log(results.join("\n"));
	console.log(`\n──────────────────\nRESULT: ${pass} passed, ${fail} failed`);
	process.exit(fail === 0 ? 0 : 1);
}

run().catch((e) => {
	console.error("Smoke-test harness error:", e);
	process.exit(2);
});
