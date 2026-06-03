---
"@hbfs-grid/react": patch
---

Fix the grid viewport collapsing to zero height when the grid is sized by a flex or CSS-grid container (the common consumer layout — e.g. a `flex: 1` / `minmax(0, 1fr)` panel). The scroll viewport used `contain: strict`, whose `size` containment forces an intrinsic height of 0, so the viewport failed to stretch to its track and the rows rendered into a clipped 0-height area. Changed to `contain: layout paint`, which still isolates virtualization layout/paint but lets the viewport's height come from its container, so rows render and are interactable.
