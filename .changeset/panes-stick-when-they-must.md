---
"@bmesh/react": patch
---

Pinned columns are sticky only while the grid can scroll sideways. When all columns fit, a sticky pane in every row did nothing but cost the browser a layer: about 5 ms of a vertical scroll frame at 4x throttle. It is a `scroll-state()` container query in the structural CSS, so no script runs, and browsers without it keep the panes sticky.
