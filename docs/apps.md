# Phone apps (iOS and Android)

The beltpack as a real app on the phone: install it once, open it, pick the
intercom, talk. No browser, no certificate warning.

The app is **the beltpack and nothing else**. The console — users, channels,
routing, keys — stays in the browser, where the admin sits anyway.

## Why an app at all, when the browser beltpack works

In the browser a phone beltpack needs HTTPS, because no browser hands out the
microphone otherwise. The core carries a self-signed certificate, so the first
visit costs a detour: *Advanced → Continue to …*, once per device, and again
after the certificate is renewed.

The app is a secure context by itself — its page ships inside the bundle. From
there the connection to the core is an ordinary request: `http://<core>:4001`
is enough, nobody clears a warning, and the microphone opens on the first
press. That is why plain text is allowed in both native shells. On iOS the
exception covers the local network only (`NSAllowsLocalNetworking`). Android
cannot express address ranges, so there it covers every address
(`network_security_config.xml`); the app only talks to the core that was
entered. Plain text also means what it says: whoever can read the production
network can read the signalling. The audio itself is WebRTC and encrypted.

| | Browser beltpack | App |
|---|---|---|
| Install | open a link | once from the store or as a build |
| Certificate warning | once per device, again after renewal | never |
| Microphone | only over HTTPS | always |
| Screen | stays on where the browser offers a wake lock | stays on while the app is in front |
| App in the background, phone locked | tab may be suspended | **not covered**, see [known limits](#known-limits) |
| Finding the core | the page comes from it | found in the local network, or address entered once; then remembered |

## Build

```bash
npm run app:sync        # builds the web UI and copies it into ios/ and android/
npm run ios:open        # opens Xcode
npm run android:open    # opens Android Studio
npm run app:bilder      # regenerates icon and splash from scripts/app-symbol.svg (copied from lz-icons)
npm run app:check       # the guard that CI runs
npm run app:probe       # the app path without a phone (see below)
```

`app:sync` is the one command that matters: Capacitor copies `apps/web/dist`
into both native projects. Everything else is the platform's own tooling.

Neither build runs on a machine without its SDK, and this project's Mac has no
JDK and no Android SDK. Both are built in CI instead — `.github/workflows/`
`android.yml` and `ios.yml` build on every change, start the app in an
emulator and a simulator, connect it to a running core there, open the
microphone, and upload screenshots, log and the debug APK as an artifact. The APK installs on any Android phone with "unknown sources"
allowed; it is a debug build, not a store release.

### Testing it without a phone

`npm run app:probe` serves the built UI on its own port — a *foreign* origin, exactly the app's
situation — fakes `window.Capacitor` before the first script runs, and walks the whole way against a
running core: connect step, wrong address (clear answer?), right address (stored?), beltpack online
with its channels. It writes screenshots and prints the `[lzi-app]` line.

That covers what the dev server cannot: there, page and core share an origin, so an absolute path
works locally and is dead in the app. `THEME=light` for the light set, `KERN=` for another core.

What a desktop browser cannot show is what the native WebViews forbid: mixed content, App Transport
Security, the self-signed certificate. `scripts/app-durchlauf.js` walks the same way inside the real
app. CI pastes the **https invite link** on both platforms and expects *online* and a live microphone.
On a Mac with a simulator runtime, after `npm run app:sync` and an Xcode simulator build:

```bash
scripts/ios-durchlauf.sh <path/to/App.app> <simulator-udid> "https://<lan-ip>:4443/?mode=client"
```

## Connecting to a core

On first start the app searches the local network and lists the intercoms that
announce themselves (mDNS, `_lzintercom._tcp`). Tap one and it connects. The
list is a suggestion, not a proof: anyone in the network can announce a name, so
the address is shown with it.

Where multicast is blocked, or the core runs with `INTERCOM_MDNS=0`, the list
stays empty. Then the field takes one of these:

- the **invite link** copied from the console. It carries the address. If the
  console is open over HTTPS, the link names the HTTPS port, whose
  self-signed certificate the app cannot accept; on a LAN address the app
  then uses the core's HTTP port. A link that also has `deviceId`, `label` or
  `userId` sets who the beltpack signs in as
- the **bare address**, `192.168.0.10` — port 4001 is assumed
- the address used last — after **Other intercom…** it is already in the field

The address is checked before it is stored: the app asks the core for
`/api/state` and only continues when an intercom answers. A wrong address
that only fails later, at the belt, during a show, is the worst place for
that discovery.

To move to another installation: gear icon → **Other intercom…**.

## What the app does differently

Everything in `apps/web/src` runs unchanged in the browser; only these parts
know about the shell:

| File | What it does in the app |
|---|---|
| `apps/web/src/lib/kern.ts` | where the core is — empty in the browser (same origin), the stored address in the app; every `/api/...` and the WebSocket go through it |
| `apps/web/src/lib/huelle.ts` | `html.lzi-app`, `viewport-fit=cover`, and the `[lzi-app]` console line CI checks |
| `apps/web/src/views/KernVerbinden.tsx` | the connect step |
| `apps/web/src/lib/kernSuche.ts` | the search; the listening is done by `CoreFinderPlugin.swift` (iOS) and `CoreFinder.java` (Android) |
| `apps/web/src/App.tsx` | in the shell it is always client mode — the console is not on a belt |

`npm run app:check` holds that together: no absolute `fetch("/api/...")`
anywhere but `kern.ts`, the WebSocket only through `kernWsUrl()`, and the
permissions present in `Info.plist` and `AndroidManifest.xml`. In the browser
an absolute path is correct and in the app it is dead — silently, which is why
a guard says it and not a comment.

## Permissions, and why each one is there

**iOS** (`ios/App/App/Info.plist`)

| Key | Without it |
|---|---|
| `NSMicrophoneUsageDescription` | the app crashes on the first press of the talk key instead of asking |
| `NSLocalNetworkUsageDescription` | iOS never asks about the local network, and the core stays unreachable |
| `NSAppTransportSecurity` → `NSAllowsLocalNetworking` | iOS blocks the plain-text connection to the core |
| `UIBackgroundModes` → `audio` | iOS suspends the app as soon as it leaves the foreground. With it, running audio *may* continue; not measured on a device yet |
| `NSBonjourServices` | the search would never see the core |

**Android** (`android/app/src/main/AndroidManifest.xml`)

| Permission | Why |
|---|---|
| `RECORD_AUDIO` | talking; Capacitor asks for it at runtime, but only if it is declared |
| `MODIFY_AUDIO_SETTINGS` | communication mode — otherwise the return path sounds like music playback, delayed and without echo cancellation |
| `CHANGE_WIFI_MULTICAST_STATE` | the search: without a multicast lock the WLAN drops the answers |
| `ACCESS_NETWORK_STATE` | telling "no network" from "wrong address" |
| `usesCleartextTraffic` + `res/xml/network_security_config.xml` | from Android 9 on, plain text is off by default; the exception belongs in a visible file, not hidden in the manifest |

## Store release — what is still missing

Both apps build and run; neither is in a store.

- **iOS** needs signing with the Apple Developer team, then Archive and
  TestFlight (`npm run ios:open`).
- **Android** needs a Play Console account (25 USD once) and a signing key,
  plus an AAB instead of the debug APK. Sideloading the APK from the CI
  artifact works today and is enough for a house that owns its phones.

## Known limits

- **Background.** The app keeps the screen on while it is in front. Android has
  no foreground service yet, so after switching apps or locking the phone the
  system may cut microphone and connection. On iOS the behaviour is not
  measured. Until then: app in front, phone unlocked.
- The app has no QR scanner: scanning the console's code with the camera opens
  the browser beltpack.
- The search is tested in the iOS simulator against a running core and in the
  Android emulator against a service of its own, not yet on a phone in a WLAN.
- The app uses one core at a time. Switching installations means
  **Other intercom…**, not a list.
- A Bluetooth talk key (issue #61) is not in yet.
