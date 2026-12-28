---
"@bmesh/react": patch
---

`useColumnFilter` and `useSelectionBanner` render when what they return changes, not with each change of the grid. A component that reads `snapshot` of `useColumnFilter` renders with each change, as before.
