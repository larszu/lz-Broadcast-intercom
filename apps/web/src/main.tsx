// Public Sans liegt im Paket, nicht auf einem fremden Server: die Anlage
// steht oft ohne Internet im Veranstaltungsnetz, und ein Schriftabruf nach
// draussen waere ausserdem ein Datenabfluss (DSGVO).
import "@fontsource-variable/public-sans";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { LangProvider } from "./i18n";
import { huelleVorbereiten } from "./lib/huelle";
import { istNativeHuelle } from "./lib/kern";
import "./styles.css";

// In der Handy-App: Klassen, Viewport und die Beweiszeile fuer die CI.
// Im Browser ein No-op.
huelleVorbereiten();

// Browser beltpack as an installable app (PWA). Only in client mode: the
// operator UI is not meant to be installed on a phone, and the manifest's
// start page is the beltpack. Service workers need a secure context (HTTPS
// on the LAN, or localhost); on plain http the page works as before.
// Not in the phone app: its files are in the package, a second cache could
// only serve an older build after an update.
if (!istNativeHuelle() && new URLSearchParams(location.search).get("mode") === "client") {
  const manifest = document.createElement("link");
  manifest.rel = "manifest";
  manifest.href = "/manifest.webmanifest";
  document.head.appendChild(manifest);
  if (import.meta.env.PROD && window.isSecureContext && "serviceWorker" in navigator) {
    void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LangProvider>
      <App />
    </LangProvider>
  </StrictMode>
);
