import hauptlogoDunkel from "../assets/brand/lzm_hauptlogo_offwhite.svg";
import hauptlogoHell from "../assets/brand/lzm_hauptlogo_navy.svg";
import signetDunkel from "../assets/brand/lzm_signet_offwhite_tally.svg";
import signetHell from "../assets/brand/lzm_signet_navy_tally.svg";

/*
  Logo und Signet in den Farben des Kits — und zwar in der, die zur Flaeche
  passt.

  GEMESSEN am 2026-12-22, als Hell dazukam: auf der Startkarte stand das
  Off-White-Logo auf weissem Grund und war schlicht weg. Dasselbe wie in
  LZ-Ordnerstruktur, wo ein weisses PNG unsichtbar wurde.

  Der Wechsel laeuft ueber CSS und nicht ueber den React-Zustand: beide
  Fassungen stehen im Dokument, und die Regeln unter `.markeHell` /
  `.markeDunkel` blenden die falsche aus. Ein Hook haette hier vier
  unabhaengige Zustaende erzeugt — einer je Logo —, und ein Tipp auf „Hell"
  haette nur den aktualisiert, der den Umschalter traegt.

  Die Farben kommen aus dem Kit und nie aus `--accent`: das Logo gehoert der
  Marke, nicht dem Farbschema der Oberflaeche.
*/

export function Hauptlogo({ className = "", alt }: { className?: string; alt: string }) {
  return (
    <>
      <img className={`${className} markeDunkel`} src={hauptlogoDunkel} alt={alt} />
      <img className={`${className} markeHell`} src={hauptlogoHell} alt="" aria-hidden="true" />
    </>
  );
}

export function Signet({ className = "" }: { className?: string }) {
  return (
    <>
      <img className={`${className} markeDunkel`} src={signetDunkel} alt="" aria-hidden="true" />
      <img className={`${className} markeHell`} src={signetHell} alt="" aria-hidden="true" />
    </>
  );
}
