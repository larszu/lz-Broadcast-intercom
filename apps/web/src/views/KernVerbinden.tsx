import { useEffect, useState } from "react";
import { Link2, Loader2 } from "lucide-react";
import { useLang } from "../i18n";
import { Hauptlogo } from "./Marke";
import { einladung, kernBasis, kernErreichbar, normalisiereKern, setzeKernBasis } from "../lib/kern";

/*
  Der erste Schritt der Handy-App: Wo steht die Anlage?

  Im Browser stellt sich die Frage nie — die Seite kommt vom Kern. Die App
  liegt auf dem Telefon, also muss sie die Adresse einmal erfahren. Drei
  Wege fuehren hier zusammen, und alle drei enden in demselben Feld:

   · Der Einladungslink aus der Konsole (QR-Code oder kopiert). Er bringt
     Adresse UND Geraetekennung mit; beides wird uebernommen, und das
     Beltpack steht danach unter dem Namen da, den der Admin vergeben hat.
   · Die nackte Adresse der Anlage, `192.168.0.10`. Der Standardport 4001
     wird angenommen.
   · Eine zuletzt benutzte Adresse — sie steht schon im Feld.

  GEPRUEFT WIRD, BEVOR GESPEICHERT WIRD. Eine Adresse, die niemand
  beantwortet, ist am Gurt waehrend einer Sendung der schlechteste Moment
  fuer eine Fehlersuche: lieber hier eine Sekunde warten und eine klare
  Antwort bekommen.
*/

export function KernVerbinden({ onVerbunden }: { onVerbunden: () => void }) {
  const { t } = useLang();
  const [eingabe, setEingabe] = useState(kernBasis());
  const [pruefe, setPruefe] = useState(false);
  const [fehler, setFehler] = useState("");

  useEffect(() => {
    setFehler("");
  }, [eingabe]);

  async function verbinden() {
    const basis = normalisiereKern(eingabe);
    if (!basis) {
      setFehler(t.connectBadAddress);
      return;
    }
    setPruefe(true);
    const erreichbar = await kernErreichbar(basis);
    setPruefe(false);
    if (!erreichbar) {
      setFehler(t.connectNoAnswer.replace("{address}", basis));
      return;
    }
    setzeKernBasis(basis);
    // Was der Einladungslink sonst noch mitbringt, geht denselben Weg wie
    // im Browser: ueber die Adresszeile in den Beltpack.
    const felder = einladung(eingabe);
    const such = new URLSearchParams(window.location.search);
    such.set("mode", "client");
    for (const [name, wert] of Object.entries(felder)) such.set(name, wert);
    window.history.replaceState(null, "", `${window.location.pathname}?${such.toString()}`);
    onVerbunden();
  }

  return (
    <div className="phoneSetupWrap">
      <div className="phoneSetupCard">
        <Hauptlogo className="verbindenLogo" alt={t.aboutCompany} />
        <h1>{t.connectTitle}</h1>
        <p>{t.connectIntro}</p>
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
