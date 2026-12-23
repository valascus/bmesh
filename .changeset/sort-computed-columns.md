---
"@bmesh/core": minor
"@bmesh/react": minor
---

A column without a `field` can be sorted from its header: by its `sortValue` with an in-memory adapter, by its `serverKey` with any other. Header, keyboard, column menu, toolbar and saved views follow one rule. A column that the adapter cannot sort does not look sortable: its header has no `aria-sort`, a click does nothing and `canSort` is false. That is now also so for every column of an adapter with `capabilities.sorting.enabled: false`; an adapter whose server sorts has to say so.
