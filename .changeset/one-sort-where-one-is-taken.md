---
"@bmesh/react": patch
---

Shift+click, Shift+Enter on a header and `setColumnSortDirection` add no second sort when the adapter declares `sorting.multi: false`: the new one takes the place of the old one. Before, both were sent, which an adapter refuses or a server ignores.
