# @bmesh/finance

**Tier: Optional UI default.** Presentational account cell helpers and
column builders for `bmesh` (status, confidence, delta). An optional battery that
renders inside the existing `renderCell` slot — the grid stays headless without it.

## Install

```sh
npm install @bmesh/finance @bmesh/react @bmesh/core react react-dom
```

## What it ships

- `StatusCell`, `DeltaCell`, `ConfidenceCell` presentational components.
- `defineStatusColumn`, `defineDeltaColumn`, `defineConfidenceColumn` column
  factories that co-produce a matching `formatValue` (so copy-as-TSV, ARIA, and
  CSV output never drift from the badge text), driven by the same pure resolvers
  (`resolveStatus` / `resolveDelta` / `resolveConfidence`).
- Close-summary progress primitives: `SegmentBar`, `StepBar`, `matchCaption`, `signOffCaption`, Due helpers with an injected clock, `MoneyCell`, `VarianceList` (see the "Close summary progress cells" docs page).
- A closed five-tone set (`danger | success | warning | info | neutral`, reusing
  the ADR-0010 tone tokens via `toneClassName`); finance never invents a sixth tone.

## Usage

```ts
import { defineStatusColumn, defineDeltaColumn, defineConfidenceColumn } from "@bmesh/finance";
import "@bmesh/themes/finance.css";

const statusColumn = defineStatusColumn({
  id: "status",
  values: {
    matched: { tone: "success", label: "Matched" },
    review: { tone: "warning", label: "Needs review" },
    break: { tone: "danger", label: "Break" },
  },
});

const deltaColumn = defineDeltaColumn({ id: "delta" }); // positive → success, negative → danger
const confidenceColumn = defineConfidenceColumn({ id: "confidence" }); // [0,1] bar fill
```

## Behavior

- `StatusCell` — a tone badge driven by a closed status map. Unknown values fall
  back to a neutral badge showing the raw value; `null` / `undefined` render an
  empty neutral badge with a "No value" label.
- `DeltaCell` — a signed value with a direction arrow (positive → success,
  negative → danger, zero → neutral). `invert` swaps success/danger and `tone`
  overrides the colour without changing the arrow. `-0` is treated as `0`
  (`Object.is`); `NaN` renders empty with no arrow.
- `ConfidenceCell` — a `[0,1]` confidence bar bound through the
  `--bmesh-confidence-value` custom property (clamped). `NaN` / `null` →
  zero fill with an "Unknown confidence" label. Accessible as `role="img"`.

## Styling split

All colours live in `@bmesh/themes/finance.css` under `:where(...)`
zero-specificity selectors using the ADR-0010 tone tokens. This package emits
only structural class names (`bmesh-cell-finance*`, `bmesh-cell-tone-*`) and a
`data-bmesh-cell-finance-state` hook. The row-convention class names
`bmesh-row-{break,matched,pending,escalated}` are wired by consumers through
`rowClassName` / `rowClassRules` (Phase 10).

Peer-depends on `react` and `react-dom`; depends on `@bmesh/core` and
`@bmesh/react`. Pair with `@bmesh/themes/finance.css` for the default look.

## Docs

See the [bmesh documentation](https://valascus.github.io/bmesh/) and the
[finance UI](https://valascus.github.io/bmesh/finance/) guide.
