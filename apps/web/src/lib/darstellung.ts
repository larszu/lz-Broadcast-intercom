import { useCallback, useEffect, useState } from "react";

/*
  Hell, Dunkel und Auto (lzm-web).

  WARUM DIE WAHL NICHT EINFACH `prefers-color-scheme` UEBERLAESST: eine
  Intercom-Oberflaeche steht abwechselnd im abgedunkelten Regieraum und auf
  einer hellen Buehne. Das Telefon daneben kennt diesen Unterschied nicht —
  es folgt seinem Tagesplan. Also gibt es drei Zustaende und nicht zwei:
  `system` folgt dem Geraet, `light`/`dark` schlagen es.

  Die Wahl liegt in `localStorage` und ueberlebt den Neustart des Browsers.
  Jeder Zugriff ist eingepackt: in einem privaten Fenster oder mit
  gesperrtem Speicher wirft schon das Lesen, und eine Oberflaeche, die
  deshalb nicht startet, waere ein teurer Preis fuer eine Farbwahl.
*/

export type DarstellungWahl = "system" | "light" | "dark";
export type Darstellung = "light" | "dark";

const SCHLUESSEL = "lzi.darstellung";

export function aufgeloest(wahl: DarstellungWahl, systemDunkel: boolean): Darstellung {
  if (wahl === "system") return systemDunkel ? "dark" : "light";
  return wahl;
}

const gespeicherte = (): DarstellungWahl => {
  try {
    const roh = window.localStorage.getItem(SCHLUESSEL);
    return roh === "dark" || roh === "light" || roh === "system" ? roh : "system";
  } catch {
    return "system";
  }
};

const systemDunkel = (): boolean => {
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    // Kein matchMedia: die Anlage steht meistens im Dunkeln.
    return true;
  }
};

export function useDarstellung(): {
  darstellung: Darstellung;
  wahl: DarstellungWahl;
  setzeWahl: (w: DarstellungWahl) => void;
} {
  const [wahl, setWahl] = useState<DarstellungWahl>(gespeicherte);
  const [dunkel, setDunkel] = useState<boolean>(systemDunkel);

  useEffect(() => {
    let mql: MediaQueryList;
    try {
      mql = window.matchMedia("(prefers-color-scheme: dark)");
    } catch {
      return;
    }
    const beiWechsel = (e: MediaQueryListEvent) => setDunkel(e.matches);
    mql.addEventListener("change", beiWechsel);
    return () => mql.removeEventListener("change", beiWechsel);
  }, []);

  const darstellung = aufgeloest(wahl, dunkel);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", darstellung);
    // Die Adressleiste des Telefons faerbt sich mit — sonst steht ueber einer
    // hellen App ein anthrazitfarbener Streifen.
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", darstellung === "dark" ? "#1E1F23" : "#FAFAF8");
  }, [darstellung]);

  const setzeWahl = useCallback((w: DarstellungWahl) => {
    setWahl(w);
    try {
      window.localStorage.setItem(SCHLUESSEL, w);
    } catch {
      /* Speicher gesperrt — die Wahl gilt dann nur fuer diese Sitzung. */
    }
  }, []);

  return { darstellung, wahl, setzeWahl };
}
