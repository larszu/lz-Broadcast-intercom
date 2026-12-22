import { useState } from "react";
import { useLang, type Lang } from "../i18n";
import { DeviceLibrarySettings } from "./DeviceLibrarySettings";
import { UpdateButton } from "./DesktopUpdate";
import { Hauptlogo } from "./Marke";
import { kernUrl } from "../lib/kern";

export function HostSettings() {
  const { t, lang, setLang } = useLang();
  // In clear only in this answer; kept nowhere in the browser.
  const [controlKey, setControlKey] = useState("");

  async function issueControlKey() {
    const res = await fetch(kernUrl("/api/admin/control-key"), { method: "POST" });
    setControlKey(res.ok ? (await res.json()).key : "");
  }

  return (
    <div className="viewPanel">
      <h2>{t.settingsTitle}</h2>
      <div className="softSection">
        <h3>{t.settingsLanguage}</h3>
        <div className="settingsRow">
          <label>
            <input
              type="radio"
              name="uiLang"
              value="en"
              checked={lang === "en"}
              onChange={() => setLang("en" as Lang)}
            />
            {" "}{t.settingsLanguageEn}
          </label>
          <label>
            <input
              type="radio"
              name="uiLang"
              value="de"
              checked={lang === "de"}
              onChange={() => setLang("de" as Lang)}
            />
            {" "}{t.settingsLanguageDe}
          </label>
        </div>
      </div>
      <div className="softSection">
        <h3>{t.controlKeyTitle}</h3>
        <p className="softHint">{t.controlKeyIntro}</p>
        <button className="controlKeyBtn" onClick={() => { void issueControlKey(); }}>{t.controlKeyBtn}</button>
        {controlKey && <p className="softHint controlKeyShown">{t.controlKeyShown} <code>{controlKey}</code></p>}
      </div>
      <DeviceLibrarySettings />
      <div className="softSection">
        <h3>{t.settingsAbout}</h3>
        <Hauptlogo className="aboutLogo" alt={t.aboutCompany} />
        <p className="aboutLine">{t.appTitle}</p>
        <p className="aboutLine muted">{t.aboutVersion} {__APP_VERSION__}</p>
        <UpdateButton />
        <p className="aboutLine muted">{t.aboutCompany}</p>
        <p className="aboutLine"><a className="licencesLink" href="/open-source-licenses.txt" target="_blank" rel="noreferrer">{t.aboutLicences}</a></p>
      </div>
    </div>
  );
}
