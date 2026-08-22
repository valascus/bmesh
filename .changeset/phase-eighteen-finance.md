---
"@bmesh/finance": minor
"@bmesh/themes": minor
---

Add the `@bmesh/finance` battery: `StatusCell` / `ConfidenceCell` / `DeltaCell` presentational components and `defineStatusColumn` / `defineConfidenceColumn` / `defineDeltaColumn` column factories that co-produce a matching `formatValue` (so copy-TSV, ARIA, and formatted CSV never drift from the badge text), with defensive input handling (unknown status, `null`/`undefined`, `-0` via `Object.is`, `NaN`, confidence clamp). Components emit only structural class names and a `data-bmesh-cell-finance-state` hook, reusing the closed ADR-0010 five-tone set. Adds the `@bmesh/themes/finance.css` companion stylesheet (tone badges, the `--bmesh-confidence-value`-driven confidence bar, and the `bmesh-row-{break,matched,pending,escalated}` row-convention classes) under `:where(...)` zero-specificity selectors.
