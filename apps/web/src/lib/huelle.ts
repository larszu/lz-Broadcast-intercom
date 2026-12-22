import { istNativeHuelle, plattform } from "./kern";

/*
  Die Einrichtung um die unveraenderte Oberflaeche herum, wenn sie in der
  Handy-App laeuft (Capacitor, `ios/` und `android/`).

  WARUM DAS NICHT IM BROWSER MITLAEUFT: Browser- und Desktop-Bau sollen
  sich durch die App nicht aendern. Also tut `huelleVorbereiten()` nichts,
  solange `Capacitor.isNativePlatform()` falsch ist, und was die
  Darstellung betrifft, haengt unter `html.lzi-app`.

  Es laeuft VOR dem ersten Rendern (main.tsx) und ist absichtlich synchron:
  wer `viewport-fit=cover` erst nach dem ersten Bild setzt, sieht die
  Oberflaeche einmal springen.

  Die Konsolenzeile am Ende ist der Beweis fuer die CI: ein Schirmbild
  allein koennte auch das Startbild sein. `android.yml` und `ios.yml`
  fallen durch, wenn sie fehlt.
*/
export function huelleVorbereiten(): boolean {
  if (!istNativeHuelle()) return false;
  const html = document.documentElement;
  html.classList.add("lzi-app", `lzi-${plattform()}`);
  document
    .querySelector("meta[name=viewport]")
    ?.setAttribute("content", "width=device-width, initial-scale=1, viewport-fit=cover, user-scalable=no");
  const bildschirm = `${window.screen.width}x${window.screen.height}`;
  const mikro = typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);
  console.info(
    `[lzi-app] ${plattform()} · ${bildschirm} · dpr ${window.devicePixelRatio}` +
      ` · sicher ${window.isSecureContext ? "ja" : "nein"} · mikro ${mikro ? "ja" : "nein"}`,
  );
  return true;
}
