import { useEffect, useState } from "react";
import { defaultAnnouncer, type AnnouncerSettings, type CoreState } from "@broadcast/shared";
import { useLang } from "../i18n";

interface Props {
  state: CoreState;
  api: <T = unknown>(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: unknown) => Promise<T>;
}

export function AnnouncerView({ state, api }: Props) {
  const { t } = useLang();
  const saved = state.announcer ?? defaultAnnouncer();
  // Programme sound is only listened to; Emergency has its own switch below.
  const channels = Object.values(state.channels).filter((c) => c.type !== "program" && c.type !== "emergency");
  const [name, setName] = useState(saved.name);
  const [message, setMessage] = useState("");

  useEffect(() => setName(saved.name), [saved.name]);

  async function save(patch: Partial<AnnouncerSettings>) {
    const r = await api<{ ok: boolean; error?: string }>("PATCH", "/api/automation/announcer", patch);
    setMessage(r.ok ? t.announcerSaved : `${t.announcerFailed}: ${r.error ?? ""}`);
  }

  return (
    <div className="viewPanel" data-testid="announcer">
      <h2>{t.announcerTitle}</h2>
      <p className="dim">{t.announcerIntro}</p>

      <div className="ruleForm">
        <label>
          <span>{t.announcerName}</span>
          <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
        </label>
        <button onClick={() => void save({ name })} disabled={!name.trim() || name.trim() === saved.name}>{t.captionsSave}</button>
      </div>

      <fieldset className="captionChannels">
        <legend>{t.announcerChannels}</legend>
        {channels.map((c) => (
          <label key={c.id} className="checkRow">
            <input
              type="checkbox"
              checked={saved.channelIds.includes(c.id)}
              onChange={(e) =>
                void save({ channelIds: e.target.checked ? [...saved.channelIds, c.id] : saved.channelIds.filter((id) => id !== c.id) })
              }
            />
            <span>{c.name}</span>
          </label>
        ))}
      </fieldset>

      <label className="checkRow">
        <input type="checkbox" checked={saved.allowPeople} onChange={(e) => void save({ allowPeople: e.target.checked })} />
        <span>{t.announcerPeople}</span>
      </label>
      <label className="checkRow">
        <input type="checkbox" checked={saved.allowEmergency} onChange={(e) => void save({ allowEmergency: e.target.checked })} />
        <span>{t.announcerEmergency}</span>
      </label>
      {message && <p className="statusWarn">{message}</p>}
    </div>
  );
}
