# Drittkomponenten

| Komponente | Lizenz | Ort | Hinweise |
|---|---|---|---|
| talktome (thepoison606/talktome) | Apache-2.0 | `vendor/talktome/`, abgeleitete Teile in `apps/`, `packages/` | `vendor/talktome/LICENSE`, `NOTICE`, `UPSTREAM.md` |
| mediasoup / mediasoup-client | ISC | npm-Abhängigkeit | – |
| socket.io | MIT | npm-Abhängigkeit | Protokoll der Panels |
| opusscript (libopus) | MIT / BSD-3-Clause | npm-Abhängigkeit | Opus-Dekoder für Mitschrift und PCM-Rückfall, Opus-Encoder für Ansagen |
| bonjour-service | MIT | npm-Abhängigkeit | mDNS-Ankündigung |

Jede ausgelieferte Fassung trägt die Lizenztexte mit: `scripts/build-licenses.mjs` erzeugt bei jedem Build `open-source-licenses.txt` aus den tatsächlich installierten Paketen (Setup → Settings & Logs → Open-source licences, auch in der Desktop-App). Electron, Chromium und Node.js liegen mit ihren Hinweisen neben der Anwendung.

`npm run license:check` prüft bei jedem CI-Lauf alle ausgelieferten npm-Pakete und die Cargo-Lockfiles unter `vendor/`.

Weitere npm-/Cargo-Abhängigkeiten stehen mit ihrer Lizenz in den jeweiligen Lockfiles. Aufgenommen werden nur freizügige Lizenzen und MPL-2.0 auf Dateiebene (LICENSE, Punkt 6). GPL/AGPL-Code wird nicht eingebunden.
