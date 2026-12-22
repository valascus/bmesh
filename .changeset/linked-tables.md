---
"@bmesh/multi-grid": minor
"@bmesh/core": minor
"@bmesh/react": minor
---

**Breaking (`@bmesh/multi-grid`):** `createMultiGrid`, `<MultiGrid>`, `createMatchSet`,
`buildMatchIndex` and their types are removed (ADR-0020). The package now links N grids and only
peer-depends on `@bmesh/core`:

- `linkColumns(apis, options?)` keeps order, visibility, pins and widths of the shared columns in step.
- `linkScrollX(apis, options?)` makes horizontal scroll follow, once per frame and without React renders.

To migrate, use your own layout element instead of `<MultiGrid>`, and highlight partner rows from an
`events.rowClick` listener with `api.highlight`. The linked tables guide has the full mapping.

`@bmesh/core` adds the `columnsChange` event (`{ columnIds, kind, origin }`) and
`api.applyColumnState(patch, { origin })`, which replaces several column facets in one update.
A `setScrollLeft` with origin `"link"` now passes negative (right-to-left) offsets through.
`@bmesh/react` moves the header in the same frame as a programmatic `setScrollLeft`.
