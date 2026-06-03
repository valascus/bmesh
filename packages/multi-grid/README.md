# @hbfs-grid/multi-grid

**Tier: Optional integration.** Pair-only cross-grid coordination for `hbfs-grid`
finance workflows. An optional package that peer-depends on `@hbfs-grid/core`
and `@hbfs-grid/react`; the base bundle never carries multi-grid plumbing.

## Install

```sh
npm install @hbfs-grid/multi-grid @hbfs-grid/react @hbfs-grid/core react react-dom
```

## What it ships

- `createMatchSet(matches)` / `buildMatchIndex(matchSet, [leftName, rightName])` — a pure,
  cardinality-agnostic `(gridName, rowId)` partner index over `MatchSet` rows. A row on
  either side maps to every partner row in the paired match (1:1, 1:N, N:1, N:M).
- `createMultiGrid(opts)` — a framework-neutral coordinator over two already-created
  `GridApi`s. It subscribes to each grid's `rowClick` (or `rowFocus`) channel and, on
  interaction, highlights the partner rows on the _other_ grid and (optionally) scrolls the
  first reachable partner into view. Returns `{ matchIndex, pair, clearPair, destroy }`.
- `<MultiGrid>` — a thin React layout wrapper (side-by-side or stacked) that mounts the
  coordinator and tears it down on unmount.

## Behavior

- **Replace-on-interaction, per-direction highlight.** Each new interaction clears the
  previous `.hbfs-grid-paired-highlight` before applying the next, so only one pairing is lit at
  a time. The class lands on the public `.hbfs-grid-row` box via the T0.7 highlight path.
- **Three partner render tiers** (classified with public API only):
  - `in-window` — the partner is in the current visible projection (`snapshot.rowIdByIndex`).
  - `cached` — resolvable via `getRow` but off the visible projection.
  - `unloaded` — not in the row cache. v1 does not fetch it; its highlight is still applied
    and lights up when the row scrolls into view.
- **`onPair` / `onClearPair` callbacks.** `onPair` reports the source row, every partner with
  its tier, and `visibleCount` / `hiddenCount`.
- **Highlight only — never real selection.** Bulk actions stay scoped to the grid the user
  actually selected in (ADR-0006). `setSelection` is never called.
- **`destroy()`** clears any outstanding highlight and removes every channel subscription.

## Usage

```tsx
import { createMatchSet, MultiGrid } from "@hbfs-grid/multi-grid";
import { HBFSGrid, useGridApi } from "@hbfs-grid/react";
import "@hbfs-grid/themes/light.css"; // ships the .hbfs-grid-paired-highlight colors

const bankApi = useGridApi({ adapter: bankAdapter, getRowId });
const ledgerApi = useGridApi({ adapter: ledgerAdapter, getRowId });
const matchSet = createMatchSet([{ leftIds: ["B0"], rightIds: ["G0", "G1"] }]);

<MultiGrid
  grids={[
    { name: "bank", api: bankApi },
    { name: "ledger", api: ledgerApi },
  ]}
  matchSet={matchSet}
>
  {[<HBFSGrid key="b" api={bankApi} />, <HBFSGrid key="l" api={ledgerApi} />]}
</MultiGrid>;
```

The headless coordinator is also exported for non-React hosts:

```ts
import { createMatchSet, createMultiGrid } from "@hbfs-grid/multi-grid";

const coordinator = createMultiGrid({
  grids: [
    { name: "bank", api: bankApi },
    { name: "ledger", api: ledgerApi },
  ],
  matchSet: createMatchSet([{ leftIds: ["B0"], rightIds: ["G0"] }]),
  pairing: "click", // or "focus"
  onPair: (event) => console.log(event.visibleCount, event.hiddenCount),
});
// ...later
coordinator.destroy();
```

## Out of scope (v1, ADR-0006/0007)

- Real cross-grid selection sync and cross-grid bulk targeting.
- Drag-and-drop matching.
- N > 2 grids in the public API.
- A cross-grid partner fetch/resolver for `unloaded` partner rows.

## Docs

See the [hbfs-grid documentation](https://hbfs-grid-io.github.io/hbfs-grid/) and the
[multi-grid](https://hbfs-grid-io.github.io/hbfs-grid/multi-grid/) guide.
