import { useEffect, useState } from "react";
import { Link2, Loader2, Radio } from "lucide-react";
import { useLang } from "../i18n";
import { Hauptlogo } from "./Marke";
import { einladung, kernErreichbar, kernKandidaten, normalisiereKern, setzeKernBasis, zuletztBenutzt } from "../lib/kern";
import { adressen, beendeSuche, sucheKerne, type GefundenerKern } from "../lib/kernSuche";

/*
  Der erste Schritt der Handy-App: Wo steht die Anlage?

  Im Browser stellt sich die Frage nie — die Seite kommt vom Kern. Die App
  liegt auf dem Telefon, also muss sie die Adresse einmal erfahren.

  Der kurze Weg: Die App sucht im lokalen Netz und nennt, was sich dort
  meldet. Antippen genuegt. Das Feld darunter bleibt, denn in einem Netz, das
  Multicast sperrt, findet die Suche nichts. Dort hinein passen:

   · Der Einladungslink aus der Konsole, eingefuegt. Er traegt die Adresse.
     Ein Link mit `deviceId`, `label` oder `userId` legt ausserdem fest,
     als wer sich das Beltpack meldet.
   · Die nackte Adresse der Anlage, `192.168.0.10`. Der Standardport 4001
     wird angenommen.
   · Eine zuletzt benutzte Adresse — sie steht schon im Feld.

  GEPRUEFT WIRD, BEVOR GESPEICHERT WIRD. Eine Adresse, die niemand
  beantwortet, ist am Gurt waehrend einer Sendung der schlechteste Moment
  fuer eine Fehlersuche: lieber hier eine Sekunde warten und eine klare
  Antwort bekommen.
*/

const SUCHTAKT_MS = 1000;

/** Eine getippte Adresse: https zuerst, http nur, wenn dort niemand antwortet. */
async function ersterInReihe(kandidaten: string[]): Promise<string> {
  for (const kandidat of kandidaten) if (await kernErreichbar(kandidat)) return kandidat;
  return "";
}

/** Ein gefundener Kern mit mehreren Adressen: alle zugleich, denn eine unerreichbare braucht Sekunden. */
function schnellster(kandidaten: string[]): Promise<string> {
  return Promise.any(
    kandidaten.map(async (kandidat) => {
      if (await kernErreichbar(kandidat)) return kandidat;
      throw new Error(kandidat);
    }),
  ).catch(() => "");
}

export function KernVerbinden({ onVerbunden }: { onVerbunden: () => void }) {
  const { t } = useLang();
  const [eingabe, setEingabe] = useState(zuletztBenutzt);
  const [pruefe, setPruefe] = useState(false);
  const [fehler, setFehler] = useState("");
  const [gefunden, setGefunden] = useState<GefundenerKern[] | null>(null);

  useEffect(() => {
    setFehler("");
  }, [eingabe]);

  useEffect(() => {
    let aktiv = true;
    async function frage() {
      const stand = document.hidden ? undefined : await sucheKerne();
      if (aktiv && stand !== undefined) setGefunden(stand);
    }
    // Im Hintergrund sucht niemand: das kostet Akku und haelt das WLAN wach.
    const wechsel = () => {
      if (document.hidden) beendeSuche();
    };
    void frage();
    const uhr = setInterval(() => void frage(), SUCHTAKT_MS);
    document.addEventListener("visibilitychange", wechsel);
    return () => {
      aktiv = false;
      clearInterval(uhr);
      document.removeEventListener("visibilitychange", wechsel);
      beendeSuche();
    };
  }, []);

  /** Speichert die erste Adresse, unter der ein Kern antwortet. */
  async function pruefeUndMerke(kandidaten: string[], suche: (kandidaten: string[]) => Promise<string>): Promise<boolean> {
    setFehler("");
    setPruefe(true);
    const erreichbar = await suche(kandidaten);
    setPruefe(false);
    if (!erreichbar) {
      setFehler(t.connectNoAnswer.replace("{address}", kandidaten[0]));
      return false;
    }
    setzeKernBasis(erreichbar);
    return true;
  }

  async function nimm(kern: GefundenerKern) {
    if (await pruefeUndMerke(adressen(kern), schnellster)) onVerbunden();
  }

  async function verbinden() {
    const basis = normalisiereKern(eingabe);
    if (!basis) {
      setFehler(t.connectBadAddress);
      return;
    }
    if (!(await pruefeUndMerke(kernKandidaten(basis), ersterInReihe))) return;
    // Im Browser stehen diese Angaben in der Adresszeile und sind bei jedem
    // Aufruf wieder da. Die App startet immer ohne sie, also werden sie dort
    // abgelegt, wo das Beltpack seine eigene Kennung merkt.
    const { deviceId, label, userId } = einladung(eingabe);
    try {
      if (deviceId) localStorage.setItem("webClientId", deviceId);
      if (label || deviceId) localStorage.setItem("webClientLabel", label || deviceId);
      if (userId) localStorage.setItem("webClientUserId", userId);
    } catch {
      /* Speicher gesperrt: die Einrichtung fragt dann nach dem Namen. */
    }
    onVerbunden();
  }

  return (
    <div className="phoneSetupWrap">
      <div className="phoneSetupCard">
        <Hauptlogo className="verbindenLogo" alt={t.aboutCompany} />
        <h1>{t.connectTitle}</h1>
        <p>{t.connectIntro}</p>
        {gefunden && (
          <div className="verbindenGefunden" role="group" aria-label={t.connectFound}>
            <span className="phoneSetupLabel">{t.connectFound}</span>
            {gefunden.length === 0 && (
              <p className="phoneSetupHint">
                <Loader2 size={14} strokeWidth={1.75} className="verbindenDreht" aria-hidden="true" /> {t.connectSearching}
              </p>
            )}
            {gefunden.map((kern) => (
              <button key={kern.name} className="verbindenKern" onClick={() => void nimm(kern)} disabled={pruefe}>
                <Radio size={18} strokeWidth={1.75} aria-hidden="true" />
                <span>
                  <strong>{kern.name}</strong>
                  <small>{kern.hosts[0]}:{kern.port}</small>
                </span>
              </button>
            ))}
          </div>
        )}
        <label className="phoneSetupLabel">
          {t.connectAddress}
          <input
            className="phoneSetupInput"
            value={eingabe}
            onChange={(e) => setEingabe(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void verbinden();
            }}
            placeholder="192.168.0.10:4001"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            inputMode="url"
            enterKeyHint="go"
          />
        </label>
        <p className="phoneSetupHint">{t.connectHint}</p>
        {fehler && <p className="verbindenFehler">{fehler}</p>}
        <button className="phoneSetupBtn" onClick={() => void verbinden()} disabled={pruefe}>
          {pruefe ? (
            <>
              <Loader2 size={16} strokeWidth={1.75} className="verbindenDreht" aria-hidden="true" /> {t.connectChecking}
            </>
          ) : (
            <>
              <Link2 size={16} strokeWidth={1.75} aria-hidden="true" /> {t.connectGo}
            </>
          )}
        </button>
      </div>
    </div>
  );
}
