# Other intercom systems, compared

What others build or sell, and what of it is worth taking over here. Read in
December 2026. Every statement names where it comes from; what could not be
opened is listed at the [end](#not-evaluated). For wiring, levels and headset
pinouts see [`four-wire-and-headsets.md`](four-wire-and-headsets.md).

## At a glance

| | Way of the sound | Beltpacks | Reaches wired intercom | Licence |
|---|---|---|---|---|
| **LZ Broadcast Intercom** | Opus over WebRTC, own router | browser, phone app | not yet | see [`../LICENSE`](../LICENSE) |
| [DSP with Dante](#a-dante-dsp-as-the-intercom) | Dante, uncompressed | Dante, Hollyland, Clear-Com by adapter, phone | yes, in the DSP | commercial devices |
| [Riedel Bolero with NSA/StageLink](#riedel-nsa-002a-and-stagelink) | DECT; AES67 / ST 2110-30 between the boxes | Bolero | yes, one box per kind of line | commercial |
| [Green-GO](four-wire-and-headsets.md#green-go) | own system over Ethernet and DECT | own | yes, own interfaces | commercial |
| [Eyevinn Open Intercom](#eyevinn-open-intercom) | WebRTC via Symphony Media Bridge | browser | through WHIP/WHEP bridges | MIT |
| [intercom by matiaspl](#mumble-on-a-raspberry-pi) | Mumble | Raspberry Pi 3 | audio interface of the Pi | Unlicense |
| [intercom-testing](#intercom-testing) | WebRTC to Eyevinn, AES67 in | command line | AES67 receiver | none stated |

## A Dante DSP as the intercom

Source: [“I'm Replacing my Production Intercom System!!!”](https://www.youtube.com/watch?v=t72td3pZKB0),
Doug Johnson Productions, 25 January 2024, 48 minutes (read from its automatic
captions).

He ran his intercom on a Behringer X32 with Dante. The console had become too
small in channels, and a separate mix for every listener was hard to build on it.
In its place comes an installation DSP, bought used: a **Symetrix Radius AEC**
(64 × 64 Dante, 12 analogue inputs, 8 outputs), for the flypack a Symetrix Prism;
he also shows a biamp TesiraFORTÉ with 32 × 32 Dante. New devices of this kind
start at about 2,000 US dollars by his estimate.

| What he built in the DSP | Here |
|---|---|
| Four party lines with 16, 12, 8 and 8 channels | Channels without a fixed size |
| Mix-minus: nobody hears themselves | By design: a station never gets its own voice back |
| Automixer (gain sharing), so that open microphones do not add up | Not there. Stations send only while they talk (PTT or VOX) |
| Equaliser and compressor per party line | Not there |
| Programme ducks while someone talks; hold about 1 s | Priority dim, set per user |
| Programme and voice on separate outputs, so that the beltpack sets the programme level | Not there: only how far the programme steps back can be set, not its level |
| An announcement channel to all party lines | All-call; announcements from another program |
| Call: a 20 kHz tone, detected and held for 1 s | Call signal as a message, no tone needed |
| Echo cancelling takes the venue's sound out of the microphones | Only what the browser's own processing does |
| Callers by phone (VoIP card) | The invite link takes the place of a phone call |
| A Companion key puts his microphone on another line while held | Companion module: talk to a channel, a person or all |
| Studio Technologies, Hollyland, Clear-Com and camera intercom on one system | Not there: needs a wired connection |

**What to take from it.** The one real gap is the connection to wired lines
([#59](https://github.com/larszu/lz-Broadcast-intercom/issues/59)). A compressor
per listener would be a sensible second: levels differ far more between phones
than between beltpacks of one make. The automixer solves a problem of
permanently open microphones and is worth a look only once four-wire lines are in.

## Riedel NSA-002A and StageLink

The **NSA-002A** joins analogue four-wire lines and Riedel's wireless intercom
Bolero over AES67. From search results that quote its brochure (the document
itself could not be opened): six balanced line inputs, nominally +6 dBu, at most
+24 dBu; 1000BaseT only; power over Ethernet or its own supply.

Its successors are the **StageLink** boxes. Source:
[StageLink brochure, March 2026](https://www.riedel.net/fileadmin/user_upload/202604_StageLinkTM_Brochure_2026_03.pdf).

| Box | For |
|---|---|
| NSA-003A | two 2-wire lines (Clear-Com or RTS), with echo cancelling |
| NSA-004A / NSA-005A | four inputs / four outputs |
| NSA-006A | a workplace |
| NSA-007A | 4-wire: two in, two out, Mic/Line and AES3 |
| NSA-008A | six in, six out in one rack unit, two power supplies, SFP |
| NSA-010C | 16 GPI and 16 GPO, over NMOS IS-07 and OSC |

All speak ST 2110-30/-31 (which includes AES67) and NMOS IS-04, -05, -07 and -08.

**What to take from it.** The division: the intercom itself stays on the network,
and a small box per kind of line does the rest. With AES67 in both directions
such boxes would work with this core too. Receiving is the subject of
[#60](https://github.com/larszu/lz-Broadcast-intercom/issues/60); sending needs a
PTP clock and a device to prove it with.

## Open projects

### Eyevinn Open Intercom

[intercom-frontend](https://github.com/Eyevinn/intercom-frontend) and
[intercom-manager](https://github.com/Eyevinn/intercom-manager), MIT, both worked
on in December 2026. Browser intercom through the Symphony Media Bridge, with
MongoDB or CouchDB behind it. It has share links for lines, and WHIP and WHEP
endpoints through which other programs join a line. It has no sign-in of its own;
the operator is expected to put one in front.

Compared with it this core is one process without a database, decides on the
server who hears whom and has rights per user. **Worth taking over:** WHIP and
WHEP as a standard way in and out. A feed could take a WHIP sender (OBS has one
built in) in place of the browser page.

### Mumble on a Raspberry Pi

[matiaspl/intercom](https://github.com/matiaspl/intercom), Unlicense, last change
May 2024, and the talk
[“Made in Arcada: An open-access DIY intercom system”](https://www.youtube.com/watch?v=14hbYhLjQ8Y)
(Arcada Events, January 2019). Beltpacks from a Raspberry Pi 3 with a Mumble
client; tried with 12 beltpacks and 4 base stations, about 60 kbit/s each, more
than 18 hours on battery, 10 to 100 ms of delay by their own account.

The limits of this way show in
[mumble issue #5920](https://github.com/mumble-voip/mumble/issues/5920) (closed):
muting single linked channels or shouting to one cannot be done from the command
line; it takes a script on the server's RPC interface. That is the reason to have
a router of our own. **Worth taking over:** the hardware idea. A Pi with keys and
a headset could open the browser beltpack in kiosk mode today.

### intercom-testing

[Julusian/intercom-testing](https://github.com/Julusian/intercom-testing), Go,
last change September 2025: a command-line client for Eyevinn's intercom, an
AES67 receiver and a converter from AES67 to WHIP. The repository states no
licence, so nothing may be copied from it. It shows that the pairing of AES67 and
WebRTC is what others need as well.

## Order of what is worth doing

1. Wired lines through an audio interface ([#59](https://github.com/larszu/lz-Broadcast-intercom/issues/59)): the only thing every commercial system has and this one lacks.
2. AES67 in ([#60](https://github.com/larszu/lz-Broadcast-intercom/issues/60)), later out.
3. WHIP as a further source for feeds.
4. A programme level on the beltpack, next to the priority dim.
5. A compressor for what a station hears.

## Not evaluated

- The Riedel NSA-002A manual and brochure: the server refused access. The figures
  above come from search results and need checking against the document before
  anyone relies on them.
- The Reddit thread on [2/4-wire to Dante](https://www.reddit.com/r/livesound/comments/17au0me/24_wire_to_dante_conversion/): blocked for automated reading.
- None of the systems was tried out. This compares documents, not sound or delay.
