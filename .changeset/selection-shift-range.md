---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/base-ui": minor
---

Shift+click, Shift+Space and Shift+Enter select across rows that are not loaded, up to 1,000 rows (`interaction.rangeLimit`). Escape cancels a range that is still being read. New functions `selectRange`, `cancelRange`, `resolveRange` and `rangeEndpoint`, `snapshot.rangeResolving`, `events.rangeSelect`, and message keys `grid.rangeResolving`, `grid.rangeCapped` and `grid.rangeFailed`.

**The gestures follow `SelectionPolicy.rangeMode` now.** With the default, `"toggle-to-target"`, a Shift+click keeps the other selected rows, gives the range the opposite of the clicked row's state, and makes that row the next anchor. For the earlier way, where a second Shift+click shrinks the range from the same anchor, use `selectionPolicy: { rangeMode: "replace-layer" }`.

`isAllMatching` (toolbar and banner contexts) is `false` once a row or group was unticked from a select-all, so the bulk bar and the banner say how many rows are selected. `GridToolbarSelectionContext` has a new member `resolving`.
