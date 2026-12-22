import { useState } from "react";
import type { ConfigRef, CoreState } from "@broadcast/shared";
import { useLang } from "../i18n";
import { Hauptlogo } from "./Marke";

interface Props {
  onEnter: (state: CoreState) => void;
  api: <T = unknown>(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: unknown) => Promise<T>;
}

export function StartScreen({ onEnter, api }: Props) {
  const { t } = useLang();
  const [configs, setConfigs] = useState<ConfigRef[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [newName, setNewName] = useState("");
  const [error, setError] = useState("");

  async function refresh() {
    const res = await api<{ active: string; items: ConfigRef[] }>("GET", "/api/configs");
    setConfigs(res.items || []);
    setLoaded(true);
  }

  async function createNew() {
    const name = newName.trim() || "default";
    const res = await api<{ ok: boolean; state: CoreState }>("POST", "/api/configs/new", { name });
    if (res.ok) {
      onEnter(res.state);
    }
  }

  async function loadConfig(name: string) {
    try {
      const res = await api<{ ok: boolean; state: CoreState; error?: string }>("POST", "/api/configs/load", { name });
      if (res.ok) {
        onEnter(res.state);
      } else {
        setError(res.error || t.startLoadFailed);
      }
    } catch {
      setError(t.startUnreachable);
    }
  }

  return (
    <div className="startScreen">
      <div className="startCard">
        <Hauptlogo className="aboutLogo" alt={t.aboutCompany} />
        <h1>{t.startTitle}</h1>
        <p>{t.startSubtitle}</p>

        <div className="startSection">
          <h2>{t.startNew}</h2>
          <div className="row">
            {/* `aria-label` und nicht nur `placeholder` (B-77). Ein
                Platzhalter ist KEIN Name: er verschwindet, sobald jemand
                tippt, und ein Screenreader liest ihn je nach Browser gar
                nicht vor. Wer das Feld nicht sieht, hoert dann „Eingabefeld"
                und sonst nichts. Gemessen mit `bedienbar:check` am
                2026-09-15 — es war das einzige namenlose Feld dieser
                Oberflaeche. */}
            <input
              type="text"
              aria-label={t.startNewName}
              placeholder={t.startNewPlaceholder}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && createNew()}
            />
            <button onClick={createNew}>{t.startCreateBtn}</button>
          </div>
        </div>

        <div className="startSection">
          <div className="row">
            <h2>{t.startOpen}</h2>
            <button onClick={refresh}>{t.startBrowse}</button>
          </div>
          {loaded && configs.length === 0 && <p>{t.startNoConfigs}</p>}
          {loaded && configs.length > 0 && (
            <ul className="configList">
              {configs.map((c) => (
                <li key={c.name} onClick={() => loadConfig(c.name)}>
                  <strong>{c.name}</strong>
                  <span>{new Date(c.updatedAt).toLocaleString()}</span>
                </li>
              ))}
            </ul>
          )}
          {error && <p className="errorText">{error}</p>}
        </div>
      </div>
    </div>
  );
}
