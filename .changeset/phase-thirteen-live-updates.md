---
"@bgrid/core": minor
"@bgrid/react": minor
"@bgrid/themes": minor
---

Live updates: surface coalesced per-cell `lastChange { previousValue, value, direction }`
via `GridApi.getLastChange` and `RenderContext.lastChange`, add `events.liveBackpressure`,
and flash changed cells (`data-bgrid-cell-flash="up|down|neutral"`) with reduced-motion-aware
theme animations.
