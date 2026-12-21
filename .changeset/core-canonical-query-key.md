---
"@bmesh/core": minor
---

Add `canonicalQueryKey` and `rowBlockKey`: a pure, structural, order-normalised key of a `Query` without `range`. It covers the filter (including `id-in`, `false` and `not`), sort with `nulls` (missing means `"last"`), groupBy with `direction` (missing means `"asc"`), aggregations (excluded from the `"rows"` key), search, params, computed columns and, under `projection: "visible"`, the projection.
