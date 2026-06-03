# Finance cells

`@hbfs-grid/finance` is an optional battery of presentational cell helpers for
finance views. It peer-depends on `@hbfs-grid/core` and `@hbfs-grid/react` and
renders inside the existing `renderCell` slot — the grid stays headless without it.

## Components

- `StatusCell` — a tone badge driven by a closed status map.
- `DeltaCell` — a signed value with a direction arrow (positive → success,
  negative → danger, zero → neutral; `invert` swaps success/danger).
- `ConfidenceCell` — a `[0,1]` confidence bar bound through the
  `--hbfs-grid-confidence-value` custom property.

## Factories

`defineStatusColumn`, `defineDeltaColumn`, and `defineConfidenceColumn` each
return a column overlay carrying both a pure `formatValue` and the matching
`renderCell`. Because both come from one config, the badge text, copy-as-TSV
string, ARIA label, and formatted CSV output never drift.

```ts
import { defineStatusColumn } from "@hbfs-grid/finance";
import "@hbfs-grid/themes/finance.css";

const statusColumn = defineStatusColumn({
  id: "status",
  values: {
    matched: { tone: "success", label: "Matched" },
    review: { tone: "warning", label: "Needs review" },
    break: { tone: "danger", label: "Break" },
  },
});
```

Attach the overlays through `api.setColumnOverlays([...])` (or the column-overlay
seam your shell exposes) so the `status` / `delta` / `confidence` columns render
the finance cells.

## Defensive inputs

- Unknown status → neutral tone, raw value as text + `aria-label`.
- `null` / `undefined` → empty text, neutral, no arrow/bar, "No value" label.
- Delta `-0` is treated as `0` (via `Object.is`) → neutral, no arrow.
- Delta `NaN` → neutral, no arrow.
- Confidence clamps `--hbfs-grid-confidence-value` to `[0,1]`; `NaN` / `null` →
  0 fill with an "Unknown confidence" label.

## Styling

All colors live in `@hbfs-grid/themes/finance.css` under `:where(...)` selectors using
the ADR-0010 tone tokens. Import it once alongside your theme:

```ts
import "@hbfs-grid/themes/finance.css";
```

The components emit only structural class names and a
`data-hbfs-grid-cell-finance-state` hook, plus the row-convention class names
`hbfs-grid-row-{break,matched,pending,escalated}` which you wire via `rowClassName`.
