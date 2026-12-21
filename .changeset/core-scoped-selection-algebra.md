---
"@bmesh/core": minor
---

Add the pure scoped selection algebra `Sel.*` (master plan §7.1): `base` + group rules + id exceptions under a `QueryScope`, `toFilter` producing a `SelectionFilter` with `id-in`/`not`/`false` nodes, `count` with `exact`/`approximate`/`unknown` precision, per-facet `onQueryChange` policies (`follow`, `narrow`, `clear`, `clear-if-described`) with re-pathing on a groupBy change, Shift-range application modes, and `unionSelections`. Also add injective group path keys (`encodePathKey`/`decodePathKey`). The grid does not use them yet.
