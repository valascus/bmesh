---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/themes": minor
"@bmesh/base-ui": minor
"@bmesh/finance": minor
"@bmesh/export-excel": minor
"@bmesh/adapter-kit": minor
"@bmesh/adapter-rest": minor
"@bmesh/adapter-devextreme-datasource-loader": minor
"@bmesh/i18n-i18next": minor
"@bmesh/multi-grid": minor
---

Rename the project from `hbfs-grid` to **bmesh**. The word "Grid" is dropped from renamed identifiers, so the public surface changes across every package.

- **Packages:** `@hbfs-grid/*` → `@bmesh/*` (for example `@hbfs-grid/core` → `@bmesh/core`). Package directory names are unchanged, so `@bmesh/multi-grid` keeps its `multi-grid` path — "multi-grid" there means _several grids_ and is not part of the product name.
- **Components and types:** `<HBFSGrid>` → `<BMesh>`, `HBFSGridProvider` → `BMeshProvider`, `HBFSGridProps` → `BMeshProps`, `HBFSGridToolbar` → `BMeshToolbar`, and the rest of the `HBFSGrid*` family. Generic names that were never part of the product name — `useGridApi`, `GridApi`, `GridSnapshot` — are unchanged.
- **Constants:** `HBFS_GRID_MESSAGE_KEYS` → `BMESH_MESSAGE_KEYS`.
- **i18n message keys:** the `hbfs-grid.*` namespace becomes `bmesh.*` (for example `hbfs-grid.columnMenu.autosize` → `bmesh.columnMenu.autosize`).
- **CSS classes:** `.hbfs-grid-cell` → `.bmesh-cell`, `.hbfs-grid-row` → `.bmesh-row`, and so on for every structural class.
- **Data attributes:** `data-hbfs-grid-row-id` → `data-bmesh-row-id`, `data-hbfs-grid-theme` → `data-bmesh-theme`, etc. The DOM `dataset` form changes accordingly (`dataset.hbfsGridColumnId` → `dataset.bmeshColumnId`).
- **CSS custom properties:** `--hbfs-grid-color-text` → `--bmesh-color-text`, and every other `--hbfs-grid-*` token.

ARIA semantics are untouched: `role="grid"` / `role="treegrid"` / `role="gridcell"` still describe the widget, and CSS `display: grid` and friends are unaffected.

Consumers must update package imports, component and type names, i18n key overrides, CSS selectors, `data-*` selectors, and any theme overrides that set `--hbfs-grid-*` custom properties.
