import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useLang } from "../i18n";

// The admin's door. Everything behind it changes the system; beltpacks and
// feed sources never pass through here.
//
// First start: three steps — the password (there is no default), where the
// core is reachable, the first partylines. Later: one password field.

interface Status {
  configured: boolean;
  loggedIn: boolean;
  passwordMinLength: number;
}

interface Hosts {
  hosts: string[];
  serverPort: number;
  tlsPort: number | null;
  tlsFingerprintSha256: string | null;
}

async function send(method: string, url: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

/** The address a phone opens: HTTPS where the core offers it (the microphone needs it). */
function addressOf(hosts: Hosts | null, host: string): string {
  const scheme = hosts?.tlsPort ? "https" : "http";
  return [scheme, "://", host, ":", String(hosts?.tlsPort ?? hosts?.serverPort ?? "")].join("");
}

/** Told by the API helper when a request came back 401: the session is over. */
export const ADMIN_SESSION_ENDED = "lzi-admin-session-ended";

export function AdminGate({ children }: { children: ReactNode }) {
  const { t } = useLang();
  const [status, setStatus] = useState<Status | null>(null);
  const [step, setStep] = useState(0);
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState("");
  const [hosts, setHosts] = useState<Hosts | null>(null);
  const [mediaPort, setMediaPort] = useState<number | null>(null);
  const [lines, setLines] = useState("");

  const refresh = useCallback(async () => {
    const answer = await send("GET", "/api/admin/status");
    if (answer.status === 200) setStatus(answer.json);
  }, []);

  useEffect(() => {
    void refresh();
    window.addEventListener(ADMIN_SESSION_ENDED, refresh);
    return () => window.removeEventListener(ADMIN_SESSION_ENDED, refresh);
  }, [refresh]);

  if (!status) return null;
  if (status.configured && status.loggedIn && step === 0) return <>{children}</>;

  async function setUp() {
    if (password !== repeat) {
      setError(t.adminMismatch);
      return;
    }
    const answer = await send("POST", "/api/admin/setup", { password });
    if (answer.status !== 201) {
      setError(answer.json?.error || t.adminFailed);
      return;
    }
    setError("");
    setPassword("");
    setRepeat("");
    setHosts((await send("GET", "/api/network/hosts")).json);
    const media = (await send("GET", "/api/media/status")).json;
    setMediaPort(media?.engine === "mediasoup" ? media.port : null);
    setStep(1);
  }

  async function createLines() {
    const names = lines.split(/[,\n]/).map((name) => name.trim()).filter(Boolean);
    const state = (await send("GET", "/api/state")).json;
    const known = new Set(Object.values(state?.channels ?? {}).map((channel: any) => String(channel.name).toLowerCase()));
    for (const name of names) {
      if (known.has(name.toLowerCase())) continue;
      await send("POST", "/api/channels", { id: `ch-${crypto.randomUUID().slice(0, 8)}`, name: name.toUpperCase() });
    }
    if (names.length > 0) await send("POST", "/api/configs/save");
    setStep(0);
    await refresh();
  }

  async function signIn() {
    const answer = await send("POST", "/api/admin/login", { password });
    if (answer.status !== 200) {
      setError(answer.status === 429 ? t.adminTooMany : t.adminWrong);
      return;
    }
    setError("");
    setPassword("");
    await refresh();
  }

  return (
    <div className="startScreen">
      <div className="startCard adminCard">
        <h1>{t.appTitle}</h1>

        {!status.configured && step === 0 && (
          <form onSubmit={(event) => { event.preventDefault(); void setUp(); }}>
            <h2>{t.adminSetupTitle}</h2>
            <p>{t.adminSetupIntro.replace("{n}", String(status.passwordMinLength))}</p>
            <label>{t.adminPassword}
              <input className="adminPassword" type="password" autoComplete="new-password" autoFocus value={password} onChange={(event) => setPassword(event.target.value)} />
            </label>
            <label>{t.adminRepeat}
              <input className="adminRepeat" type="password" autoComplete="new-password" value={repeat} onChange={(event) => setRepeat(event.target.value)} />
            </label>
            {error && <p className="errorText">{error}</p>}
            <button className="btnAccent adminSubmit" type="submit" disabled={password.length < status.passwordMinLength}>{t.adminSetupBtn}</button>
          </form>
        )}

        {step === 1 && (
          <div>
            <h2>{t.adminNetTitle}</h2>
            <p>{t.adminNetIntro}</p>
            <ul className="adminNetList">
              {(hosts?.hosts ?? []).map((host) => (
                <li key={host}>
                  <code>{addressOf(hosts, host)}</code>
                </li>
              ))}
            </ul>
            <p>
              {t.adminNetPorts
                .replace("{http}", String(hosts?.serverPort ?? ""))
                .replace("{https}", hosts?.tlsPort ? String(hosts.tlsPort) : "–")
                .replace("{media}", mediaPort ? String(mediaPort) : "–")}
            </p>
            {hosts?.tlsFingerprintSha256 && (
              <p>{t.adminNetFingerprint} <code className="adminFingerprint">{hosts.tlsFingerprintSha256}</code></p>
            )}
            <button className="btnAccent adminNext" onClick={() => setStep(2)}>{t.wizardNext}</button>
          </div>
        )}

        {step === 2 && (
          <form onSubmit={(event) => { event.preventDefault(); void createLines(); }}>
            <h2>{t.adminLinesTitle}</h2>
            <p>{t.adminLinesIntro}</p>
            <input className="adminLines" autoFocus placeholder={t.adminLinesPlaceholder} value={lines} onChange={(event) => setLines(event.target.value)} />
            <button className="btnAccent adminFinish" type="submit">{t.adminLinesBtn}</button>
          </form>
        )}

        {status.configured && !status.loggedIn && step === 0 && (
          <form onSubmit={(event) => { event.preventDefault(); void signIn(); }}>
            <h2>{t.adminLoginTitle}</h2>
            <p>{t.adminLoginIntro}</p>
            <label>{t.adminPassword}
              <input className="adminPassword" type="password" autoComplete="current-password" autoFocus value={password} onChange={(event) => setPassword(event.target.value)} />
            </label>
            {error && <p className="errorText">{error}</p>}
            <button className="btnAccent adminSubmit" type="submit">{t.adminLoginBtn}</button>
          </form>
        )}
      </div>
    </div>
  );
}

export async function adminSignOut() {
  await send("POST", "/api/admin/logout");
  window.dispatchEvent(new Event(ADMIN_SESSION_ENDED));
}
