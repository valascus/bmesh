# Multi-grid (`@bgrid/multi-grid`)

`@bgrid/multi-grid` coordinates a **pair** of grids for finance workflows. It is an optional package that peer-depends on `@bgrid/core` and `@bgrid/react`; the base bundle never carries multi-grid plumbing.

## What it does

- Takes two already-created `GridApi`s plus a `MatchSet` (`leftIds` / `rightIds`, supporting 1:1, 1:N, N:1, N:M).
- On interaction (click by default; `pairing: "focus"` opt-in) it highlights the partner rows on the _other_ grid with `.bgrid-paired-highlight` and scrolls the first partner into view.
- Highlight is **replace-on-interaction and per-direction**: a new interaction clears the previous highlight first.
- It emits `onPair` (with `visibleCount` / `hiddenCount` partner tiers) and `onClearPair`.

## What it does NOT do (v1)

- It never syncs real selection — bulk actions stay scoped to the grid the user actually selected in (ADR-0006).
- It does not fetch unloaded partner rows. An unloaded partner's highlight is stored and lights up when the row scrolls into view; `onPair` reports it as hidden.
- N>2 grids, drag-and-drop matching, and a cross-grid partner fetch/resolver are deferred (ADR-0006/0007).

## Usage

```tsx
import { createMatchSet, MultiGrid } from "@bgrid/multi-grid";
import { BGrid, useGridApi } from "@bgrid/react";
import "@bgrid/themes/light.css"; // ships the .bgrid-paired-highlight colors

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
  {[<BGrid key="b" api={bankApi} />, <BGrid key="l" api={ledgerApi} />]}
</MultiGrid>;
```

Add `@bgrid/themes/light.css` (or `dark.css`) for the `.bgrid-paired-highlight` colors. The headless coordinator (`createMultiGrid`) is also exported for non-React hosts.
