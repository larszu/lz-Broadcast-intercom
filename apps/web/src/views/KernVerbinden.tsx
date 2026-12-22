import { useEffect, useState } from "react";
import { Link2, Loader2 } from "lucide-react";
import { useLang } from "../i18n";
import { Hauptlogo } from "./Marke";
import { einladung, kernErreichbar, kernKandidaten, normalisiereKern, setzeKernBasis, zuletztBenutzt } from "../lib/kern";

/*
  Der erste Schritt der Handy-App: Wo steht die Anlage?

  Im Browser stellt sich die Frage nie — die Seite kommt vom Kern. Die App
  liegt auf dem Telefon, also muss sie die Adresse einmal erfahren. Drei
  Wege fuehren hier zusammen, und alle drei enden in demselben Feld:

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

export function KernVerbinden({ onVerbunden }: { onVerbunden: () => void }) {
  const { t } = useLang();
  const [eingabe, setEingabe] = useState(zuletztBenutzt);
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
    let erreichbar = "";
    for (const kandidat of kernKandidaten(basis)) {
      if (await kernErreichbar(kandidat)) {
        erreichbar = kandidat;
        break;
      }
    }
    setPruefe(false);
    if (!erreichbar) {
      setFehler(t.connectNoAnswer.replace("{address}", basis));
      return;
    }
    setzeKernBasis(erreichbar);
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
