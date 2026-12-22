---
"@bmesh/core": minor
"@bmesh/react": minor
---

Faster horizontal scroll: a plain-text cell whose text certainly fits its column no longer carries an overflow clip (`data-bmesh-fits`); any cell that may not fit still clips. Rows are laid out with flex instead of grid, and group rows mount the visible columns first.

Faster sort and filter: a query change plans its fetch at the end of the current task, at most once per frame. `api.subscribe(listener, { render: true })` skips the loading state when the adapter answers in the same task; plain subscribers are notified synchronously as before.
