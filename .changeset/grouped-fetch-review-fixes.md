---
"@bmesh/core": minor
"@bmesh/react": patch
---

Fixes blank, stale, repeated and endlessly requested rows in grouped grids. Flat and grouped views now follow the same fetch rules.

- `stop()` and `start()` during a request load the groups that were on their way.
- A row that moved to another group shows its new values, and `getRow` and its detail row follow. A row id shows once at a time, also when the server moves rows between two page loads.
- Jumping to the end of an expanded group list takes a few requests instead of loading from the start.
- `refresh()`, `invalidate()` and live patches faster than the server no longer keep a view from loading. **Changed:** an invalidation that arrives while another one is being answered runs once after it, instead of aborting it.
- Groups with inline children, groups that a `group-update` makes larger, and group lists that grow between two pages show all their rows.
- Cursor adapters no longer leave a block blank or repeat a request on small scrolls.
- Pinned rows stay on screen while an invalidated view loads.
- A sort or `refresh()` right after a fast scroll is fetched at once; rows that are only passing by are not requested.
- **Changed:** a page shorter than asked for is completed with one more request when the count says there is more. A server that caps its page should declare `capabilities.maxPageSize`; if the second page is short too, the block is a `validation` error.
- `aria-posinset` and `aria-setsize` leave out groups without rows.
