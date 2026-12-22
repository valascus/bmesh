---
"@bmesh/core": minor
"@bmesh/react": patch
---

Flat views with cursor pages or without a total count now use the same block cache as every other view. This fixes blank, stale, repeated and endlessly requested rows that the second review found.

- Cells no longer go blank when a column is pinned, scrolled in or re-formatted while the grid loads again.
- Live patches that overtake an answer are kept: values are applied to the answer, moved rows are read again. An older answer no longer takes back a newer count.
- A live insert or delete keeps the rows of cursor and no-count views in place, and an appended row shows.
- A grouped view without matches, and expand-all over estimated counts, come to rest.
- `refresh()` works when the header of a group with inline children is outside the window, and cursor groups page with new cursors.
- **Changed:** `refresh()` and `invalidate()` keep the rows of cursor and no-count views on screen. A new query of such a view starts at its top.
- **Changed:** `blockCache.maxBlocks` (default 100 blocks, 5,000 rows) bounds these views too, and the rows that came inline with groups. `maxLoadedRows` can lower it, but never drops rows around the visible ones.
- **Changed:** cursor and no-count views load the next page when the user nears the end, not one page ahead on every scroll.
- **Changed:** `start()` after `stop()` reads the window again when the adapter has `subscribe`, because patches may have been missed.
- **Changed:** `getRow` and `getCellValue` answer for the rows on screen while a new query loads.
