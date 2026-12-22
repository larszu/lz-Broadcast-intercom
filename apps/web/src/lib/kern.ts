/*
  Wo der Kern steht.

  IM BROWSER ist die Frage beantwortet, bevor sie jemand stellt: die Seite
  kommt vom Kern, also gehen `/api/...` und `/ws` an dieselbe Herkunft.
  Genau das steht hier als leere Basis — kein Sonderfall, kein zweiter Weg.

  IN DER HANDY-APP gibt es diese Herkunft nicht. Die Oberflaeche liegt im
  Paket und wird von `capacitor://localhost` (iOS) bzw.
  `https://localhost` (Android) geladen; dort fuehrt `/api/state` ins Leere.
  Also muss die Adresse der Anlage einmal gesagt und dann gemerkt werden.

  WARUM DIE APP MIT `http` ARBEITEN DARF — UND DER BROWSER NICHT: Das
  Mikrofon gibt ein Browser nur in einem sicheren Kontext frei. Im Browser
  auf dem Telefon heisst das HTTPS, und weil der Kern ein selbst
  ausgestelltes Zertifikat traegt, muss man dessen Warnung erst wegklicken.
  Die App ist selbst schon ein sicherer Kontext: ihre Seite kommt aus dem
  Paket. Die Verbindung zum Kern ist von da an eine gewoehnliche Anfrage —
  `http://<anlage>:4001` genuegt, und niemand klickt mehr eine
  Zertifikatswarnung weg. Deshalb ist der Klartext-Weg in den nativen
  Huellen ausdruecklich erlaubt (Info.plist, network_security_config.xml):
  er gilt nur fuer das lokale Netz, in dem die Anlage steht.
*/

const SCHLUESSEL = "lzi.kern";

type CapacitorFenster = Window & {
  Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string };
};

/** Laeuft die Oberflaeche in der Handy-App (iOS/Android) statt im Browser? */
export function istNativeHuelle(): boolean {
  if (typeof window === "undefined") return false;
  const cap = (window as CapacitorFenster).Capacitor;
  return Boolean(cap?.isNativePlatform?.());
}

/** "ios", "android" — oder "web", wenn es der Browser ist. */
export function plattform(): string {
  if (typeof window === "undefined") return "web";
  return (window as CapacitorFenster).Capacitor?.getPlatform?.() || "web";
}

/**
 * Macht aus dem, was jemand eintippt oder einfuegt, eine Basis-Adresse:
 * `http://192.168.0.10:4001`. Ohne Schraegstrich am Ende, ohne Pfad.
 *
 * Erlaubt ist alles, was an der Anlage herumliegt: die nackte Adresse
 * (`192.168.0.10`), die mit Port, die mit Schema, und der komplette
 * Einladungslink aus dem QR-Code der Konsole. Aus dem Link wird nur die
 * Herkunft genommen — die Kennung des Geraets steht in seinen Parametern
 * und wird getrennt gelesen (siehe `einladung`).
 */
export function normalisiereKern(eingabe: string): string | null {
  const roh = eingabe.trim();
  if (!roh) return null;
  const mitSchema = /^[a-z][a-z0-9+.-]*:\/\//i.test(roh) ? roh : `http://${roh}`;
  let url: URL;
  try {
    url = new URL(mitSchema);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!url.hostname) return null;
  // Ohne Port meint fast immer den Kern auf seinem Standardport. Ein
  // Zahlendreher waere hier teurer als eine Annahme, die in der
  // Verbindungsprobe sofort auffliegt.
  if (!url.port && url.protocol === "http:") url.port = "4001";
  return `${url.protocol}//${url.host}`;
}

/** Was im Einladungslink sonst noch steckt: Geraet, Name, Benutzer. */
export function einladung(eingabe: string): Record<string, string> {
  try {
    const url = new URL(eingabe.trim());
    const felder: Record<string, string> = {};
    for (const name of ["deviceId", "label", "userId"]) {
      const wert = url.searchParams.get(name);
      if (wert) felder[name] = wert;
    }
    return felder;
  } catch {
    return {};
  }
}

let gemerkt: string | null = null;

/**
 * Die Basis fuer `/api/...` und `/ws`. Im Browser leer (gleiche Herkunft),
 * in der App die gespeicherte Adresse der Anlage.
 */
export function kernBasis(): string {
  if (!istNativeHuelle()) return "";
  if (gemerkt !== null) return gemerkt;
  try {
    gemerkt = window.localStorage.getItem(SCHLUESSEL) || "";
  } catch {
    gemerkt = "";
  }
  return gemerkt;
}

export function setzeKernBasis(basis: string): void {
  gemerkt = basis;
  try {
    if (basis) window.localStorage.setItem(SCHLUESSEL, basis);
    else window.localStorage.removeItem(SCHLUESSEL);
  } catch {
    /* Speicher gesperrt: die Adresse gilt dann nur fuer diese Sitzung. */
  }
}

/** Vollstaendige Adresse eines Kern-Pfads (`/api/state`). */
export function kernUrl(pfad: string): string {
  const basis = kernBasis();
  if (!basis) return pfad;
  return pfad.startsWith("/") ? basis + pfad : `${basis}/${pfad}`;
}

/** Die Adresse des WebSocket — aus derselben Basis, nur mit ws/wss. */
export function kernWsUrl(): string {
  const basis = kernBasis() || window.location.origin;
  return `${basis.replace(/^http/, "ws")}/ws`;
}

/**
 * Antwortet die Anlage unter dieser Adresse? Prueft gegen `/api/state`,
 * weil dieser Weg ohne Anmeldung offen ist — ein Beltpack kommt per
 * Einladung herein und hat kein Admin-Passwort.
 */
export async function kernErreichbar(basis: string, timeoutMs = 4000): Promise<boolean> {
  const abbruch = new AbortController();
  const timer = setTimeout(() => abbruch.abort(), timeoutMs);
  try {
    const res = await fetch(`${basis}/api/state`, { signal: abbruch.signal });
    if (!res.ok) return false;
    const stand = await res.json();
    // Ein beliebiger Webserver antwortet auch mit 200. Der Kern antwortet
    // mit seinem Zustand, und der hat Kanaele.
    return Boolean(stand && typeof stand === "object" && "channels" in stand);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
