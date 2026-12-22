# Phone apps (iOS and Android)

The beltpack as a real app on the phone: install it once, open it, pick the
intercom, talk. No browser, no certificate warning, no link to paste.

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
press. That is the whole reason the plain-text path is allowed in both native
shells (`Info.plist`, `network_security_config.xml`): it covers the local
network the gear stands in, nothing beyond it.

| | Browser beltpack | App |
|---|---|---|
| Install | open a link | once from the store or as a build |
| Certificate warning | once per device, again after renewal | never |
| Microphone | only over HTTPS | always |
| Screen off | browser may suspend the tab | keeps running (background audio) |
| Finding the core | the page comes from it | address entered once, then remembered |

## Build

```bash
npm run app:sync        # builds the web UI and copies it into ios/ and android/
npm run ios:open        # opens Xcode
npm run android:open    # opens Android Studio
npm run app:bilder      # regenerates icon and splash from favicon.svg
npm run app:check       # the guard that CI runs
npm run app:probe       # the app path without a phone (see below)
```

`app:sync` is the one command that matters: Capacitor copies `apps/web/dist`
into both native projects. Everything else is the platform's own tooling.

Neither build runs on a machine without its SDK, and this project's Mac has no
JDK and no Android SDK. Both are built in CI instead — `.github/workflows/`
`android.yml` and `ios.yml` build on every change, start the app in an
emulator and a simulator, and upload screenshot, log and the debug APK as an
artifact. The APK installs on any Android phone with "unknown sources"
allowed; it is a debug build, not a store release.

### Testing it without a phone

`npm run app:probe` serves the built UI on its own port — a *foreign* origin, exactly the app's
situation — fakes `window.Capacitor` before the first script runs, and walks the whole way against a
running core: connect step, wrong address (clear answer?), right address (stored?), beltpack online
with its channels. It writes screenshots and prints the `[lzi-app]` line.

That covers what the dev server cannot: there, page and core share an origin, so an absolute path
works locally and is dead in the app. `THEME=light` for the light set, `KERN=` for another core.

## Connecting to a core

On first start the app asks for the address. Three things work:

- the **invite link** from the console (QR code or copied) — it carries the
  address *and* the device identity, so the beltpack shows up under the name
  the admin gave it
- the **bare address**, `192.168.0.10` — port 4001 is assumed
- the address used last — it is already in the field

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
| `UIBackgroundModes` → `audio` | iOS freezes the WebView when the screen goes off — the beltpack goes silent and deaf mid-show |
| `NSBonjourServices` | the app cannot find the core by mDNS later |

**Android** (`android/app/src/main/AndroidManifest.xml`)

| Permission | Why |
|---|---|
| `RECORD_AUDIO` | talking; Capacitor asks for it at runtime, but only if it is declared |
| `MODIFY_AUDIO_SETTINGS` | communication mode — otherwise the return path sounds like music playback, delayed and without echo cancellation |
| `ACCESS_NETWORK_STATE` | telling "no network" from "wrong address" |
| `WAKE_LOCK` | the screen must not go dark during a show |
| `usesCleartextTraffic` + `res/xml/network_security_config.xml` | from Android 9 on, plain text is off by default; the exception belongs in a visible file, not hidden in the manifest |

## Store release — what is still missing

Both apps build and run; neither is in a store.

- **iOS** needs the Apple Developer Program (99 USD a year). Without it the
  app runs in the simulator and, signed with a free account, for seven days on
  a connected device. With it: `ios:open`, set the team, Archive, TestFlight.
- **Android** needs a Play Console account (25 USD once) and a signing key,
  plus an AAB instead of the debug APK. Sideloading the APK from the CI
  artifact works today and is enough for a house that owns its phones.

## Known limits

- The core is entered by hand or scanned from the console's QR code. mDNS
  discovery is prepared (`NSBonjourServices`, the core announces itself) but
  not implemented — that needs a Capacitor plugin.
- The app uses one core at a time. Switching installations means
  **Other intercom…**, not a list.
- A Bluetooth talk key (issue #61) is not in yet.
