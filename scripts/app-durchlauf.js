/*
  Der Weg durch die App, gefahren IN ihrer WebView: Adresse eingeben,
  verbinden, einrichten, online, Mikrofon, Tonweg.

  WARUM: Dass die App startet, beweist nicht, dass sie den Kern erreicht.
  Mixed Content (Android), ATS (iOS) und das selbst ausgestellte Zertifikat
  greifen erst in der echten WebView -- `app:probe` im Browser sieht sie nicht.

  Eingegeben wird, was `window.__lziAdresse` sagt; die CI nimmt den
  https-Einladungslink, weil genau der am Zertifikat scheitern kann.
  Mit `window.__lziSuche` muss vorher die Suche im Netz den Kern nennen.
  Android spielt das Skript ueber die WebView-Fernsteuerung ein
  (scripts/android-durchlauf.mjs), iOS ueber die index.html der gebauten
  Simulator-App (scripts/ios-durchlauf.sh). Im Produkt steckt es nicht.
*/
(async () => {
  const melde = (text) => console.info(`[lzi-probe] ${text}`);
  const warte = async (was, pruefung, ms = 30000) => {
    const ende = Date.now() + ms;
    while (Date.now() < ende) {
      const wert = pruefung();
      if (wert) return wert;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`${was} nach ${ms / 1000} s nicht erreicht; Seite: ${document.body.innerText.slice(0, 300).replace(/\s+/g, " ")}`);
  };
  const wege = [];
  const Original = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Original {
    constructor(...a) {
      super(...a);
      wege.push(this);
    }
  };
  try {
    const feld = await warte("Verbindungsschritt", () => document.querySelector(".phoneSetupInput[inputmode=url]"));
    if (window.__lziSuche) {
      // Der Kern laeuft auf demselben Rechner und meldet sich per mDNS.
      const kern = await warte("Fund im Netz", () => document.querySelector(".verbindenKern"), 60000);
      melde(`gefunden: ${kern.innerText.replace(/\s+/g, " ")}`);
    }
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(feld, window.__lziAdresse);
    feld.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 200));
    document.querySelector(".phoneSetupBtn").click();
    const weiter = await warte("Einrichtung", () =>
      !document.querySelector(".phoneSetupInput[inputmode=url]") && document.querySelector(".phoneSetupBtn"));
    melde(`verbunden mit ${localStorage.getItem("lzi.kern")}`);
    weiter.click();
    await warte("Online", () => document.querySelector(".phoneConn.on"));
    await warte("Kanaele", () => document.querySelectorAll(".phoneChannelCard").length > 0);
    melde(`online, ${document.querySelectorAll(".phoneChannelCard").length} Kanaele`);
    // Der Knopf des Beltpacks, nicht getUserMedia von hier: danach baut die
    // Oberflaeche den Sendeweg auf. "connected" heisst, dass ICE und DTLS zum
    // Medienport des Kerns stehen -- der einzige Tonweg, den es gibt.
    document.querySelector(".phoneMicEnableBtn").click();
    await warte("Tonweg", () => wege.some((w) => w.connectionState === "connected"), 40000);
    melde("Mikrofon offen, Tonweg steht");
    melde("FERTIG ok");
  } catch (e) {
    melde(`FERTIG fehler: ${e && e.message ? e.message : e}`);
  }
})();
