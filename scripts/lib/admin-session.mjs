// The checks change the system, and that needs the admin.
//
// Import this once at the top of a check: it signs in (or, on a core nobody
// has set up yet, sets the password) and from then on every `fetch` to the
// core carries the session. `plainFetch` is the untouched one, for checks of
// the door itself.
//
//   ADMIN_PASSWORD   the password the core runs with (INTERCOM_ADMIN_PASSWORD)
const BASE = process.env.BASE || "http://localhost:4001";
export const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "check-admin-password";
export const plainFetch = globalThis.fetch;

const json = (body) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const status = await (await plainFetch(`${BASE}/api/admin/status`)).json();
const answer = await plainFetch(`${BASE}/api/admin/${status.configured ? "login" : "setup"}`, json({ password: ADMIN_PASSWORD }));
if (!answer.ok) {
	console.error(`Admin sign-in failed (HTTP ${answer.status}). Start the core with INTERCOM_ADMIN_PASSWORD and pass the same value as ADMIN_PASSWORD.`);
	process.exit(2);
}
export const adminCookie = (answer.headers.get("set-cookie") || "").split(";")[0];

globalThis.fetch = (input, init = {}) => {
	const url = typeof input === "string" ? input : input.url;
	if (!url.startsWith(BASE)) return plainFetch(input, init);
	return plainFetch(input, { ...init, headers: { ...(init.headers || {}), Cookie: adminCookie } });
};
