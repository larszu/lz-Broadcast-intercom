import { Monitor, Moon, Sun } from "lucide-react";
import { useLang } from "../i18n";
import { useDarstellung, type DarstellungWahl } from "../lib/darstellung";

/*
  Der sichtbare Umschalter Auto · Hell · Dunkel (lzm-web, Abschnitt 3).

  Er steht im Kopf — in der Konsole oben rechts, am Beltpack in den
  Einstellungen —, nicht hinter einem Menue: wer im abgedunkelten Raum von
  einer hellen Oberflaeche geblendet wird, sucht nicht erst danach.
*/
export function DarstellungSegment({ klein = false }: { klein?: boolean }) {
  const { t } = useLang();
  const { wahl, setzeWahl } = useDarstellung();
  const groesse = klein ? 14 : 15;

  const punkte: Array<{ id: DarstellungWahl; label: string; icon: typeof Sun }> = [
    { id: "system", label: t.themeAuto, icon: Monitor },
    { id: "light", label: t.themeLight, icon: Sun },
    { id: "dark", label: t.themeDark, icon: Moon },
  ];

  return (
    <div className={`darstellungSeg ${klein ? "klein" : ""}`} role="group" aria-label={t.themeLabel}>
      {punkte.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          type="button"
          className={`darstellungBtn ${wahl === id ? "aktiv" : ""}`}
          aria-pressed={wahl === id}
          title={label}
          aria-label={label}
          onClick={() => setzeWahl(id)}
        >
          <Icon size={groesse} strokeWidth={1.75} aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}
