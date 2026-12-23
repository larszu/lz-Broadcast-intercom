import { useCallback, useEffect, useState } from "react";
import { SYSTEM_CHANNEL_PROGRAM, type Aes67Stream, type CoreState, type ProgramFeed } from "@broadcast/shared";
import { useLang } from "../i18n";

interface Props {
  state: CoreState;
  api: <T = unknown>(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: unknown) => Promise<T>;
}

type Result = { ok: boolean; error?: string };
interface FeedStatus {
  id: string;
  live: boolean;
  video: boolean;
  lostMs?: number;
}
interface Announced {
  enabled: boolean;
  streams: Aes67Stream[];
}

const PASTE = "sdp";
const REFRESH_MS = 2000;

/** What the feed plays: a stream the network announces, or one described by a pasted SDP. */
function Aes67Form({ feed, announced, api, onDone }: { feed: ProgramFeed; announced: Announced; api: Props["api"]; onDone: () => void }) {
  const { t } = useLang();
  const { streams } = announced;
  const [chosen, setChosen] = useState(feed.aes67?.id ?? "");
  const [sdp, setSdp] = useState("");
  const [left, setLeft] = useState(feed.aes67?.left ?? 1);
  const [right, setRight] = useState(feed.aes67?.right ?? 2);
  const [error, setError] = useState("");

  const stream = streams.find((item) => item.id === chosen);
  const selected = stream || chosen === PASTE ? chosen : streams[0]?.id ?? PASTE;
  const pasted = selected === PASTE;
  const channels = streams.find((item) => item.id === selected)?.channels ?? 64;
  const count = Array.from({ length: channels }, (_, i) => i + 1);

  async function receive() {
    const source = pasted ? { sdp } : { stream: selected };
    const mono = channels === 1;
    const result = await api<Result>("POST", `/api/feeds/${feed.id}/aes67`, { ...source, left: Math.min(left, channels), right: mono ? 1 : Math.min(right, channels) });
    if (result.ok) onDone();
    else setError(result.error ?? t.feedFailed);
  }

  return (
    <div className="ruleForm">
      <label>
        <span>{t.feedStream}</span>
        <select value={selected} onChange={(e) => setChosen(e.target.value)}>
          {streams.map((item) => <option key={item.id} value={item.id}>{t.feedStreamOption.replace("{name}", item.name).replace("{count}", String(item.channels))}</option>)}
          <option value={PASTE}>{t.feedPasteSdp}</option>
        </select>
      </label>
      {pasted && (
        <label className="feedSdp">
          <span>SDP</span>
          <textarea value={sdp} rows={6} spellCheck={false} placeholder="v=0"
            onChange={(e) => {
              setSdp(e.target.value);
              // A stream announced meanwhile must not take the place of what is being typed.
              setChosen(PASTE);
            }}
          />
        </label>
      )}
      <label>
        <span>{t.feedLeft}</span>
        <select value={Math.min(left, channels)} onChange={(e) => setLeft(Number(e.target.value))}>
          {count.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      <label>
        <span>{t.feedRight}</span>
        <select value={Math.min(right, channels)} onChange={(e) => setRight(Number(e.target.value))}>
          {count.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      <button onClick={() => void receive()} disabled={pasted && !sdp.trim()}>{t.feedReceive}</button>
      {streams.length === 0 && <p className="dim feedHint">{t.feedNoStreams}</p>}
      {error && <p className="statusWarn feedHint" role="alert">{error}</p>}
    </div>
  );
}

export function FeedsView({ state, api }: Props) {
  const { t } = useLang();
  const feeds = Object.values(state.feeds ?? {});
  const channels = Object.values(state.channels);
  const [name, setName] = useState("");
  const [channelId, setChannelId] = useState<string>(SYSTEM_CHANNEL_PROGRAM);
  const [status, setStatus] = useState<Record<string, FeedStatus>>({});
  const [announced, setAnnounced] = useState<Announced>({ enabled: false, streams: [] });
  const [open, setOpen] = useState("");
  const [message, setMessage] = useState("");

  const refresh = useCallback(async () => {
    try {
      const list = await api<{ feeds?: FeedStatus[] }>("GET", "/api/feeds");
      const found = await api<Partial<Announced>>("GET", "/api/aes67/streams");
      setStatus(Object.fromEntries((list.feeds ?? []).map((feed) => [feed.id, feed])));
      setAnnounced({ enabled: found.enabled === true, streams: found.streams ?? [] });
    } catch {
      // The core is away for a moment; the header says so.
    }
  }, [api]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  async function call(method: "POST" | "DELETE", url: string, body?: unknown): Promise<boolean> {
    const result = await api<Result>(method, url, body);
    setMessage(result.ok ? "" : result.error ?? t.feedFailed);
    await refresh();
    return result.ok;
  }

  function describe(feed: ProgramFeed): string {
    const live = status[feed.id]?.live;
    if (!feed.aes67) return live ? t.feedLive : t.feedNoSource;
    const { name: stream, left, right } = feed.aes67;
    const lost = status[feed.id]?.lostMs;
    return [
      (live ? t.feedAes67Live : t.feedAes67Waiting).replace("{name}", stream),
      t.feedChannels.replace("{left}", String(left)).replace("{right}", String(right)),
      ...(live && lost ? [t.feedLost.replace("{ms}", String(lost))] : []),
    ].join(" · ");
  }

  return (
    <div className="viewPanel">
      <h2>{t.feedsTitle}</h2>
      <p className="dim">{t.feedsIntro}</p>

      <div className="ruleForm">
        <label>
          <span>{t.feedName}</span>
          <input value={name} placeholder="PGM" onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          <span>{t.ruleChannel}</span>
          <select value={channelId} onChange={(e) => setChannelId(e.target.value)}>
            {channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <button disabled={!name.trim()} onClick={() => void call("POST", "/api/feeds", { name, channelId }).then((ok) => { if (ok) setName(""); })}>{t.feedAdd}</button>
      </div>
      {message && <p className="statusWarn" role="alert">{message}</p>}

      {feeds.length === 0 && <p className="emptyHint">{t.feedsEmpty}</p>}
      {feeds.map((feed) => {
        const connected = Boolean(feed.aes67 || status[feed.id]?.live);
        return (
          <div key={feed.id}>
            <div className="ruleRow">
              <strong>{feed.name}</strong>
              <span className="dim">{state.channels[feed.channelId]?.name ?? feed.channelId}</span>
              <span className={`feedState ${status[feed.id]?.live ? "live" : ""}`}>{describe(feed)}</span>
              {announced.enabled && (
                <button className="btnSmall" aria-expanded={open === feed.id} onClick={() => setOpen(open === feed.id ? "" : feed.id)}>{t.feedAes67}</button>
              )}
              {!feed.aes67 && <a className="btnSmall" href={`/?client=feed&feed=${encodeURIComponent(feed.id)}`} target="_blank" rel="noreferrer">{t.feedBrowser}</a>}
              {connected && <button className="btnSmall" onClick={() => void call("DELETE", `/api/feeds/${feed.id}/ingest`)}>{t.feedDisconnect}</button>}
              <button
                className="btnSmall danger"
                onClick={() => {
                  if (confirm(t.feedDeleteConfirm.replace("{name}", feed.name))) void call("DELETE", `/api/feeds/${feed.id}`);
                }}
              >
                {t.ruleDelete}
              </button>
            </div>
            {open === feed.id && announced.enabled && (
              <Aes67Form feed={feed} announced={announced} api={api} onDone={() => { setOpen(""); void refresh(); }} />
            )}
          </div>
        );
      })}
    </div>
  );
}
