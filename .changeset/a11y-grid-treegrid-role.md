---
"@hbfs-grid/core": minor
"@hbfs-grid/react": minor
---

Accessibility correction: derive the grid root ARIA role from the row model — `role="grid"` for a flat, non-expandable grid and `role="treegrid"` once rows can expand (grouping active or detail rows configured). WAI-ARIA only permits `aria-expanded`/`aria-level` on rows under a treegrid, so this fixes a serious `aria-conditional-attr` axe violation that previously affected every grouped or detail-enabled grid.

Projected render rows now carry hierarchy depth (`level`, plus `posInSet`/`setSize` for grouped leaf rows). In treegrid mode, body rows emit `aria-level`, grouped leaf rows and detail children emit `aria-posinset`/`aria-setsize`, and the group disclosure button gets `aria-expanded`. A stable `data-hbfs-grid-root` attribute marks the grid container (used internally for the autosize root lookup; prefer it over the `[role="grid"]` selector, which is now `grid` or `treegrid`).
