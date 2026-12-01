# talktome — upstream record

| | |
|---|---|
| Source | https://github.com/thepoison606/talktome |
| Licence | Apache-2.0 (`LICENSE`), origin in `NOTICE` |
| Snapshot | v1.6.9, commit `f028ddddc4d93bde1275a4d660581dcb4813c7d6` (2026-11-29) |
| Tracked in | larszu/lz-Broadcast-intercom#49 |

## What is here

Nothing but licence and origin yet. The clients (headless panel, bridge) are
added with the compatibility layer; each changed file is listed below with what
was changed.

## Designs taken over without copying source

- `apps/server/src/media/engine.ts` — mediasoup router with one warm, paused
  audio producer per station and server-announced consumers
  (`src/server/serverCore.js` upstream). Changed: consume is refused unless the
  station is a recipient; stale consumers are closed before the producer resumes.

## Changed files

None yet.

No pull requests or issues are opened upstream from this repository.
