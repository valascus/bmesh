---
"@bmesh/react": minor
"@bmesh/core": minor
"@bmesh/base-ui": patch
---

Compound parts `BMesh.Root`, `Grid`, `Header`, `Body`, `Footer` and `Overlay` (master plan §7.8).
`<BMesh>` is now built on them: Root has no ARIA role, Grid is the only element with the
grid/treegrid role and needs `aria-label` or `aria-labelledby` (dev error otherwise), and the Body
stays mounted with loading/empty/error content inside a `row` > `gridcell` wrapper.
`renderError` and `renderEmpty` take the §7.8 context objects; new `renderBanner`, `toolbar`,
`footer` and `overlay` slots. Core gains a geometry host (`geometryOf(api)`) and React adds
`useGridLayout`, `usePortalContainer`, `useTestId` and the `useGridApi` option classes with
controlled-option precedence. The toolbar context exposes `columnLayout`/`formatContext` instead of
the snapshot, and `PinnedRowPanel` takes a `view` slice.
