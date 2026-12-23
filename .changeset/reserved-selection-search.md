---
"@bmesh/core": minor
"@bmesh/adapter-kit": minor
"@bmesh/adapter-server": patch
"@bmesh/adapter-devextreme-datasource-loader": patch
---

`search` and `params` of a selection's `QueryScope` are reserved. `Sel.toFilter` throws for a select-all or whole groups with them, instead of turning a search into `contains`; a union of such selections `requires-materialisation`, and `SelectionUnion` has no `params` any more. A saved selection that has them keeps its ticked rows and drops the rest, with the reason `search-or-params`.

A filter of a kind that is not known is refused, never ignored: by the key of a query, by the `loadOptions` translation, and by `adapterContract` for every adapter.
