---
"@bmesh/core": minor
"@bmesh/react": minor
---

A live change in a grouped view asks the server only when it has to. A new value of a field that the filter, groups, sort and sums do not name costs no request. Any other patch has the groups read at once, then at most once a second while patches keep coming, and once after the last one; a save of the user, `refresh()`, `onInvalidate` and `group-update` do not wait. The reason of each read names the field and the part of the query, and `diagnostics.getCounters().groupReadsSkipped` counts the values that cost nothing.

**Adapters:** if a group row shows something that changed for another reason, such as "last changed at" or a sum of the server's own, send a `group-update` for it, or `onInvalidate`. `adapterContract` checks it with the new option `changeRow`.

`InMemoryAdapter.setData` sends the new values to a grouped grid as well, when no row came, went or moved.

Also fixed: an answer that was read before a live value put the old value back in the rows of a group, `totals()` in a grouped view made every push read the whole view again, a row patched very often during one long request could overflow the stack, and the focused row outside the window was drawn one place off after a far block landed.
