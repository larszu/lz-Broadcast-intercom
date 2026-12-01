# Drittkomponenten

| Komponente | Lizenz | Ort | Hinweise |
|---|---|---|---|
| talktome (thepoison606/talktome) | Apache-2.0 | `vendor/talktome/`, abgeleitete Teile in `apps/`, `packages/` | `vendor/talktome/LICENSE`, `NOTICE`, `UPSTREAM.md` |
| mediasoup / mediasoup-client | ISC | npm-Abhängigkeit | – |
| socket.io | MIT | npm-Abhängigkeit | Protokoll der Panels |
| opusscript (libopus) | MIT / BSD-3-Clause | npm-Abhängigkeit | Opus-Dekoder für Mitschrift |
| bonjour-service | MIT | npm-Abhängigkeit | mDNS-Ankündigung |

`npm run license:check` prüft bei jedem CI-Lauf alle ausgelieferten npm-Pakete und die Cargo-Lockfiles unter `vendor/`.

Weitere npm-/Cargo-Abhängigkeiten stehen mit ihrer Lizenz in den jeweiligen Lockfiles. Aufgenommen werden nur freizügige Lizenzen und MPL-2.0 auf Dateiebene (LICENSE, Punkt 6). GPL/AGPL-Code wird nicht eingebunden.
