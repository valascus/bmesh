---
"@bmesh/core": minor
"@bmesh/react": minor
---

Another query starts at its top. After a change of the sort, the filters, the search, the groups or the params, by the user, the api or a view, the grid scrolls to 0 when it asks for the first rows of the new query, with one request for the first window. The rows of the query before stay where they are on screen until then. `scrollOnQueryChange: "keep"` leaves the scroll position alone, which was the behaviour before. A refresh, `applyPending()`, the first query of a grid, and a change that is undone before it was asked for keep the place either way.
