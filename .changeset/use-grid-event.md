---
"@bmesh/react": minor
---

`useGridEvent(api, name, handler)` listens to `api.events` for as long as a component is mounted: one subscription, the newest handler is called, and `api` may be left out inside `<BMesh>` or `BMeshProvider`. `<BMesh>` takes `onRowClick` and `onSelectionChange`.
