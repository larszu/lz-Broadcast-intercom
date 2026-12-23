# Four-wire lines, headsets and Green-GO

Reference for connecting this intercom to wired systems and headsets. Collected
from manufacturers' documents in December 2026; nothing here was measured. The
core has no wired connection of its own yet
([#59](https://github.com/larszu/lz-Broadcast-intercom/issues/59)).

**Check with a meter before plugging in.** Clear-Com and Green-GO number the
headphone contacts of the same connector the other way round.

## Headset pinouts

| Pin | Clear-Com, 4-pin XLR | Green-GO, 4-pin XLR | Clear-Com, 5-pin XLR (stereo) |
|---|---|---|---|
| 1 | microphone − | microphone ground | microphone − |
| 2 | microphone + | microphone | microphone + |
| 3 | headphone − | **headphone +** | headphone − |
| 4 | headphone + | **headphone −** | headphone left |
| 5 | | | headphone right |

Clear-Com's 5-pin DIN: 1 microphone −, 4 microphone +, 2 headphone −, 5 left, 3 right.

Sources: Clear-Com support on [4-pin partyline headsets](https://clear-com.atlassian.net/wiki/spaces/SF/pages/158685542)
and [4-pin, 5-pin and DIN matrix headsets](https://clear-com.atlassian.net/wiki/spaces/SF/pages/158808488); Green-GO
[adaptor schematics](https://manual.greengoconnect.com/en/guides/adaptor-schematics/)
and the BPX data in the same manual.

- For a mono headset with a capsule that has no connection to ground, swapping
  pins 3 and 4 only turns the polarity. It works on both.
- **It matters for adapters** that join one headphone contact to ground, for
  example to a TRRS plug or an unbalanced input: made for one brand, they short
  the output of the other.

### Four-pin headset to two three-pin XLR (Green-GO's drawing)

| Headset socket (4-pin, female) | goes to |
|---|---|
| 1 | microphone XLR (female) 1 and 3, and headphone XLR (male) 1 and 3 |
| 2 | microphone XLR (female) 2 |
| 3 | headphone XLR (male) 2 |
| 4 | not connected |

With the wireless WBPX and WBPXSP, Green-GO asks for a 10 µF capacitor between
pin 3 of the headset socket and pin 2 of the headphone XLR.

## Green-GO

Source: [Green-GO manual](https://manual.greengoconnect.com/en/), release 5.2.2.

### Levels

| Connection | In | Out |
|---|---|---|
| BPX headset (4-pin XLR) | gain +30 to +60 dB, bias at most 2.5 V, unbalanced | 0 dBu nominal, +20 dBu at most, 120 Ω, for headsets of 32 to 600 Ω |
| SI4WR and INTX line (3-pin XLR, balanced) | gain −6 to +24 dB | 0 dBu nominal, +12 dBu at most, 240 Ω |

Delay by the manual: about 10 ms from headset to headset when wired, about 22 ms
over DECT. The INTX also has a 2-wire connection and two GPIO.

### Programme sound over four-wire

After the guide
[4-wire](https://manual.greengoconnect.com/en/guides/4-wire/#steps-to-setup-program-audio):
programme sound gets a group and a user of its own on the interface. On the
beltpacks it is the special channel *Program Audio* with its own level, dimming
and output. Loopback is muted, so that the line does not hear itself.

The same model is in this intercom: a feed plays into the Program channel, and
priority dim turns it down per user.

### Scripting and Companion

The [scripting API](https://manual.greengoconnect.com/en/scripting/api/) is not
a network interface. Scripts run **on the device** and can open one: OSC over UDP
(`osc.open`, `osc.destination`, `osc.send`, `osc.receive`). They set talk and
assignment of channels, gain and threshold, use timers and send messages to each
other. A remote control therefore always takes two halves, the script and its
counterpart.

The [Companion module](https://manual.greengoconnect.com/en/guides/companion/)
works just like that: the script `osc-remote.gg5t` is loaded into the device and
gets the address and port of Companion; it covers at most 6 channels. The
connection state is refreshed every 5 seconds.

| Supported | Not supported |
|---|---|
| BCN, BPX, BPXSP, DNTI, MCX, MCXD, Q4WR, RDX, Si2WR, Si4WR | BP2, MCR, MCD, GG4W, BridgeX, INTX, WAA, WBPX, WBPXSP |

Tally, call or talk states could be exchanged with this core the same way: a
script on the Green-GO device, OSC in between. Without a device to try it on,
nothing of that is built.

## Bringing a four-wire line into this intercom

What such a connection has to do, from the above:

1. **Balanced line in and out**, nominally 0 to +6 dBu depending on the make, with
   at least 12 dB of headroom above it: any audio interface with line
   connections will do. Not the headset socket.
2. **Mix-minus.** The line must get everything but itself. The core does this for
   every station already, so a line should be a station like any other.
3. **A threshold.** The line has no talk key. Voice detection or a GPI has to open
   it, otherwise its noise stays on the channel.
4. **Two-wire only through a device with a hybrid** (such as the Riedel NSA-003A or
   a Green-GO INTX). Both directions share one wire there, and the hybrid takes
   them apart.
