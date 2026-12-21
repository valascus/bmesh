---
"@bmesh/adapter-devextreme-datasource-loader": minor
"@bmesh/adapter-server": patch
---

Filter lowering now carries a TRUE/FALSE lattice instead of dropping always-true or always-false clauses (INV-5). `or []` and `not(and [])` match nothing, `or` with an always-true operand is no restriction, and `and` with an always-false operand matches nothing. `translateFilter` returns `undefined` only for a filter that is TRUE as a whole. A FALSE filter lowers to the new `LoadFilterDialect.neverMatches` predicate, or fails closed with `code: "unsatisfiable"` when the dialect has none (the default dialect). `lowerNode` hooks and `LoadFilterLoweringContext.translate`/`fallback` now return `LoweredLoadFilter` (`LoadFilter | boolean`). New exports: `combineLoweredFilters`, `materializeLoweredFilter` and the `LoweredLoadFilter` type.
