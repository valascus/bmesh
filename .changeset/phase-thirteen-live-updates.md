---
"@hbfs-grid/core": minor
"@hbfs-grid/react": minor
"@hbfs-grid/themes": minor
---

Live updates: surface coalesced per-cell `lastChange { previousValue, value, direction }`
via `GridApi.getLastChange` and `RenderContext.lastChange`, add `events.liveBackpressure`,
and flash changed cells (`data-hbfs-grid-cell-flash="up|down|neutral"`) with reduced-motion-aware
theme animations.
