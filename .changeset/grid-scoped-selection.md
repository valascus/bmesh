---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/adapter-kit": minor
"@bmesh/adapter-server": minor
---

The grid now uses the scoped selection model (`Selection`: base, group rules, id exceptions) in place of the explicit / all-matching one.

**Breaking.** `Selection` has the new shape, and `isRowSelected`, `getSelectedRowCount`, `serializeSelection`, `deserializeSelection`, `buildAllMatchingScope`, `AllMatchingScope`, `AllMatchingScopeInput`, `SelectedRowCount` and `ScopedSelection` are removed. **Headless callers of `createGrid` that select rows today have to add an option: `createGrid({ selection: scopedSelection(policy?) })`.** Without it nothing can be selected: methods that return a result return an error, and `selectRows`, `deselectRows` and `clearSelection` emit one development warning (`option-missing`). `useGridApi` passes the option by itself, so React apps change nothing. Cell ranges and the Shift anchor left the selection: `snapshot.cellRanges` with `api.setCellRanges` and `events.cellRangesChange`, and `snapshot.selectionAnchorId`. `PathKey` is now the branded group path key (it was `string`), and `GroupPathKey` is a deprecated alias of it. States saved with the old selection still restore. The Selection docs page has a migration table.

**New in core.** `api.getSelection`, `getSelectionCount` (with `exact` / `approximate` / `unknown` precision), `isRowSelected`, `getSelectedRows` (kept fresh and never evicted), `selectRows`, `deselectRows`, `clearSelection`, `setSelectionPolicy`, `getSelectionPolicy`; events `selectionNarrowed` and `selectionPruned`; the tree-shakable functions `materialiseSelection`, `getSelectionSummary`, `peekSelectionSummary` and `toggleGroupSelection`; `Sel.fromIds` and `Sel.setIds`. Adapters may implement `getRowIds`, `countSelection`, `summariseSelection`, `matches` and `normaliseGroupKey`, and declare `exportSelectionFilter`; `InMemoryAdapter` implements them, the latency adapter forwards them, and `adapterContract` tests them. An unloaded id that is ticked in a grouped view is looked up once (`aux:resolve-paths`); `toggleGroupSelection` returns an error until it is. The open row keeps receiving fetched rows and patches after its block was dropped.

**React.** `selectionPolicy` now takes effect. Ctrl/Cmd+A selects every matching row in one step when the adapter supports it. A click on a cell no longer clears a select-all.
