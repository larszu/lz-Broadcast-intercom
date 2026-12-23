#!/usr/bin/env bash
#
# Den Weg durch die App im iPhone-Simulator fahren (scripts/app-durchlauf.js).
#   scripts/ios-durchlauf.sh <App.app> <Simulator-UDID> <Adresse oder Link>
#
# Mit SUCHE=1 muss die App den Kern vorher auch per mDNS finden.
#
# Das Skript kommt in eine KOPIE der gebauten App; das Original bleibt, wie
# es ausgeliefert wuerde. Der Simulator verlangt keine Signatur.
set -eu
APP="$1"; UDID="$2"; ADRESSE="$3"
APP_ID="${APP_ID:-de.zumpelars.lzintercom}"
OUT="${OUT:-ios-shots}"
HIER="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$OUT"
TMP="$(mktemp -d)"
LAUF=""
trap 'if [ -n "$LAUF" ]; then kill "$LAUF" 2>/dev/null || true; fi; rm -rf "$TMP"' EXIT
cp -R "$APP" "$TMP/App.app"
ADRESSE="$ADRESSE" SUCHE="${SUCHE:-}" node -e '
const fs = require("fs"), [html, skript] = process.argv.slice(1);
const code = `window.__lziAdresse=${JSON.stringify(process.env.ADRESSE)};window.__lziSuche=${Boolean(process.env.SUCHE)};\n${fs.readFileSync(skript, "utf8")}`;
fs.writeFileSync(html.replace("index.html", "durchlauf.js"), code);
fs.writeFileSync(html, fs.readFileSync(html, "utf8").replace("</body>", () => "<script src=\"/durchlauf.js\"></script></body>"));
' "$TMP/App.app/public/index.html" "$HIER/app-durchlauf.js"

xcrun simctl terminate "$UDID" "$APP_ID" 2>/dev/null || true
xcrun simctl uninstall "$UDID" "$APP_ID" 2>/dev/null || true
xcrun simctl install "$UDID" "$TMP/App.app"
xcrun simctl privacy "$UDID" grant microphone "$APP_ID"
: > "$OUT/durchlauf.txt"
xcrun simctl launch --console-pty "$UDID" "$APP_ID" > "$OUT/durchlauf.txt" 2>&1 &
LAUF=$!
for _ in $(seq 1 210); do
	if grep -q "lzi-probe\] FERTIG" "$OUT/durchlauf.txt"; then break; fi
	sleep 1
done
xcrun simctl io "$UDID" screenshot "$OUT/beltpack.png" >/dev/null 2>&1 || true
xcrun simctl terminate "$UDID" "$APP_ID" 2>/dev/null || true
grep "lzi-probe" "$OUT/durchlauf.txt" || true
if ! grep -q "lzi-probe\] FERTIG ok" "$OUT/durchlauf.txt"; then
	echo "::error::die App erreicht den Kern nicht oder bekommt kein Mikrofon"
	tail -n 40 "$OUT/durchlauf.txt"
	exit 1
fi
