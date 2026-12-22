import { useEffect, useState } from "react";
import type { CoreState, DesktopUpdateState } from "@broadcast/shared";
import { useLang, type Strings } from "../i18n";
import { showUpdate, updateBridge, useUpdate, useUpdateOpen } from "../lib/desktopUpdate";
import { kernUrl } from "../lib/kern";

/** Quiet hint in the header: something to decide, no window that pops up in a show. */
export function UpdateHint() {
  const { t } = useLang();
  const update = useUpdate();
  if (!update?.version || !["available", "downloading", "ready"].includes(update.phase)) return null;
  return (
    <button className="topBarBtn" onClick={() => showUpdate(true)}>
      {(update.phase === "ready" ? t.updateHintReady : t.updateHint).replace("{version}", update.version)}
    </button>
  );
}

/** "Check for updates" under About. Only in the desktop app. */
export function UpdateButton() {
  const { t } = useLang();
  if (!updateBridge) return null;
  return (
    <p className="aboutLine">
      <button onClick={() => { showUpdate(true); void updateBridge?.check(); }}>{t.updateCheck}</button>
    </p>
  );
}

function headline(update: DesktopUpdateState, t: Strings): string {
  switch (update.phase) {
    case "available": return t.updateAvailable;
    case "downloading": return t.updateDownloading;
    case "ready": return t.updateReady;
    case "current": return t.updateCurrent;
    case "problem": return t.updateProblem;
    default: return t.updateChecking;
  }
}

function explain(update: DesktopUpdateState, t: Strings): string {
  switch (update.problem) {
    case "offline": return t.updateProblemOffline;
    case "package": return t.updateProblemPackage;
    case "integrity": return t.updateProblemIntegrity;
    case "download": return t.updateProblemDownload;
    case "install": return t.updateProblemInstall;
    default: return t.updateProblemCheck;
  }
}

/** Stations that hang on this core right now and would be cut off. */
function useStationsOnline(active: boolean): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!active) return;
    let stop = false;
    const look = async () => {
      const state = await fetch(kernUrl("/api/state")).then((res) => res.json() as Promise<CoreState>).catch(() => null);
      if (stop || !state) return;
      const connected = new Set(Object.values(state.sessions ?? {}).map((session) => session.deviceId));
      setCount(Object.values(state.devices).filter((d) => !d.virtual && (connected.has(d.id) || state.presence?.[d.id]?.online)).length);
    };
    void look();
    const timer = setInterval(() => void look(), 2000);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [active]);
  return count;
}

export function UpdateDialog() {
  const { t, lang } = useLang();
  const update = useUpdate();
  const open = useUpdateOpen() && Boolean(update);
  const stations = useStationsOnline(open && update?.phase === "ready");

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") showUpdate(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const bridge = updateBridge;
  if (!open || !update || !bridge) return null;
  const { phase, way, version = "", problem } = update;
  const retry = () => void (version && problem !== "package" ? bridge.download() : bridge.check());

  return (
    <div className="wizardOverlay">
      <div className="wizardModal" role="dialog" aria-modal="true" aria-labelledby="updateTitle">
        <div className="wizardHeader">
          <h2 id="updateTitle">{headline(update, t)}</h2>
          <button className="topBarBtnIcon" autoFocus aria-label={t.updateClose} title={t.updateClose} onClick={() => showUpdate(false)}>✕</button>
        </div>

        <div className="wizardBody" aria-live="polite">
          <p>
            {version
              ? t.updateVersions.replace("{version}", version).replace("{current}", update.current)
              : t.updateRunning.replace("{current}", update.current)}
            {version && update.releaseDate && ` ${t.updateDate.replace("{date}", new Date(update.releaseDate).toLocaleDateString(lang))}`}
          </p>
          {phase === "available" && (
            <>
              {update.notes && <pre className="updateNotes">{update.notes}</pre>}
              <p>{way === "page" ? t.updateWayPage : way === "installer" ? t.updateWayInstaller : t.updateWayRestart}</p>
            </>
          )}
          {phase === "downloading" && (
            <div className="meterTrack updateProgress" role="progressbar" aria-label={t.updateDownloading} aria-valuemin={0} aria-valuemax={100} aria-valuenow={update.percent ?? 0}>
              <div className="meterFill" style={{ width: `${update.percent ?? 0}%` }} />
            </div>
          )}
          {phase === "ready" && (
            <>
              <p>{way === "installer" ? t.updateReadyInstaller : t.updateReadyRestart}</p>
              {stations > 0 && <p className="statusWarn">{t.updateStations.replace("{n}", String(stations))}</p>}
            </>
          )}
          {phase === "problem" && <p className="statusWarn">{explain(update, t)}</p>}
        </div>

        <div className="wizardFooter">
          <button className="btnGhost" onClick={() => void bridge.page()}>{t.updatePage}</button>
          <div className="wizardNavRight">
            {phase === "available" && (way === "page"
              ? <button className="btnAccent" onClick={() => void bridge.page()}>{t.updateOpenPage}</button>
              : <button className="btnAccent" onClick={() => void bridge.download()}>{t.updateDownload}</button>)}
            {phase === "downloading" && <button onClick={() => void bridge.cancel()}>{t.updateCancel}</button>}
            {phase === "ready" && (
              <button className="btnAccent" onClick={() => void bridge.install()}>
                {way === "installer" ? t.updateOpenInstaller : t.updateInstall}
              </button>
            )}
            {phase === "problem" && <button className="btnAccent" onClick={retry}>{t.updateRetry}</button>}
          </div>
        </div>
      </div>
    </div>
  );
}
