# LZ Broadcast Intercom

[Product page](https://intercom.zumpelars.de/en/) · [Downloads](https://intercom.zumpelars.de/en/#product-status) · Free to use.

LZ Broadcast Intercom is a self-hosted, browser-based production intercom system for live events and broadcast productions. Inspired by the architecture of [Green-GO](https://green-go.eu) wireless intercoms and the open-source [Eyevinn Open Intercom](https://github.com/Eyevinn/intercom-manager) project.

> ⚠️ **Currently under development.**

---

## The web page

Every push to the default branch builds this repo's page from
`.github/workflows/pages.yml` and publishes it:

**https://larszu.github.io/lz-Broadcast-intercom/**

The workflow **asks the Pages API before it configures anything.** With no
Pages site it still builds — that is a real check — and skips only the
publishing step, with a warning and the one missing step in the run summary.
A run that must stay red for a click nobody made teaches people to ignore red.

Measured 2026-09-09: **built, not published.** The build runs and passes; the
`deploy` job is skipped because this repo has no Pages site yet. That switch is
the one thing no workflow can flip (`GITHUB_TOKEN` may not create a site):
Settings → Pages → Source → **GitHub Actions**. After that the next push
publishes by itself — nothing in this repo needs changing.

---
## Features

- **Group channels (Partylines)** — multi-party talk groups, each user can hold up to 8 configurable slots
- **System channels** — three always-present channels: Announcement, Emergency, Program
- **Direct calls** — temporary 1:1 channels that auto-open when a user initiates a call, no pre-configuration on the receiver side
- **User Profiles / Presets** — per-user slot configuration (which groups/direct targets/system channels appear on each slot)
- **Role-based permissions** — `admin`, `director`, `operator`, `talent` roles gate talk/listen/transcription and management rights
- **Admin sign-in** — setup, users, keys and every other change need the admin. The password is set at first start (there is no default; at least 10 characters), the session is an HttpOnly cookie for twelve hours. The first start also shows where the core is reachable and takes the first partylines. Reading the state and the beltpacks' own WebSocket stay open: beltpacks come in by invite link. Bitfocus Companion gets a **control key** (Setup → Settings & Logs) that may press keys, load a show and make the [announcements](#announcements-from-another-program) the admin has allowed — nothing else
- **Found without an address** — the core announces itself by mDNS as `_lzintercom._tcp` with its HTTPS port, media port and certificate fingerprint
- **Device Manager** — hardware beltpacks (Ethernet/DECT/WiFi) with full config; browser beltpacks via invite link, which the admin can **revoke** (removed and refused until restored; the phone says so and reconnects by itself once restored)
- **Online means connected** — monitor, device list and Companion show the same: a station is online while it holds its connection (or keeps sending heartbeats) and offline as soon as that ends. One that vanishes while talking is released after five seconds; a short dropout keeps the talk. If it cannot even close its connection (Wi-Fi gone, battery dead), the core notices after about 20 seconds without an answer. A new browser client also detects a silent core in about 20–25 seconds on an active page (even while only listening), retires the old socket and reconnects; on return from a suspended mobile page it checks the actual elapsed time. The previous behavior is preserved when connecting to an older core. Real locked-screen Wi-Fi loss still needs a device test.
- **Companion / Stream Deck control** — REST control endpoint plus a ready-to-use [Bitfocus Companion module](companion-module/) (`companion-module/`)
- **Audio transcription** — optional Vosk speech-to-text per channel; the transcript view (Monitor → Transcripts) filters by channel and text, pins channels to the front (per browser) and counts unread lines of channels filtered out, takes operator **bookmarks** ("cue 34 late") in the same timeline, and exports the show's transcript as **TXT, SRT or JSON** (`GET /api/transcript?format=txt|srt|json[&channel=<id>]`, bookmark via `POST /api/transcript/bookmark`). The server keeps the last 5,000 lines and bookmarks. See [Transcription and privacy](#transcription-and-privacy)
- **Keyword rules** (Setup → Automation) — a word or phrase in a transcript line sends an **OSC** message (UDP; address, then text, channel, speaker, keyword as strings) or a **webhook** (POST JSON), optionally only for one channel; whole words only, at most once per second per rule, a *Test* button sends a sample line. Stored in the show config; REST under `/api/automation/rules`
- **Live captions** (Setup → Automation) — every transcript line of all or chosen channels goes out immediately as one **OSC** message, by default `/lzvm/caption s:text` to [LZ Vision Mixer](https://github.com/larszu/lz-vision-mixer) (`127.0.0.1:4210`), which shows it in its captions graphic; optionally as "Speaker: text" and with a layer number as a second `i` argument; at most 10 lines per second, a *Test* button sends a sample caption. Stored in the show config; REST `GET`/`PATCH /api/automation/captions`, `POST /api/automation/captions/test`
- **Announcements** (Setup → Automation) — another program, such as the auto director of LZ Camera Bridge, speaks short WAV sentences into a channel or to one person. The voice is a station with a name, talk rights and matrix like any other, off until the admin allows a target; people who talk come first. See [Announcements](#announcements-from-another-program)
- **Plugin Bridge** — optional VST/audio plugin integration via WebSocket
- **Media engine** — the core runs a [mediasoup](https://mediasoup.org) router (Opus over WebRTC, one UDP/TCP port) and decides on the server who may hear whom: a station that leaves a channel loses the audio there, not in its browser. It is the only audio path: without it the core has no sound and says so in the monitor, on every beltpack and in `GET /api/media/status`. If its worker stops, the core starts it again and the beltpacks reconnect their audio by themselves; talktome panels are made to sign in again, an RTP ingest of a feed has to be opened anew (an AES67 stream comes back by itself). The core listens in on a talking station itself (Opus decoded to 16 kHz PCM), so **transcription, keyword rules and live captions** follow what is actually said on the channel, and a line ends when the talk ends. The **browser beltpack** talks and listens this way: the microphone is sent as Opus only while the station talks (no RTP leaves the browser otherwise), also when a Companion key opens the talk; if the connection cannot be made it says so, names the port and tries again. After a reconnect the beltpack registers again by itself. The **desktop app** (Electron 45, Node 24) carries the engine's worker for Windows x64 and for both macOS architectures; the release run starts the packaged app and fails if it comes up without it
- **Programme feed with picture** — a feed plays into a channel (by default the Program system channel) without being a station: everyone who listens to the channel hears it, and it steps back by the user's priority dim while someone talks to that station. The beltpack shows the feed's picture on demand (*Programme picture*); no video is fetched before that. Sources: a browser with camera and microphone (`?client=feed&feed=<id>` — also a capture card or virtual camera), an **AES67 stream** from the network (sound only), or plain RTP from ffmpeg, GStreamer or a bridge (Opus, plus VP8 or H.264). See [Programme feed](#programme-feed)
- **Updates on request** — the desktop app says when there is a new version, and downloads and installs it only when asked ([details](#updates))
- **Device library** — sign in to [devices.zumpelars.de](https://devices.zumpelars.de) (Setup → Settings & Logs), sync shared intercom device types as a read-only source; own device types are uploaded automatically (new or changed ones, at start and after each edit) and **Sync now** uploads, then fetches. The synced copy keeps working without the server: it changes only on a successful answer (offline, timeouts, errors and sign-out leave it as is), every server address keeps its own copy, and a freshly set-up empty server never wipes it; the `intercom` facet format is documented in [docs/device-library.md](docs/device-library.md)
- **Device types** — own and library types under Setup → Device types; *Add device* takes role and transports from the picked type
- **Phone apps (iOS and Android)** — the beltpack as a real app: install it, tap the intercom it finds in the network (or enter its address, or paste the invite link), talk. No certificate warning: the app is a secure context by itself, reaches the core over plain `http://<core>:4001` and still gets the microphone. The screen stays on while the app is in front; running in the background is not covered yet. The app is the beltpack and nothing else; the console stays in the browser. CI builds both, connects them to a core in simulator and emulator, and leaves the Android debug APK as an artifact ([details](docs/apps.md))
- **Light and dark** — every surface comes in both, with a visible **Auto · Light · Dark** switch in the header (operator console) and next to the beltpack's settings button. Auto follows the phone or desktop; the choice is remembered per browser. Dark is anthracite, not navy: surfaces and text stay neutral and brand blue is used as an accent only, following the house UI rules
- **Intercom plan import** — reads the vendor-neutral `avplan-intercom` file the AV Planner Suite exports: conferences, stations, and talk/listen kept apart. Merged by name, never deleting ([details](docs/plan-import.md))

---

## Screenshots

### Operator UI — Monitor
Live view of every beltpack: transport (ETH/DECT/WiFi), assigned user and channel, and who is currently talking (highlighted red).

![Monitor view](docs/screenshots/02-monitor.png)

### Setup — Channels & Routing
Manage group and system channels and the point-to-point talk **routing matrix** between devices.

![Channels & routing](docs/screenshots/03-channels.png)

### Setup — Devices & Users
Hardware and browser beltpacks on the left; users, roles and per-channel talk/listen/transcription permissions on the right. A QR code / invite link turns any phone or tablet into a browser beltpack.

![Devices & users](docs/screenshots/04-devices.png)

### Setup — Audio & Plugin Bridge
Per-device audio settings and the optional VST/audio plugin bridge configuration.

![Audio settings](docs/screenshots/05-audio.png)

### Browser beltpack (phone / tablet)
Open the client link on any device to turn it into an independent beltpack — pick a name and user (left), then push-to-talk with per-channel listen and live talk indicators (right).

Over HTTPS (port 4443) the beltpack can be **installed on the home screen** (web app manifest, starts straight into the beltpack) and opens even while the core is unreachable — it shows *offline* and reconnects by itself; channel lists and audio are never cached. While the beltpack is open, the screen stays on (Screen Wake Lock, where the browser offers it).

<p>
  <img src="docs/screenshots/07-phone-client.png" alt="Browser beltpack onboarding" width="32%">
  &nbsp;&nbsp;
  <img src="docs/screenshots/08-phone-beltpack.png" alt="Browser beltpack push-to-talk" width="32%">
</p>

### Start screen
Create a new show configuration or open a saved one.

![Start screen](docs/screenshots/01-start.png)

> Screens come from the running core: `npm run docs:shots` (needs a built UI and a
> running server, see [Testing](#testing-headless)) drives headless Chrome, seeds the
> demo show and writes `docs/screenshots/` in the same sizes every time. `THEME=light`
> takes the light set.

---

## Documentation

- [**`docs/README.md`**](docs/README.md) — index of everything: architecture
  draft, feature backlog, the Companion module reference, plus a quick
  reference and the data-flow diagram.

`npm run docs:reachable` fails the build if a document under `docs/` is not
reachable by links from an entry page. All three were orphaned until
2026-09-04 — including `docs/README.md` itself, which was already a good index
that nobody linked.

---

## Architecture

```
Broadcast-intercom/
├── apps/
│   ├── server/            Node.js + Express + WebSocket core (port 4001)
│   └── web/               React + Vite 6 operator UI (dev port 5200)
├── packages/
│   └── shared/            Common TypeScript types (shared between server & web)
├── vendor/
│   └── talktome/          Apache-2.0 material and origin record (see License)
├── companion-module/      Bitfocus Companion module for Stream Deck control
├── scripts/
│   └── smoke-test.mjs     Headless REST + WebSocket functional test
└── data/
    ├── configs/           Saved show configurations (JSON)
    └── models/            Vosk speech model (optional)
```

**Tech stack:**
- Runtime: Node 22 (via [fnm](https://github.com/Schniz/fnm); `.node-version` pins 22 — mediasoup needs it)
- Server: Express 4, `ws` WebSocket library, `tsx` for TypeScript execution
- Frontend: React 19, Vite 6, CSS-only styling (no CSS framework)
- HTTPS: the core serves the same UI over TLS on port 4443 with a certificate it
  generates itself on first start — browsers only unlock the microphone in a
  secure context, so beltpacks on phones need this. [mkcert](https://github.com/FiloSottile/mkcert)
  stays optional and only removes the one-time certificate warning.

---

## Getting Started

### Prerequisites

```powershell
winget install Schniz.fnm
fnm install 22
fnm use 20
# Optional — only needed for HTTPS / microphone access on a LAN:
winget install FiloSottile.mkcert
mkcert -install
```

> On macOS/Linux use your package manager (`brew install fnm mkcert`, etc.). Node 22 or newer is required.

### Installation

```bash
git clone https://github.com/larszu/lz-Broadcast-intercom.git
cd lz-Broadcast-intercom
npm install
```

**Optional — mkcert certificates.** The core already serves HTTPS on its own (see
[Microphone on other devices](#microphone-on-other-devices)); mkcert only removes
the one-time browser warning on devices where you install its local CA:

```bash
cd apps/web
mkdir certs
mkcert -cert-file certs/localhost+4.pem -key-file certs/localhost+4-key.pem localhost 127.0.0.1 ::1 YOUR_LAN_IP
cd ../..
```

Without certificates the web dev server automatically serves plain HTTP — everything still works for local development.

### Running

```bash
./dev.sh               # Linux / macOS — server + web UI with simulated beltpacks
./dev.sh --no-mock     # …without the simulation (real devices on the network)
./dev.sh --server      # server only (headless, for Companion / tests)

.\dev.ps1              # Windows — same three, via -NoMock / plain
```

Or the npm scripts directly:

```bash
npm run dev            # server (:4001) + web UI (:5200)
npm run dev:mock       # same, with simulated beltpacks generating live traffic
npm run dev:server     # server only (useful for headless testing / Companion)
```

Open **http://localhost:5200** (or `https://` if you generated certificates).

### Microphone on other devices

On the machine running the core, `http://localhost:4001` is enough — browsers
treat `localhost` as a secure context. **On every other device it is not.** A
beltpack on a phone reaches the core at `http://192.168.x.y:4001`, and there the
browser refuses the microphone outright:

> Microphone access requires HTTPS.

That is not a setting anyone can turn off. The core therefore serves the same UI
a second time over TLS:

```
https://192.168.x.y:4443
```

The address is printed at startup next to the plain-HTTP ones. The certificate is
generated on first start, covers every LAN address of the machine, and is stored
next to the configurations. Since nobody signed it, the browser warns once per
device — *Advanced → Proceed*. That is expected and is the price for a
microphone that works at all.

A certificate from Let's Encrypt is not an option here: issuance requires a
publicly resolvable name, and an intercom rack in an OB van has no internet.
Installing the mkcert CA on the devices (above) removes the warning; it does not
change anything else.

`INTERCOM_TLS=0` disables the TLS listener — for setups that already sit behind
their own reverse proxy with a real certificate, where a second self-signed
service would just be a second path with different trust. `TLS_PORT` moves the
port.

**No hardware needed.** `dev:mock` spawns simulated beltpacks that generate
live traffic; the whole intercom — channels, calls, audio control, the plan
contract — can be exercised on a laptop. `dev.sh` uses it by default and
checks the Node version *before* starting, so a too-old Node fails with a
sentence about the version instead of a syntax error somewhere inside the
bundler.

**Other devices on the same network.** The server binds every interface, and
on startup it now prints the addresses you can actually hand out:

```
Intercom core on http://localhost:4001
               http://192.168.1.42:4001  (im selben Netz)
```

Before, only `localhost` was printed — the server was reachable from the LAN
the whole time and nobody was told under which address. All detected
addresses are listed rather than one being guessed: on a machine with a
Docker or VPN bridge the first one is often the wrong one, and whoever reads
the list recognises their own. The web UI (`:5200`) already serves on every
interface via Vite's `host: true`.

For microphone access from another device the browser needs HTTPS — that is
what the optional mkcert step above is for.

---

## Programme feed

Feeds are made and connected under **Setup → Feeds**: a name and a channel, then
a browser or an AES67 stream as the source. The same over HTTP, and plain RTP
only there:

```bash
# 1. Create the feed (once; it is stored in the show config)
curl -X POST http://localhost:4001/api/feeds -H 'Content-Type: application/json' -d '{"name":"PGM"}'

# 2a. Browser as source: open on the machine with the camera / capture card
#     https://<core>:4443/?client=feed&feed=<id>

# 2b. Plain RTP: ask for the ports, then send to them
curl -X POST http://localhost:4001/api/feeds/<id>/ingest -H 'Content-Type: application/json' -d '{"video":"h264"}'
#  -> { "audio": { "port", "payloadType": 100, "ssrc" }, "video": { "port", "payloadType": 102, "ssrc" }, "hosts": [...] }
ffmpeg -re -i <source> \
  -map 0:a -c:a libopus -ac 2 -ar 48000 -payload_type 100 -ssrc <audio.ssrc> -f rtp rtp://<core>:<audio.port> \
  -map 0:v -c:v libx264 -profile:v baseline -level 3.1 -pix_fmt yuv420p -tune zerolatency -g 25 \
  -payload_type 102 -ssrc <video.ssrc> -f rtp rtp://<core>:<video.port>
```

Payload type and SSRC must be the ones the core answered with. A plain RTP
source cannot be asked for a key frame, so send one every second or so (`-g`).
The first packet decides where a port accepts RTP from; the ports are not
encrypted — keep them inside the production network. Listeners that cannot
receive WebRTC do not get the feed.

### AES67 stream as the source

The core receives L24 or L16 at 48 kHz with 1 to 64 channels, takes two of them
(the same one twice for mono) and passes them on in stereo. Streams that devices
announce over SAP are offered for selection; for any other, paste its SDP. The
choice is stored in the show config and connects again after a restart. If the
device announces the same stream at another address, the feed follows it.

```bash
curl http://localhost:4001/api/aes67/streams
curl -X POST http://localhost:4001/api/feeds/<id>/aes67 -H 'Content-Type: application/json' -d '{"stream":"<stream id>","left":1,"right":2}'
# or with "sdp": "v=0\r\n…" instead of "stream"
```

- The core joins the stream on every LAN address it has;
  `INTERCOM_AES67_INTERFACES` limits it to some. SAP comes in on UDP 9875, the
  sound on the port the stream names (often 5004). A firewall on the core has to
  let both in, and a switch with IGMP snooping needs a querier in the network.
- **Receiving only.** The core does not follow the network's PTP clock. A feed
  does not need it: the browsers' jitter buffers follow the
  sender's timestamps. Sending AES67 would need that clock, so it is not offered.
- Up to 4 ms of reordering is put right. What is lost for good is silent and
  counted in the list.
- **Tested against a simulated sender only**, not yet with a Dante or other AES67
  device. By Audinate's documentation a Dante device sends AES67 only once that
  mode is switched on for it, and then as multicast flows.

To try it without any such device, `node scripts/media/aes67-sender.mjs`
announces a stream and sends test tones.

## Announcements from another program

An auto director, a show control or any script can say something over the
intercom: it sends a finished WAV file, the core speaks it.

First, once, as admin: under **Setup → Automation → Announcements** tick where
the voice may talk (nothing is ticked at the start) and give it a name, and
under **Settings & Logs** create the control key.

```bash
KEY=xxxxx-xxxxx-xxxxx-xxxxx-xxxxx

# Where may it talk?
curl -H "Authorization: Bearer $KEY" http://localhost:4001/api/announce/targets
#  -> [{"id":"ch2","name":"CAM","kind":"channel"},{"id":"user-ben","name":"Ben","kind":"user"}]

# macOS makes a fitting file without playing it; piper or espeak-ng plus ffmpeg do as well
say -o cue.wav --file-format=WAVE --data-format=LEI16@24000 "Camera two, stand by"

curl -X POST "http://localhost:4001/api/announce?channel=CAM&priority=normal&text=Camera%20two%2C%20stand%20by" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: audio/wav" --data-binary @cue.wav
#  -> 202 {"id":"913e9d8f-…","durationMs":1749,"state":"running"}

curl -H "Authorization: Bearer $KEY" http://localhost:4001/api/announce/913e9d8f-…
#  -> {"state":"done"}

curl -X DELETE -H "Authorization: Bearer $KEY" http://localhost:4001/api/announce/913e9d8f-…
```

- **Target**: `channel=` or `user=`, each by id or name (any case). `user`
  reaches all stations of that person, whatever they listen to; the beltpack
  shows who is talking to it.
- **File**: WAV, PCM 16 bit, mono, 16, 24 or 48 kHz, at most 15 s and 2 MB. The
  header must be right — a WAV written into a pipe carries no sizes and is refused.
- **People come first.** While someone talks on the channel (or calls everyone),
  a `normal` announcement waits up to two seconds and is then dropped; one that
  is already running stops. `priority=high` does not wait and is heard along.
- **In time or not at all.** With `maxWaitMs=` a sentence whose first word cannot
  come within that time is dropped. A "stand by" after the cut is worse than none.
- **What became of it**: `GET /api/announce/:id` says `waiting`, `running`, `done`,
  `dropped` or `stopped`, the last two with a `reason`. The last hundred are kept.
- **One voice, one sentence at a time.** The rest waits, `high` before `normal`;
  more than five or more than 15 s of waiting sound is answered with 429.
- `text` (up to 500 characters) goes into the transcript as it is; the synthetic
  voice is not recognised again. **Keyword rules do not fire on announcements**,
  so a rule cannot trigger itself in a circle.

| Status | Meaning |
|---|---|
| 202 | accepted: `{ id, durationMs, state }` — it may still be dropped, ask for its status |
| 400 | file or parameters not usable, or a name that fits more than one target |
| 401 / 403 | no valid key / target not allowed |
| 404 | unknown target; for `DELETE`: neither waiting nor running |
| 409 | the Emergency channel needs its own permission |
| 413 / 429 | too long or too large / too much waiting |
| 503 | the core has no audio right now |

Listeners get it as Opus over WebRTC. If a listener has to open its receiving side first, the voice
waits for it (up to 250 ms), so that the first word is not lost. `npm run
test:browser` prints the time from the request to the first sound in the
browser; on one machine that is 30 to 70 ms.

## talktome-compatible clients

The core speaks the client protocol of [talktome](https://github.com/thepoison606/talktome)
v1.6.9 (Socket.IO on `/socket.io`, REST under `/api/v1/…`), so that its
headless panel — a Raspberry Pi with a Stream Deck, a headset and GPIO — can
be a station of this intercom. Every talk and every listen goes through the
same rights and the same matrix as a browser beltpack.

| talktome | here |
|---|---|
| user with password | user with an **access key** (Setup → Devices & Users → *Access key*). Shown once, kept as a hash in `compat.json` next to the configs — never in the show config, which is sent to every client. No default account, no default password |
| conference | channel (partyline); listen-only where the user may not talk |
| feed | the Program channel |
| key order on the panel | order of the channels |
| several keys held | one channel — the key pressed last; all of the user's partylines at once is an all-call, if the user may |
| second login of the same user | conflict, or takeover with `force` |

```toml
# /etc/talktome-headless/cam1.toml on the panel
[server]
url = "https://<core>:4443"
[user]
name = "Camera 1"            # the user's name here
password = "xxxxx-xxxxx-xxxxx-xxxxx-xxxxx"   # its access key
[tls]
fingerprint_sha256 = "AB:CD:…"   # printed at start; also GET /api/network/hosts
```

Pin the certificate (`fingerprint_sha256`) rather than switching the check
off (`insecure = true`): the core's certificate is self-signed, and the
fingerprint is all a panel needs to know it is talking to this core.

Not mapped: direct talk to a user, guest login, productions (there is one),
camera tally, the remote panel, and the REST sessions of the talktome Bridge.

**How this is tested.** `npm run test:compat` plays the panel's part as its
specification describes it — login, registration, media set-up, talk, being
talked to, takeover, revoked key. The real panel needs Linux with ALSA and has
not been run against this core yet.

## Desktop app (Windows / macOS)

[`apps/desktop/`](apps/desktop/) is an Electron shell that packages the intercom
core **and** the web UI into a double-clickable desktop app. The Electron main
process starts the same core server (bundled to a single `server.cjs`) as a
child process and opens a window on the UI it serves; other devices on the LAN
still reach that same core over the network, exactly as before. The desktop app
changes packaging only — not the client/server architecture.

Build it locally:

```bash
npm run build                      # core: shared → server → web
npm run build -w @broadcast/desktop # bundles main.cjs + server.cjs
npm run dist  -w @broadcast/desktop # electron-builder → installers in apps/desktop/release/
```

Releases are built in CI: pushing a `v*` tag runs
[`.github/workflows/release.yml`](.github/workflows/release.yml), which builds on
`windows-latest` and `macos-latest` and attaches the `.exe` (Windows), `.dmg` +
`.zip` (macOS universal) and the `electron-updater` manifests
(`latest.yml` / `latest-mac.yml`) to the GitHub Release. Installers are named
`LZ-Broadcast-Intercom-<version>-<arch>.<ext>` (no spaces: GitHub would rename
the file, and the update manifest would point at nothing — the run checks that
every file a manifest names is there). The macOS release pipeline uses a
Developer ID and Apple notarization when signing credentials are configured;
the packaged-update test must pass on the signed ZIP before those release
assets are published. Older ad-hoc Mac builds can require right-click →
**Open**. Windows builds remain unsigned until Windows signing is configured
(SmartScreen shows "unknown publisher").

### Updates

The app looks for a new release at every start and through **Check for updates…**
(app menu on macOS, Help on Windows) or Setup → Settings & Logs → About. It asks
GitHub, nothing else, and works without an answer. Three steps, and the last two
only happen when you press the button:

1. **Check** — version, date and changes. During a show nothing pops up; an
   *Update x.y.z* button appears in the header.
2. **Download** — the intercom keeps running. The file must have the name for
   this product, version, architecture and format, and the SHA-512 the release
   names; otherwise it is deleted and the installed version stays.
3. **Install** — closes the app, and with it the intercom. The window says how
   many stations are connected at that moment.

| Copy | Step 3 |
|---|---|
| Windows, installed | installs and starts again |
| macOS | the checked DMG opens from Downloads; you drag the app into Applications. macOS lets an app replace itself only with an Apple Developer ID signature, which this build does not have |
| Windows, portable | the release page opens, you take the new file |

Shows, passwords and models stay in the user-data folder and are not touched.
The manifest itself is not signed yet; it is as trustworthy as the GitHub
release it comes from. Updates cover the desktop app with the core and media
worker inside it. A core you run yourself (Pi, container, `npm`) and the
browser beltpacks it serves are updated there, not from this window. Versions up
to 0.3.0 have no update check: install the next one by hand.

`node apps/desktop/check-updates.mjs` takes a packaged app through all of this
against a stand-in for GitHub; the release run does it on Windows and macOS.

The desktop window gets a preload (`dist/preload.cjs`) with two bridges: the
updates, and the device library token, encrypted by the main process with
Electron `safeStorage`. See [docs/device-library.md](docs/device-library.md).

Configs and Vosk models are stored in the OS user-data directory when running as
the packaged app (the app bundle itself is read-only); the core reads
`INTERCOM_DATA_DIR` to find them. That directory is pinned to the folder
`Broadcast Intercom`, not the product name (e.g.
`~/Library/Application Support/Broadcast Intercom`, `%APPDATA%\Broadcast Intercom`).

The header shows the Lars Zumpe Medienproduktion signet (hidden below 640 px);
**Setup → Settings & Logs → About** shows the logo, app name and version. Brand
files live in `apps/web/src/assets/brand/`, app icons in `apps/desktop/build/`
and `apps/web/public/`. The product icon comes from the icon family in
[larszu/lz-icons](https://github.com/larszu/lz-icons) (product key
`lz-broadcast-intercom`) — never redraw it, only copy it over.

## Testing (headless)

The core can be fully exercised without a browser. Start the server, then run the smoke test:

```bash
INTERCOM_ADMIN_PASSWORD=check-admin-password npm run dev:server   # terminal 1
npm run test:smoke          # terminal 2  (BASE=http://host:port, ADMIN_PASSWORD=… if the core runs with another)
```

`scripts/smoke-test.mjs` verifies the REST CRUD surface, the Companion control
endpoint (PTT / mute / volume / emergency, including error paths), config
persistence, and the WebSocket lifecycle (device registration, talk events,
direct-call temporary channels).

The media engine is tested against a real mediasoup worker, without a browser
or an audio device — who is told about a talker, who may consume, and that a
listener who leaves is cut on the server. The same run covers the update
sequence of the desktop app:

```bash
npm test
```

A stand-in for the talktome headless panel logs in and talks (see
[talktome-compatible clients](#talktome-compatible-clients)):

```bash
npm run test:compat         # BASE=http://host:port
```

Two real browser beltpacks (headless Chrome with its fake microphone) talk
through a running core; the check reads the browsers' own WebRTC statistics:

```bash
npm run test:browser        # BASE=http://host:port, CHROME=/path/to/chrome
```

The device library connection is checked without a server or browser:

```bash
npm run lang:check          # every UI text comes from i18n.tsx: no German and no untranslated English outside t
npm run library:check       # facet round trip, no project data, sync, offline contract (copy per server, reset, empty server, sign-out), upload + change detection, token handling
```

The Companion module has its own end-to-end test that drives the real module
logic against a running core, signed in with a control key; CI runs it too — see
[`companion-module/`](companion-module/).

The README pictures are taken the same way — headless Chrome against a running
core, demo show seeded, always the same sizes:

```bash
npm run build
INTERCOM_ADMIN_PASSWORD=check-admin-password npm run dev:server   # terminal 1
npm run docs:shots          # terminal 2  (THEME=light for the light set, OUT=… elsewhere)
```

The surface rules (neutral surfaces, brand blue as accent, rounded corners and
shadows only from tokens, light **and** dark) are guarded:

```bash
npm run brand:check
```

The phone apps wrap the same UI in a native shell. Neither builds without its
SDK, so both are built in CI; locally these are the commands
([details](docs/apps.md)):

```bash
npm run app:sync            # build the web UI and copy it into ios/ and android/
npm run ios:open            # Xcode
npm run android:open        # Android Studio
npm run app:bilder          # icon and splash from scripts/app-symbol.svg
npm run app:check           # every path to the core goes through kernUrl(), permissions in place
npm run app:probe           # drive the built UI from a foreign origin with a faked native shell
```

`app:probe` is how the app path is tested without a phone: it serves the built UI on its own
port, fakes `window.Capacitor`, and walks the whole way — connect step, wrong address, right
address, beltpack online. The dev server hides exactly that difference, because there
everything is one origin.

The licence guard reads the lockfiles and fails on GPL, AGPL, SSPL, LGPL or an
unstated licence in what is shipped:

```bash
npm run license:check
```

To confirm everything compiles:

```bash
npm run build               # builds shared → server → web
```

---

## Bitfocus Companion module

[`companion-module/`](companion-module/) is a full [Bitfocus Companion](https://bitfocus.io/companion)
connection module that turns a Stream Deck into an intercom control surface:

- **Actions** — push-to-talk (slot or named channel), mute/unmute, volume, emergency, direct call start/end, load config
- **Feedbacks** — device talking, muted, offline, battery low, emergency active, core connected
- **Variables** — connection state, active config, device/user/channel counts, and per-device talk/battery/online values
- **Presets** — ready-to-drop PTT, mute, volume, emergency and status buttons

It keeps a live WebSocket to the core for instant feedback and sends commands to
`POST /api/control/action`. See the [module README](companion-module/README.md)
for install, build and test instructions.

---

## Green-GO Inspired Concepts

| Concept | This System |
|---|---|
| Group (Partyline) | `IntercomGroup` + `Channel` with `type: "group"` |
| Direct Call | `TemporaryChannel` — auto-created, no receiver pre-config needed |
| User Config | `UserProfile` with `ChannelSlot[]` (up to 8 slots per user) |
| System Channels | `__sys_announcement__`, `__sys_emergency__`, `__sys_program__` — always present |
| Channel Slot | `ChannelSlot` — each slot points to a group, direct target, or system channel |

Each slot in a `UserProfile` can be one of:
- `{ type: "group", groupId }` — talk/listen to a group
- `{ type: "direct", userId }` — dedicated button for direct call to a user
- `{ type: "system", channelId }` — always-on system channel

---

## Eyevinn-Inspired Concepts

| Eyevinn Term | This System |
|---|---|
| Production | Config / Show configuration |
| Line | Channel / Group |
| Preset | `UserProfile` |
| Session/Participant | `ClientSession` |
| Companion Actions | `ControlAction` via `POST /api/control/action` |

---

## API Reference

### WebSocket (`ws://localhost:4001/ws`)

On connect the server immediately sends a full `state` message; thereafter it
pushes `state` / `event` messages on every change. A browser-visible `liveness` frame arrives on connect and roughly every five seconds, independently of any talk or media traffic.

**Client → Server:**

| Type | Payload |
|---|---|
| `register_device` | `{ id, label, transport, role?, userId?, channelIds?, connectedAntennaId? }` |
| `register_antenna` | `{ id, label, location }` |
| `heartbeat` | `{ id, battery?, network? }` |
| `assign_channels` | `{ id, channelIds }` |
| `set_talk` | `{ id, channelId, active }` |
| `set_listen` | `{ id, channelIds }` |
| `set_transcription_channels` | `{ id, channelIds }` |
| `set_user` | `{ id, userId? }` |
| `direct_call` | `{ fromDeviceId, toUserId }` |
| `direct_call_end` | `{ tempChannelId }` |
| `media_request` | `{ requestId, method, data? }` — WebRTC signalling for the station this socket registered as. Methods: `capabilities`, `create_transport { direction: "send" \| "recv" }`, `connect_transport { transportId, dtlsParameters }`, `produce { kind: "audio", rtpParameters }` (created paused; the core resumes it while the station talks; `video` only for a feed source), `consume { producerId, rtpCapabilities }` (refused unless the station is a recipient right now), `resume_consumer { consumerId }`, `close_consumer { producerId }` |
| `register_feed_source` | `{ feedId }` — this socket is the browser source of a feed |

**Server → Client:**

| Type | Payload |
|---|---|
| `state` | Full `CoreState` |
| `liveness` | `null` — core is responsive; no device registration or state changes |
| `event` | `EventItem` |
| `temp_channel_opened` | `TemporaryChannel` |
| `temp_channel_closed` | `{ tempChannelId }` |
| `media_status` | `{ engine: "mediasoup", port, addresses }` or `{ engine: "none", reason }` — after connecting and on every change |
| `media_response` | `{ requestId, ok, data?, error? }` |
| `media_producer` | `{ producerId, fromDeviceId, channelId, kind }` — a station this device may hear is talking |
| `media_producer_closed` | `{ producerId }` — gone, or this device may no longer hear it |

### REST endpoints

Every `POST`, `PATCH`, `PUT` and `DELETE` needs the admin session, and so do
`GET /api/fs/list`, `/api/transcript`, `/api/transcript/live` and `/api/access-keys`. Exceptions: the
sign-in itself, the talktome login, and — with the control key —
`/api/control/action`, `PATCH /api/devices/:id/audio`, `/api/configs/load` and
`/api/announce`. The key comes as `x-api-key` or as `Authorization: Bearer`.

| Method | Path | Description |
|---|---|---|
| GET | `/api/state` | Full state |
| GET/POST | `/api/users` | List / create users |
| PATCH/DELETE | `/api/users/:id` | Update / delete user |
| POST | `/api/channels` | Create channel |
| PATCH/DELETE | `/api/channels/:id` | Update / delete channel |
| GET/POST | `/api/groups` | List / create groups |
| PATCH/DELETE | `/api/groups/:id` | Update / delete group |
| GET/POST | `/api/profiles` | List / create profiles |
| PATCH/DELETE | `/api/profiles/:id` | Update / delete profile |
| POST | `/api/devices` | Add device |
| PATCH/DELETE | `/api/devices/:id` | Update / delete device |
| PATCH | `/api/devices/:id/audio` | Update device audio settings |
| PATCH | `/api/devices/:id/user` | Assign device to user |
| GET | `/api/sessions` | Active WebSocket sessions |
| GET | `/api/media/status` | Whether the core has audio (`mediasoup`, or `none` with the reason) and the stations with media |
| GET | `/api/admin/status` | `{ configured, loggedIn, … }` |
| POST | `/api/admin/setup` \| `/login` \| `/logout` | Set the first password `{ password }` (only while none is set) / sign in / sign out |
| PUT | `/api/admin/password` | Change it `{ current, next }`; every session ends |
| POST/DELETE | `/api/admin/control-key` | Create (answered once in clear) / revoke the control key for Companion and announcing programs |
| GET | `/api/access-keys` | Which users have an access key (no secrets) |
| POST/DELETE | `/api/users/:id/access-key` | Create or replace the user's access key (answered once in clear) / revoke it and end its sessions |
| POST | `/api/v1/companion/auth/login` | talktome protocol: `{ name, password }` → 12-hour token; at most 10 failures per minute and address |
| GET | `/users/:id/targets`, `/users/:id/productions`, `/login/options` | talktome protocol (bearer token) |
| GET/POST | `/api/feeds` | List programme feeds (with `live`, `video`, received bytes) / create one `{ name, channelId? }` |
| DELETE | `/api/feeds/:id` | Delete a feed and end its media |
| POST/DELETE | `/api/feeds/:id/ingest` | Open plain RTP ports for the feed `{ video?: "vp8" \| "h264" }` / close the source, whichever it is |
| GET | `/api/aes67/streams` | AES67 streams announced on the network right now: `{ enabled, streams }` |
| POST | `/api/feeds/:id/aes67` | The feed plays an AES67 stream `{ stream \| sdp, left?, right? }`; replaces its source |
| POST | `/api/control/action` | Companion control action |
| POST/GET/DELETE | `/api/announce`, `/api/announce/:id` | Speak a WAV file into a channel or to a person / ask what became of it / cancel it ([details](#announcements-from-another-program)) |
| GET | `/api/announce/targets` | Where announcements are allowed: `[{ id, name, kind }]` |
| GET/PATCH | `/api/automation/announcer` | Name and rights of the announcing voice `{ name, channelIds, allowPeople, allowEmergency }` |
| PATCH | `/api/matrix` | Set a matrix route (from → to on channel) |
| GET/PATCH | `/api/audio/plugin-bridge` | Plugin bridge config |
| GET | `/api/transcription/status` | Vosk model / module status |
| GET | `/api/transcript` | Every line and bookmark; `?format=txt\|srt\|json` as a file, `&channel=<id>` for one channel (admin) |
| GET | `/api/transcript/live` | The same as server-sent events, `{ type: "all", entries }`, then `add` and `prune` (admin) |
| POST/DELETE | `/api/transcript/bookmark`, `/api/transcript` | Set a bookmark `{ note }` / delete everything |
| PATCH | `/api/transcription/settings` | Transcription on or off, retention period `{ enabled, retentionHours }` |
| POST | `/api/transcription/model/install` | Download & install a Vosk model |
| GET | `/api/configs` | List saved configs + active |
| POST | `/api/configs/new` \| `/load` \| `/save` | Create / load / save a config |
| DELETE | `/api/configs/:name` | Delete a saved config |
| GET | `/api/network/hosts` | LAN IP addresses + server port |
| GET | `/api/fs/list?path=` | Server-side file browser (plugin paths) |
| POST | `/api/plan/preview` | Compare an `avplan-intercom` plan against this system — changes nothing ([details](docs/plan-import.md)) |
| POST | `/api/plan/apply` | Apply that plan: merge conferences and stations by name, never delete |

**`ControlAction` values (`POST /api/control/action`):**
`ptt_start`, `ptt_stop`, `mute_input`, `mute_output`, `set_selected_slot`, `volume_up`, `volume_down`, `direct_call_start`, `direct_call_end`, `emergency_start`, `emergency_stop`

Request body: `{ action, deviceId?, slotIndex? }`. Actions that target a device
(`ptt_*`, `mute_*`, `volume_*`) require a valid `deviceId`; `ptt_*` uses
`slotIndex` to pick the channel from the device's assigned channels.

---

## Transcription and privacy

Transcription is **off** until the admin allows it (Monitor → Transcripts). Speech
is recognised on the core; the audio does not leave it.

- **Each person chooses.** Once allowed, every channel on the browser beltpack
  gets *Transcribe me here*, off by default. The admin can set it per station
  under Devices; the person sees it and can switch it off. When a station gets
  another person, it is off again: consent stays with the person who gave it.
- **Everyone sees it.** A beltpack says when its own speech is written down and
  for how long, and each channel names the stations transcribed on it. DECT
  beltpacks and stations on the talktome protocol cannot show this: tell those
  people before you switch them on.
- **Lines are deleted** after 24 hours by default (1 hour to 7 days), bookmarks
  with them, and at once with *Clear transcript*. Show files hold no transcript
  lines. What has left the core is outside its reach: exported files, captions,
  OSC messages and webhooks.
- **Who can read it:** only the signed-in admin, in the transcript view and its
  export. No station receives the lines; the event list, which everyone gets,
  does not hold them. A keyword rule that fires is an event and names its
  keyword.

Show files from v0.3.0 or earlier start with transcription off for everyone,
because the browser beltpack used to switch it on by itself. Lines they still
hold are dropped when the file is loaded, gone from it with the next save and
from its `.bak` copy with the one after.

---

## Environment variables (server)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4001` | Core HTTP/WebSocket port |
| `MOCK_DEVICES` | – | Set to `1` to spawn simulated beltpacks (`npm run dev:mock`) |
| `INTERCOM_ADMIN_PASSWORD` | – | Admin password for installs without a screen (Pi image, container). Never written to disk; cannot be changed in the UI while set |
| `INTERCOM_MDNS` | – | Set to `0` to stop announcing the core by mDNS |
| `INTERCOM_NAME` | `LZ Intercom (<hostname>)` | Name in the mDNS announcement |
| `MEDIA_PORT` | `PORT + 1` (`4002`) | The one port for all WebRTC media, UDP and TCP — open it in the firewall |
| `MEDIA_ANNOUNCED_IP` | – | Only behind NAT: the address clients reach the media port at. Unset, the core binds every LAN address it finds at start |
| `INTERCOM_MEDIA` | – | Set to `0` to run the core without audio |
| `MEDIA_INGEST_PORTS` | `40100-40199` | UDP port range for feeds that arrive as plain RTP |
| `INTERCOM_AES67` | – | Set to `0` to neither look for AES67 streams nor receive them |
| `INTERCOM_AES67_INTERFACES` | every LAN address | Comma-separated local addresses to receive AES67 on |
| `INTERCOM_DATA_DIR` | `data/` next to the built server | Base dir for `configs/` + `models/`; the desktop app points this at the OS user-data dir |
| `WEB_DIST` | `apps/web/dist` next to the built server | When present, the core serves the built web UI from here (same origin as the API); unset in dev, where Vite serves it |
| `VOSK_MODEL_PATH` | `data/models/vosk-model-small-en-us-0.15` | Path to an unpacked Vosk model |
| `VOSK_MODEL_URL` | small en-us model | Model download URL |
| `VOSK_AUTO_DOWNLOAD` | – | Set to `1` to download the model on first start |

---

## License

Proprietär — © 2026 Lars Zumpe, alle Rechte vorbehalten. Nutzung der veröffentlichten Builds ist kostenlos; Weiterverbreitung und abgeleitete Werke sind es nicht. Siehe [LICENSE](LICENSE).

Ausgenommen ist `vendor/talktome/`: Material aus [talktome](https://github.com/thepoison606/talktome) von Daniel Jocher unter Apache-2.0 ([LICENSE](vendor/talktome/LICENSE), [NOTICE](vendor/talktome/NOTICE), Stand und Änderungen in [UPSTREAM.md](vendor/talktome/UPSTREAM.md)). Der Medienweg des Kerns folgt dem Aufbau von talktome, ohne dessen Quelltext zu übernehmen.
