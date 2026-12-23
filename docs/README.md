# Documentation

| Document | What it covers |
|---|---|
| [`../README.md`](../README.md) | Project overview, getting started, headless testing, full REST + WebSocket API reference, environment variables |
| [`architecture.md`](architecture.md) | Design/vision draft: hardware model, transport model, audio phases, roadmap |
| [`future-feature-requests.md`](future-feature-requests.md) | Backlog of planned features and ideas |
| [`plan-import.md`](plan-import.md) | Reading an `avplan-intercom` plan from the AV Planner Suite: the two endpoints, and the rules the merge follows |
| [`apps.md`](apps.md) | The phone apps (iOS and Android): why they exist next to the browser beltpack, how they are built, connecting to a core, every permission and what it buys, what is still missing for a store release |
| [`device-library.md`](device-library.md) | Device library (`devices.zumpelars.de`): sign-in, sync, submitting, and the `intercom` facet format |
| [`intercom-comparison.md`](intercom-comparison.md) | Other intercom systems (Dante DSP, Riedel, Eyevinn, Mumble) against this one, and what is worth taking over |
| [`four-wire-and-headsets.md`](four-wire-and-headsets.md) | Headset pinouts, four-wire levels, Green-GO scripting and Companion |
| [`../companion-module/README.md`](../companion-module/README.md) | Bitfocus Companion module — how it works, install, build, test |
| [`../companion-module/companion/HELP.md`](../companion-module/companion/HELP.md) | Companion module reference: actions, feedbacks, variables, presets |

## Quick reference

- **Core server:** `apps/server` — Express + WebSocket on port `4001` (`PORT` to override)
- **Operator UI:** `apps/web` — React + Vite dev server on port `5200`
- **Shared types:** `packages/shared` — the `CoreState`, message and entity types used by everything
- **Companion module:** `companion-module` — Stream Deck control surface
- **Headless test:** `npm run test:smoke` (against a running `npm run dev:server`)

## Data flow at a glance

```
 Beltpack / Web client ─┐
 Stream Deck (Companion)─┤   REST  POST /api/*          ┌─ data/configs/*.json   (persisted show configs)
                         ├──────────────────────────►  │
                         │   WS    /ws  (live state)    └─ in-memory CoreState   (broadcast to all clients)
 Operator UI ───────────┘
```

Every mutation (REST or WebSocket) updates the single in-memory `CoreState` and
is broadcast to all connected clients as a `state` message, plus an `event` for
the timeline. Show configurations are persisted to `data/configs/` as JSON.
