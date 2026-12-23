/*
  Kerne im lokalen Netz finden, statt ihre Adresse zu tippen.

  Der Kern meldet sich per mDNS an (apps/server/src/discovery.ts). Eine
  WebView kann mDNS nicht hoeren; das tun die nativen Huellen, iOS in
  CoreFinderPlugin.swift und Android in CoreFinder.java. Im Browser gibt es
  die Suche nicht und sie wird nicht gebraucht: die Seite kommt vom Kern.

  Ein Treffer ist ein Vorschlag, kein Beweis: anmelden kann sich jeder im
  Netz. Deshalb steht die Adresse dabei, und verbunden wird wie bei einer
  getippten erst, wenn dort ein Kern antwortet.
*/

export interface GefundenerKern {
  name: string;
  hosts: string[];
  port: number;
}

type Huelle = Window & {
  Capacitor?: { nativePromise?: (plugin: string, methode: string, optionen?: object) => Promise<unknown> };
};

const ruf = (methode: "search" | "stop"): Promise<unknown> | undefined =>
  (window as Huelle).Capacitor?.nativePromise?.("CoreFinder", methode, {});

/** Der Stand der Suche; der erste Aufruf startet sie. `null`, wo es keine gibt. */
export async function sucheKerne(): Promise<GefundenerKern[] | null> {
  try {
    const antwort = (await ruf("search")) as { cores?: GefundenerKern[] } | undefined;
    return antwort?.cores ? [...antwort.cores].sort((a, b) => a.name.localeCompare(b.name)) : null;
  } catch {
    // Eine aeltere App ohne die Suche.
    return null;
  }
}

export function beendeSuche(): void {
  void ruf("stop")?.catch(() => {});
}

/** Ein Kern mit mehreren Netzen nennt mehrere Adressen; dieses Telefon erreicht vielleicht nur eine. */
export function adressen(kern: GefundenerKern): string[] {
  return kern.hosts.map((host) => `http://${host}:${kern.port}`);
}
