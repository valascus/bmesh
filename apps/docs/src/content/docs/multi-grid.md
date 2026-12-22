---
title: Linked tables
summary: Keep the column layout and horizontal scroll of several grids in step with @bmesh/multi-grid.
group: features
order: 19
---

A workspace is any number of independent grids inside a layout your app owns. `@bmesh/multi-grid`
adds two opt-in links between them. It needs only `@bmesh/core`, and a page without linked grids
does not pay for it.

```sh
npm install @bmesh/multi-grid
```

```tsx
import { useEffect } from "react";
import { linkColumns, linkScrollX } from "@bmesh/multi-grid";
import { BMesh, useGridApi } from "@bmesh/react";

const Workspace = ({ linked }: { linked: boolean }) => {
  const bank = useGridApi({ adapter: bankAdapter, getRowId });
  const ledger = useGridApi({ adapter: ledgerAdapter, getRowId });

  useEffect(() => {
    if (!linked) return;
    const unlinkColumns = linkColumns([bank, ledger]);
    const unlinkScroll = linkScrollX([bank, ledger]);
    return () => {
      unlinkScroll();
      unlinkColumns();
    };
  }, [bank, ledger, linked]);

  return (
    <div className="split">
      <BMesh api={bank} />
      <BMesh api={ledger} />
    </div>
  );
};
```

Sort, filters, search, grouping, selection, expansion, density and vertical scroll are never linked.

## linkColumns

`linkColumns(apis, options)` first copies one grid's column order, visibility, pins and widths to
the others. After that, every committed change of a shared column on any grid is copied to the
rest, and the last editor wins. It returns `unlink()`; the grids then keep their state and diverge.

`LinkColumnsOptions`:

| Option              | Default          | Meaning                                                                      |
| ------------------- | ---------------- | ---------------------------------------------------------------------------- |
| `columns`           | the shared ids   | Column ids to link. An id that some grid does not have is ignored.           |
| `keys`              | all four         | `LinkColumnsKey[]`: `"order"`, `"hidden"`, `"pinned"`, `"widths"`.           |
| `winner`            | `0`              | Index of the grid whose state is copied when the link starts.                |
| `unsharedPlacement` | `"after-shared"` | Where a grid's own columns go; `"keep"` leaves them between the shared ones. |

- By default the shared columns are the ids every grid has, without `system` and actions columns.
- With `"after-shared"`, a grid's own column dragged in among the shared ones moves back after them.
- A resize drag is copied when the pointer is released, not on every frame.
- A column with `lockVisible` on the receiving grid is not hidden there, and a grid never loses its
  last visible column to the link.
- The link copies view state, not column defaults: give a shared column the same default `width`
  and `pinned` on every grid.
- Put grids that belong together in one `linkColumns` call. A copied change is not copied again, so
  two separate links that share a grid do not chain.

## linkScrollX

`linkScrollX(apis, options)` makes the horizontal offset follow, in pixels. Call it after the grids
are mounted, for example in an effect. A narrower grid stops at its own end and does not pull the
others back. Following costs at most one write per grid per frame, with no fetch and no React
render of its own. `LinkScrollXOptions.initialFrom` (default `0`) picks the grid whose offset is
copied at the start.

Both functions take `LinkedGrids`: an array of `GridApi`s whose row types may differ, without casts.

## Column events

The link is built on two members of `GridApi` that you can use directly:

```ts
import type { ColumnsChangeEvent, ColumnsChangeOrigin } from "@bmesh/core";

const stop = api.events.columnsChange.subscribe((event: ColumnsChangeEvent) => {
  const origin: ColumnsChangeOrigin = event.origin;
  console.log(event.kind, event.columnIds, origin);
});

// Several facets in one update; absent facets are kept. Never fetches.
api.applyColumnState({ hidden: ["note"], widths: { amount: 120 } });
```

`kind` is `"order"`, `"width"`, `"hidden"` or `"pinned"`, with one event per facet that changed.
`origin` is `"user"` for the individual setters (`setColumnWidth`, ...), which the built-in UI also
uses, `"api"` for `applyColumnState`, `applyState` and `applyViewState`, and `"link"` for a change
copied by `linkColumns`.

## Migrating from createMultiGrid

`createMultiGrid`, `<MultiGrid>`, `createMatchSet`, `buildMatchIndex` and their types are removed.

| Before                               | Now                                                                          |
| ------------------------------------ | ---------------------------------------------------------------------------- |
| `<MultiGrid layout="side-by-side">`  | Your own layout element around the grids.                                    |
| `createMatchSet` / `buildMatchIndex` | Keep the matches in app state, for example a `Map` of row id to partner ids. |
| Partner highlight on row click       | Subscribe to `events.rowClick` and call `highlight` on the other grid.       |
| `scrollPartnerIntoView`              | Call `scrollToRow(partnerId)` on the other grid.                             |
| `onPair` / `onClearPair`             | Your own code in the same `rowClick` listener.                               |

```ts
const partners = new Map([["B0", ["G0", "G1"]]]);

const stop = bank.events.rowClick.subscribe(({ rowId }) => {
  const ids = partners.get(rowId) ?? [];
  ledger.clearHighlight("bmesh-paired-highlight");
  if (ids.length === 0) return;
  ledger.highlight(ids, "bmesh-paired-highlight");
  ledger.scrollToRow(ids[0]!);
});
```

`@bmesh/themes` still ships the colors for `.bmesh-paired-highlight`. The package no longer needs
`react`, `react-dom` or `@bmesh/react` as peers.
