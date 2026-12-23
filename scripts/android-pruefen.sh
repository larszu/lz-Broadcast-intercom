#!/usr/bin/env bash
#
# Die Android-App im laufenden Emulator pruefen — aufgerufen aus
# .github/workflows/android.yml.
#
# WARUM DAS EINE DATEI IST UND NICHT IM WORKFLOW STEHT: Der
# android-emulator-runner fuehrt jede ZEILE seines `script:` einzeln als
# `sh -c` aus. Eine Schleife ueber mehrere Zeilen bricht deshalb mitten
# entzwei ("Syntax error: end of file unexpected"), und zwar erst, nachdem
# der Emulator zehn Minuten lang gebootet hat. Ein Aufruf, eine Datei.
#
# Geprueft wird nicht, ob sich das Projekt uebersetzen laesst — das sagt
# schon Gradle. Geprueft wird, ob die WebView wirklich hochkommt und
# sprechen koennte: die Zeile [lzi-app] aus apps/web/src/lib/huelle.ts
# steht erst da, wenn die Oberflaeche laeuft, und sagt mit, ob der Kontext
# sicher ist und das Mikrofon erreichbar waere. Ein Schirmbild allein
# koennte auch das Startbild sein.
set -eu

APP_ID="${APP_ID:-de.zumpelars.lzintercom}"
PRAEFIX="${PRAEFIX:-lzi-app}"
APK="${APK:-android/app/build/outputs/apk/debug/app-debug.apk}"
OUT="${OUT:-android-shots}"

mkdir -p "$OUT"
adb install -r "$APK"
# Die Suche nach dem Kern (CoreFinder.java) gegen einen Dienst, den der
# Emulator selbst anmeldet: das mDNS des Rechners kommt hier nicht an.
adb install -r android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb shell am instrument -w -e class "$APP_ID.CoreFinderTest" "$APP_ID.test/androidx.test.runner.AndroidJUnitRunner" | tee "$OUT/suche.txt"
if ! grep -q "OK (1 test)" "$OUT/suche.txt"; then
	echo "::error::die Suche nach dem Kern findet nichts"
	exit 1
fi
# Mikrofon ohne Nachfrage — nur im Emulator, damit der Start nicht an
# einem Systemdialog haengen bleibt.
adb shell pm grant "$APP_ID" android.permission.RECORD_AUDIO || true
adb logcat -c
adb shell am start -n "$APP_ID/.MainActivity"

# Auf die BEDINGUNG warten, nicht auf die Uhr: eine kalte WebView braucht
# mal fuenf und mal fuenfzig Sekunden.
erschienen=0
for _ in $(seq 1 120); do
	adb logcat -d > "$OUT/logcat.txt" 2>/dev/null || true
	if grep -q "$PRAEFIX" "$OUT/logcat.txt"; then
		erschienen=1
		break
	fi
	sleep 1
done

# Die Zeile steht vor dem ersten gezeichneten Bild — kurz nachlaufen
# lassen, sonst zeigt das Schirmbild noch das Startbild.
sleep 4
adb exec-out screencap -p > "$OUT/start.png" || true
adb logcat -d > "$OUT/logcat.txt"
cp "$APK" "$OUT/" || true

if [ "$erschienen" != 1 ]; then
	echo "::error::keine [$PRAEFIX]-Zeile — die WebView hat die App nicht gestartet"
	tail -n 80 "$OUT/logcat.txt"
	exit 1
fi

zeile=$(grep -m1 "$PRAEFIX" "$OUT/logcat.txt")
echo "$zeile"

# Ohne sicheren Kontext gibt die WebView das Mikrofon nicht frei, und ein
# Beltpack, das nicht sprechen kann, ist keines.
case "$zeile" in
*"sicher nein"*)
	echo "::error::die WebView laeuft nicht in einem sicheren Kontext — getUserMedia bliebe gesperrt"
	exit 1
	;;
esac
case "$zeile" in
*"mikro nein"*)
	echo "::error::navigator.mediaDevices fehlt — die App kann nicht sprechen"
	exit 1
	;;
esac

# Der https-Einladungslink: Zertifikat und Mixed Content greifen erst in der
# echten WebView. 10.0.2.2 ist im Emulator der Rechner, auf dem der Kern laeuft.
ergebnis=0
node scripts/android-durchlauf.mjs "https://10.0.2.2:4443/?mode=client" || ergebnis=$?
adb exec-out screencap -p > "$OUT/beltpack.png" || true
adb logcat -d > "$OUT/logcat.txt"
exit "$ergebnis"
