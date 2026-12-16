# PROJECT_CONTEXT – lz-Broadcast-intercom
Stand 2026-12-16 · erzeugt aus Issues, PRs, Doku, git log, Memory (keine Chats) · Verifikationsstatus je Punkt: getestet / nur gebaut / unklar

## Zweck, Zielgruppe, Reife, Version
- Selbst gehostetes, browserbasiertes Produktions-Intercom für Live-Events und Broadcast: Partylines, Direktrufe, Browser- und Hardware-Beltpacks (Ethernet, DECT, WiFi); Vorbilder Green-GO und Eyevinn Open Intercom (README, gh repo view).
- Öffentliches Repo, proprietäre Lizenz, Nutzung der Builds kostenlos; `vendor/talktome/` unter Apache-2.0 (README "License", PR #55).
- Reife: README-Hinweis "Currently under development"; Epic #56 "fertiges Intercom" ist offen.
- Version: neuester Release v0.2.0 vom 2026-12-01 (gh release); package.json steht auf 0.1.0.
- Aufbau: Core (express/ws, mediasoup), Web-Beltpack (PWA), Desktop (Electron 45), Companion-Modul, Plugin-Bridge (VST), Vosk-Transkription, Gerätebibliothek, Plan-Import `avplan-intercom` (README, docs/plan-import.md).

## Entscheidungen (Datum, Quelle, wer: Nutzer/KI)
- 2026-09-27 Oberfläche einsprachig, Englisch als Quelle, Deutsch übersetzt (PR #28, #29; Suite-Regel E-28).
- 2026-09-28 Umbenennung in "LZ Broadcast Intercom" mit Icon und Firmenlogo (PR #37; Nutzer).
- 2026-09-25/27 Anbindung an Gerätebibliothek devices.zumpelars.de, eigene Typen automatisch hochladen, offline arbeitsfähig (PR #26, #27, #36).
- 2026-10-14 Live-Untertitel: jede Transkriptzeile als OSC an LZ Vision Mixer, Standard 127.0.0.1:4210 (PR #41).
- 2026-12-01 Ziel (Nutzer, Epic #56): vollständiges, selbst gehostetes Intercom, überall lauffähig.
- 2026-12-01 talktome (Apache-2.0, mediasoup) als Medien-Engine übernehmen, eigene Stärken (Rollen, Transkription, Stichwort-Regeln, Captions) behalten (Epic #49; Analyse KI, Auftrag Nutzer). Umgesetzt in PR #50 bis #54: mediasoup im Kern, WebRTC-Beltpack, Programm-Feed mit Bild, Headless-Panel-Protokoll, Zugangsschlüssel statt Standardpasswort.
- 2026-12-01 Lizenz erlaubt Drittcode (Apache/MIT/BSD/MPL) und beauftragte Entwicklung ausdrücklich (PR #55; Nutzer).
- 2026-12-01 Bridge selbst bauen aus Tauri/Rust-Quelltext unter vendor/talktome, Zertifikats-Pinning statt "TLS-Prüfung aus", Schlüssel im System-Schlüsselbund (#59; Entscheidung Nutzer).
- 2026-12-01 Admin-Anmeldung ohne Standardpasswort (min. 10 Zeichen), Einrichtung beim ersten Start, mDNS `_lzintercom._tcp` (#57, PR #63).
- 2026-11-25 private Angaben aus dem Companion-Modul entfernt (PR #46, Memory-Regel Anlagen-IPs nicht ins Repo).

## Abgelehnt oder verworfen (mit Grund)
- MIDI und lokale Befehle als Stichwort-Aktion: nativer Moduleinbau auf jedem Host bzw. eine Transkriptzeile darf nicht bestimmen, was auf dem Core läuft (docs/future-feature-requests.md).
- Regel-Presets für Show-Caller usw. zurückgestellt: bräuchten echte OSC-Adressen, erfundene würden falsche Cues auslösen (ebenda).
- Mehrsprachige Live-Übersetzung zurückgestellt: kein Modell oder bezahlter Dienst gewählt (ebenda).
- Phrase-Wörterbuch (Vosk-Grammatik) zurückgestellt: würde alles außer den Listenwörtern stumm schalten, braucht Tests mit echtem Showton (ebenda).
- Dante nur über AES67 Multicast, kein Audinate-SDK (#60).

## Bekannte Bugs und Grenzen
- Behoben: Desktop-Renderer lief nach App-Ende mit ~580 % CPU weiter (#40, PR #45).
- Transkription: Gesundheitsanzeige nur teilweise (Last, Drops, Latenz offen); Modell-Verwaltung nur kleine EN/DE-Vosk-Modelle (docs/future-feature-requests.md).
- Dante-Direktanbindung, Android/iOS, eigene Hardware nicht vorhanden (#60, #61, #62).
- Dante-AES67 nur Multicast (#60).
- Sieben offene Dependabot-PRs (#65 bis #71); der Dependabot-Lauf für "tar" am 2026-12-16 schlug fehl (gh run list).

## Verifikationsstand je Kernfunktion
| Funktion | Stand | Beleg |
| --- | --- | --- |
| Build und Tests auf main | getestet (CI grün) | CI success 2026-12-14, Commit c6f3ee3 |
| mediasoup-Medienweg, WebRTC-Beltpack | nur gebaut mit Tests im PR, Praxis im Netz unbelegt | PR #50 bis #52 |
| Admin-Anmeldung, mDNS | nur gebaut | PR #63 |
| Programm-Feed Ton und Bild | nur gebaut | PR #53 |
| Transkription (Vosk), Stichwortregeln, Captions | nur gebaut, nicht mit echtem Showton getestet | PR #31, #33, #41; future-feature-requests |
| Desktop-App Electron 45 | nur gebaut, Installer-Test unklar | PR #64, release.yml |
| Companion-Modul | unklar | companion-module/, PR #46 |
| Hardware-Beltpacks (DECT/WiFi) | unklar, Modell in Software, keine Hardware belegt | README |

## Abhängigkeiten zu anderen LZ-Repos
- lz-vision-mixer: Live-Untertitel per OSC (PR #41).
- lz-planner-suite: Intercom-Plan `avplan-intercom` wird importiert (docs/plan-import.md); Planer-Seite unbelegt.
- devices.zumpelars.de (Geräte-Bibliothek, Repo unbelegt): PR #26.
- Bitfocus Companion: Modul im Repo (companion-module/).
- Fremd: talktome (thepoison606), Eyevinn Open Intercom, Green-GO als Vorbild.

## Offene Punkte (Issues)
#62 Eigene Hardware (Pi-Sprechstelle, 4-Draht, ESP32-Beltpack) · #61 Android/iOS-Beltpack mit BLE-Taste · #60 Dante über AES67 · #59 Bridge selbst bauen (TLS-Pinning) · #58 Desktop-App Electron Node 22, mediasoup-Worker mitpacken (PR #64 erledigt Teile, Issue noch offen) · #56 Epic fertiges Intercom · #49 Epic talktome-Integration · #48 Programm-Feed und Headless-Pi-Panel (Feed gebaut, Pi/Stream Deck unbelegt) · #47 Feature-Vergleich · #44 Offene Intercoms, Green-GO-API, 4-Draht · #43 Vergleich Intercom-Ablösung, Riedel NSA-002 · #42 Talkback-Mitschrift je Partyline, lokal gerechnet.

## Widersprüche Doku/Code
- package.json version 0.1.0, Release v0.2.0 (package.json, gh release).
- README: Pages "Measured 2026-09-09: built, not published", Repo-Homepage ist inzwischen gesetzt (README, gh repo view); Stand veraltet.
- docs/future-feature-requests.md "Status as of 2026-09-27", seither Transkription/OSC/WebRTC erweitert; Stand nicht fortgeschrieben.
- README beschreibt Medien als mediasoup, Plugin-Bridge als WebSocket; #59 plant ein anderes Bridge-Konzept (Tauri) noch nicht gebaut (README, #59).
