---
"@bmesh/react": patch
---

The totals row and the pinned rows follow a sideways scroll on the compositor, as the header does: no script writes a style in those frames, and the browser neither styles nor paints them.
