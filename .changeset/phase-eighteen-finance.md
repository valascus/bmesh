---
"@hbfs-grid/finance": minor
"@hbfs-grid/themes": minor
---

Add the `@hbfs-grid/finance` battery: `StatusCell` / `ConfidenceCell` / `DeltaCell` presentational components and `defineStatusColumn` / `defineConfidenceColumn` / `defineDeltaColumn` column factories that co-produce a matching `formatValue` (so copy-TSV, ARIA, and formatted CSV never drift from the badge text), with defensive input handling (unknown status, `null`/`undefined`, `-0` via `Object.is`, `NaN`, confidence clamp). Components emit only structural class names and a `data-hbfs-grid-cell-finance-state` hook, reusing the closed ADR-0010 five-tone set. Adds the `@hbfs-grid/themes/finance.css` companion stylesheet (tone badges, the `--hbfs-grid-confidence-value`-driven confidence bar, and the `hbfs-grid-row-{break,matched,pending,escalated}` row-convention classes) under `:where(...)` zero-specificity selectors.
